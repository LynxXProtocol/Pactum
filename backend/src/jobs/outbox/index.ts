/**
 * Durable Transactional Job Outbox (Issue #500 / PACT-076)
 *
 * Keeps notifications and reconciliation reliable after state writes:
 * - Atomic commit of domain state changes + outbox job records (`commitWithOutbox`)
 * - Tenant-scoped deduplication (`tenantId + dedupKey`) so retries never repeat settlement
 * - Lease-based claiming with fencing `leaseToken` and expired-lease takeover
 * - Exponential backoff retry -> dead-letter inspection & authorized replay
 * - Private pact terms & signing material are redacted from all logs/errors/audit entries
 */

import { randomBytes } from 'node:crypto';

export type OutboxJobStatus = 'pending' | 'leased' | 'completed' | 'dead_letter' | 'cancelled';

export interface OutboxPrincipal {
  actorId: string;
  tenantId: string;
  role: 'tenant_admin' | 'operator' | 'worker';
}

export interface OutboxJobRecord {
  id: string;
  tenantId: string;
  jobType: string;
  dedupKey: string;
  settlementId?: string;
  payload: Record<string, unknown>;
  status: OutboxJobStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAtMs: number;
  leaseOwner: string | null;
  leaseToken: string | null;
  leaseExpiresAtMs: number | null;
  lastError: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  completedAtMs: number | null;
}

export interface OutboxAuditEntry {
  id: string;
  jobId: string;
  tenantId: string;
  actor: string;
  action:
    | 'enqueued'
    | 'leased'
    | 'completed'
    | 'retry_scheduled'
    | 'dead_lettered'
    | 'replayed'
    | 'cancelled';
  details: Record<string, unknown>;
  occurredAtMs: number;
}

export interface EnqueueOutboxInput {
  tenantId: string;
  jobType: string;
  dedupKey: string;
  settlementId?: string;
  payload: Record<string, unknown>;
  maxAttempts?: number;
  /** Optional earliest claim time (epoch ms). Past values are clamped to now. */
  scheduledAtMs?: number;
}

const SENSITIVE_KEY_PATTERN = /(secret|token|password|private|terms|evidence|signature|key)/i;

/**
 * Redacts private pact terms, evidence, and credential fields from diagnostics & audit entries.
 */
export function redactOutboxDiagnostics(input: unknown): unknown {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') {
    return input.replace(/whsec_[a-zA-Z0-9]+/g, '[REDACTED]').slice(0, 300);
  }
  if (Array.isArray(input)) return input.map(redactOutboxDiagnostics);
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : redactOutboxDiagnostics(v);
    }
    return out;
  }
  return input;
}

/**
 * Computes bounded exponential backoff delay in milliseconds.
 */
export function computeOutboxBackoffMs(
  attempt: number,
  baseDelayMs = 1_000,
  maxDelayMs = 60_000,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const raw = baseDelayMs * 2 ** (safeAttempt - 1);
  return Math.min(maxDelayMs, raw);
}

export class OutboxAuthError extends Error {
  readonly code = 'OUTBOX_FORBIDDEN';
  constructor(message: string) {
    super(message);
    this.name = 'OutboxAuthError';
  }
}

export class OutboxStateError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'OutboxStateError';
    this.code = code;
  }
}

/**
 * Transactional Outbox Store with atomic state+outbox commit, lease fencing,
 * deduplication, exponential backoff, and tenant-isolated dead-letter inspection.
 */
export class TransactionalJobOutbox {
  private readonly jobs = new Map<string, OutboxJobRecord>();
  private readonly dedupIndex = new Map<string, string>(); // `${tenantId}::${dedupKey}` -> jobId
  private readonly auditLog: OutboxAuditEntry[] = [];
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  private dedupComposite(tenantId: string, dedupKey: string): string {
    return `${tenantId}::${dedupKey}`;
  }

  private assertAuthorized(principal: OutboxPrincipal, targetTenantId: string): void {
    if (principal.role === 'operator') return;
    if (principal.tenantId !== targetTenantId) {
      throw new OutboxAuthError('Cross-tenant outbox access denied.');
    }
  }

  private recordAudit(
    job: OutboxJobRecord,
    actor: string,
    action: OutboxAuditEntry['action'],
    details: Record<string, unknown> = {},
  ): void {
    this.auditLog.push({
      id: `aud_${randomBytes(6).toString('hex')}`,
      jobId: job.id,
      tenantId: job.tenantId,
      actor,
      action,
      details: redactOutboxDiagnostics(details) as Record<string, unknown>,
      occurredAtMs: this.now(),
    });
  }

  /**
   * Executes a domain state mutation and commits outbox jobs atomically.
   * If `domainWriteFn` throws, ZERO outbox jobs are persisted (fail-closed rollback).
   */
  async commitWithOutbox<T>(
    domainWriteFn: () => Promise<T> | T,
    outboxJobs: readonly EnqueueOutboxInput[],
    actor = 'system',
  ): Promise<{ result: T; enqueued: OutboxJobRecord[]; deduplicatedCount: number }> {
    const result = await domainWriteFn();

    const enqueued: OutboxJobRecord[] = [];
    let deduplicatedCount = 0;
    const nowMs = this.now();

    for (const input of outboxJobs) {
      if (!input.tenantId.trim() || !input.jobType.trim() || !input.dedupKey.trim()) {
        throw new OutboxStateError('INVALID_JOB', 'tenantId, jobType, and dedupKey are required.');
      }
      if (
        input.scheduledAtMs !== undefined &&
        (!Number.isFinite(input.scheduledAtMs) || !Number.isInteger(input.scheduledAtMs) || input.scheduledAtMs < 0)
      ) {
        throw new OutboxStateError('INVALID_JOB', 'scheduledAtMs must be a non-negative integer epoch millisecond timestamp.');
      }

      const key = this.dedupComposite(input.tenantId, input.dedupKey);
      const existingId = this.dedupIndex.get(key);
      if (existingId) {
        deduplicatedCount++;
        const existing = this.jobs.get(existingId);
        if (existing) enqueued.push({ ...existing });
        continue;
      }

      const job: OutboxJobRecord = {
        id: `obx_${randomBytes(8).toString('hex')}`,
        tenantId: input.tenantId,
        jobType: input.jobType,
        dedupKey: input.dedupKey,
        settlementId: input.settlementId,
        payload: structuredClone(input.payload),
        status: 'pending',
        attempts: 0,
        maxAttempts: Math.max(1, input.maxAttempts ?? 5),
        nextAttemptAtMs: input.scheduledAtMs === undefined ? nowMs : Math.max(nowMs, input.scheduledAtMs),
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAtMs: null,
        lastError: null,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        completedAtMs: null,
      };

      this.jobs.set(job.id, job);
      this.dedupIndex.set(key, job.id);
      this.recordAudit(job, actor, 'enqueued', { jobType: job.jobType, settlementId: job.settlementId });
      enqueued.push({ ...job });
    }

    return { result, enqueued, deduplicatedCount };
  }

  /**
   * Claims due pending jobs (or expired leases from crashed workers) with a unique fencing leaseToken.
   */
  claimDueJobs(
    workerId: string,
    leaseDurationMs = 30_000,
    limit = 10,
    filter?: { jobType?: string },
  ): OutboxJobRecord[] {
    if (!workerId.trim()) {
      throw new OutboxStateError('INVALID_WORKER', 'workerId is required to claim outbox leases.');
    }
    if (filter?.jobType !== undefined && !filter.jobType.trim()) {
      throw new OutboxStateError('INVALID_JOB', 'jobType filter must be non-empty when provided.');
    }
    const nowMs = this.now();
    const claimed: OutboxJobRecord[] = [];

    for (const job of this.jobs.values()) {
      if (claimed.length >= limit) break;
      if (filter?.jobType !== undefined && job.jobType !== filter.jobType) continue;
      const isPendingDue = job.status === 'pending' && job.nextAttemptAtMs <= nowMs;
      const isExpiredLease =
        job.status === 'leased' &&
        job.leaseExpiresAtMs !== null &&
        job.leaseExpiresAtMs <= nowMs;

      if (!isPendingDue && !isExpiredLease) continue;

      const leaseToken = `lease_${randomBytes(8).toString('hex')}`;
      job.status = 'leased';
      job.leaseOwner = workerId;
      job.leaseToken = leaseToken;
      job.leaseExpiresAtMs = nowMs + leaseDurationMs;
      job.attempts += 1;
      job.updatedAtMs = nowMs;

      this.recordAudit(job, workerId, 'leased', { attempt: job.attempts, leaseExpiresAtMs: job.leaseExpiresAtMs });
      claimed.push({ ...job });
    }

    return claimed;
  }

  /**
   * Marks a leased job completed. Rejects stale/mismatched lease tokens (fencing).
   */
  completeJob(jobId: string, leaseToken: string, workerId: string): OutboxJobRecord {
    const job = this.jobs.get(jobId);
    if (!job) throw new OutboxStateError('NOT_FOUND', `Outbox job '${jobId}' not found.`);
    if (job.status === 'completed') return { ...job };
    if (job.status !== 'leased' || job.leaseToken !== leaseToken) {
      throw new OutboxStateError('STALE_LEASE', `Stale or invalid lease token for job '${jobId}'.`);
    }

    const nowMs = this.now();
    job.status = 'completed';
    job.leaseOwner = null;
    job.leaseToken = null;
    job.leaseExpiresAtMs = null;
    job.lastError = null;
    job.completedAtMs = nowMs;
    job.updatedAtMs = nowMs;

    this.recordAudit(job, workerId, 'completed', { attempts: job.attempts });
    return { ...job };
  }

  /**
   * Records a delivery failure: schedules exponential backoff retry or transitions to `dead_letter`.
   */
  failJob(
    jobId: string,
    leaseToken: string,
    workerId: string,
    errorMessage: string,
    baseDelayMs = 1_000,
  ): OutboxJobRecord {
    const job = this.jobs.get(jobId);
    if (!job) throw new OutboxStateError('NOT_FOUND', `Outbox job '${jobId}' not found.`);
    if (job.status !== 'leased' || job.leaseToken !== leaseToken) {
      throw new OutboxStateError('STALE_LEASE', `Stale or invalid lease token for job '${jobId}'.`);
    }

    const nowMs = this.now();
    const safeError = String(redactOutboxDiagnostics(errorMessage));
    job.leaseOwner = null;
    job.leaseToken = null;
    job.leaseExpiresAtMs = null;
    job.lastError = safeError;
    job.updatedAtMs = nowMs;

    if (job.attempts >= job.maxAttempts) {
      job.status = 'dead_letter';
      this.recordAudit(job, workerId, 'dead_lettered', { attempts: job.attempts, error: safeError });
    } else {
      const backoffMs = computeOutboxBackoffMs(job.attempts, baseDelayMs);
      job.status = 'pending';
      job.nextAttemptAtMs = nowMs + backoffMs;
      this.recordAudit(job, workerId, 'retry_scheduled', {
        attempts: job.attempts,
        backoffMs,
        error: safeError,
      });
    }

    return { ...job };
  }

  /**
   * Cancels a single pending, leased, dead-lettered, or already-cancelled job.
   * Leased jobs require the current lease token so a stale worker cannot cancel a takeover.
   */
  cancelJob(
    jobId: string,
    actor: string,
    reason: string,
    leaseToken?: string,
  ): OutboxJobRecord {
    const job = this.jobs.get(jobId);
    if (!job) throw new OutboxStateError('NOT_FOUND', `Outbox job '${jobId}' not found.`);
    if (job.status === 'completed' || job.status === 'cancelled') return { ...job };
    if (job.status === 'leased' && job.leaseToken !== leaseToken) {
      throw new OutboxStateError('STALE_LEASE', `Stale or invalid lease token for job '${jobId}'.`);
    }
    if (!actor.trim()) throw new OutboxStateError('INVALID_ACTOR', 'actor is required to cancel a job.');
    const safeReason = String(redactOutboxDiagnostics(reason || 'cancelled'));
    const nowMs = this.now();
    job.status = 'cancelled';
    job.leaseOwner = null;
    job.leaseToken = null;
    job.leaseExpiresAtMs = null;
    job.updatedAtMs = nowMs;
    this.recordAudit(job, actor, 'cancelled', { dedupKey: job.dedupKey, reason: safeReason });
    return { ...job };
  }

  /**
   * Cancels every non-terminal job in a tenant whose dedup key starts with the given prefix.
   * Used to revoke obsolete scheduled jobs such as deadline reminders after settlement,
   * revision, or consent opt-out. Idempotent; returns only jobs transitioned to cancelled.
   */
  cancelJobsByDedupPrefix(
    principal: OutboxPrincipal,
    tenantId: string,
    dedupKeyPrefix: string,
    reason: string,
  ): OutboxJobRecord[] {
    this.assertAuthorized(principal, tenantId);
    if (!tenantId.trim() || !dedupKeyPrefix.trim()) {
      throw new OutboxStateError('INVALID_JOB', 'tenantId and dedupKeyPrefix are required.');
    }
    const safeReason = String(redactOutboxDiagnostics(reason || 'cancelled'));
    const nowMs = this.now();
    const cancelled: OutboxJobRecord[] = [];
    for (const job of this.jobs.values()) {
      if (job.tenantId !== tenantId || !job.dedupKey.startsWith(dedupKeyPrefix)) continue;
      if (job.status === 'completed' || job.status === 'cancelled') continue;
      job.status = 'cancelled';
      job.leaseOwner = null;
      job.leaseToken = null;
      job.leaseExpiresAtMs = null;
      job.updatedAtMs = nowMs;
      this.recordAudit(job, principal.actorId, 'cancelled', {
        dedupKey: job.dedupKey,
        reason: safeReason,
      });
      cancelled.push({ ...job });
    }
    return cancelled;
  }

  /**
   * Inspects dead-lettered jobs for a tenant (redacting private payload fields).
   */
  inspectDeadLetter(principal: OutboxPrincipal, tenantId: string): Array<Omit<OutboxJobRecord, 'payload'> & { payloadRedacted: Record<string, unknown> }> {
    this.assertAuthorized(principal, tenantId);
    const items: Array<Omit<OutboxJobRecord, 'payload'> & { payloadRedacted: Record<string, unknown> }> = [];
    for (const job of this.jobs.values()) {
      if (job.tenantId === tenantId && job.status === 'dead_letter') {
        const { payload, ...meta } = job;
        items.push({
          ...meta,
          payloadRedacted: redactOutboxDiagnostics(payload) as Record<string, unknown>,
        });
      }
    }
    return items;
  }

  /**
   * Replays a dead-lettered notification/reconciliation job without repeating settlement
   * (preserves original `dedupKey` and `settlementId`).
   */
  replayDeadLetter(principal: OutboxPrincipal, jobId: string): OutboxJobRecord {
    const job = this.jobs.get(jobId);
    if (!job) throw new OutboxStateError('NOT_FOUND', `Outbox job '${jobId}' not found.`);
    this.assertAuthorized(principal, job.tenantId);

    if (job.status !== 'dead_letter') {
      throw new OutboxStateError('INVALID_STATE', `Job '${jobId}' is in status '${job.status}', not 'dead_letter'.`);
    }

    const nowMs = this.now();
    job.status = 'pending';
    job.attempts = 0;
    job.nextAttemptAtMs = nowMs;
    job.lastError = null;
    job.updatedAtMs = nowMs;

    this.recordAudit(job, principal.actorId, 'replayed', {
      dedupKey: job.dedupKey,
      settlementId: job.settlementId,
    });

    return { ...job };
  }

  getAuditLog(principal: OutboxPrincipal, tenantId: string): OutboxAuditEntry[] {
    this.assertAuthorized(principal, tenantId);
    return this.auditLog.filter((e) => e.tenantId === tenantId);
  }
}

