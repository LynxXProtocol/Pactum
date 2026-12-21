import crypto from 'node:crypto';
import { Pool } from 'pg';
import { normalizeStellarAddress, STELLAR_ADDRESS_REGEX } from '../../auth';
import {
  EvidenceError,
  EvidencePrincipal,
  EvidenceService,
  InMemoryEvidenceStore,
  PactAccess,
  PactAccessDirectory,
  ReadToken,
} from '../../evidence/evidenceService';
import { PactStore, resolvePactInboxRole } from './store';
import {
  PactConflictError,
  PactError,
  PactForbiddenError,
  PactNotFoundError,
  PactRecord,
  PactValidationError,
} from './types';

export type DisputeStatus = 'active' | 'resolved';
export type DisputeOutcomeKind = 'paid' | 'refunded' | 'split_resolved' | 'cancelled';
export type RationaleOutcomeKind = 'note' | DisputeOutcomeKind;

export interface DisputeStateRecord {
  readonly pactId: string;
  readonly status: DisputeStatus;
  readonly openedBy: string;
  readonly openedReasonHash: string;
  readonly feeRecipient: string | null;
  readonly fixedFeeMinor: number;
  readonly openedAt: string;
  readonly resolvedAt: string | null;
  readonly resolutionDigest: string | null;
}

export interface DisputeEvidenceRecord {
  readonly id: string;
  readonly pactId: string;
  readonly evidenceId: string;
  readonly uploaderRole: 'buyer' | 'seller';
  readonly uploaderAddress: string;
  readonly version: number;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly submittedAt: string;
}

export interface DisputeRationaleEntry {
  readonly id: string;
  readonly pactId: string;
  readonly sequence: number;
  readonly resolverAddress: string;
  readonly outcomeKind: RationaleOutcomeKind;
  readonly rationaleDigest: string;
  readonly previousDigest: string | null;
  readonly rationaleSummary: string;
  readonly recordedAt: string;
}

export interface ResolverAllocationRecord {
  readonly id: string;
  readonly pactId: string;
  readonly resolverAddress: string;
  readonly sellerRecipient: string;
  readonly buyerRecipient: string;
  readonly feeRecipient: string | null;
  readonly sellerAmountMinor: number;
  readonly buyerAmountMinor: number;
  readonly fixedFeeMinor: number;
  readonly totalAmountMinor: number;
  readonly outcomeKind: DisputeOutcomeKind;
  readonly rationaleId: string;
  readonly rationaleDigest: string;
  readonly allocationDigest: string;
  readonly allocatedAt: string;
}

export interface ResolverCaseRecord {
  readonly pactId: string;
  readonly resolverAddress: string;
  readonly disputeStatus: 'active';
  readonly openedAt: string;
  readonly acceptedVersion: number;
  readonly termsHash: string;
  readonly rationaleCount: number;
  readonly latestRationaleDigest: string | null;
}

export interface ResolverCaseAccessAuditEntry {
  readonly at: string;
  readonly actorAddress: string;
  readonly action: 'list_resolver_cases';
  readonly outcome: 'success' | 'denied';
  readonly caseCount: number;
  readonly conflictCount: number;
}

export interface CommandExecutionResult<T> {
  readonly data: T;
  readonly duplicate: boolean;
}

interface IdempotencyEntry<T> {
  readonly fingerprint: string;
  readonly data: T;
}

function sha256Hex(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function hasAnyAddress(
  target: string | null | undefined,
  actorAddresses: readonly string[],
): boolean {
  if (!target) return false;
  const normalizedTarget = normalizeStellarAddress(target);
  return actorAddresses.some((addr) => normalizeStellarAddress(addr) === normalizedTarget);
}

function resolveParticipantRole(
  pact: PactRecord,
  actorAddresses: readonly string[],
): 'buyer' | 'seller' | 'resolver' | null {
  if (hasAnyAddress(pact.seller, actorAddresses)) return 'seller';
  if (hasAnyAddress(pact.buyer, actorAddresses)) return 'buyer';
  if (hasAnyAddress(pact.resolver, actorAddresses)) return 'resolver';
  return null;
}

function deriveOutcomeKind(
  sellerAmountMinor: number,
  buyerAmountMinor: number,
): DisputeOutcomeKind {
  if (sellerAmountMinor > 0 && buyerAmountMinor > 0) return 'split_resolved';
  if (sellerAmountMinor > 0) return 'paid';
  if (buyerAmountMinor > 0) return 'refunded';
  return 'cancelled';
}

function requireIdempotencyKey(key: string | undefined): string {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (!trimmed || trimmed.length > 128) {
    throw new PactValidationError(
      'MISSING_IDEMPOTENCY_KEY',
      'Idempotency-Key header or idempotencyKey field (1..128 chars) is required',
    );
  }
  return trimmed;
}

function assertNonNegativeSafeInt(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new PactValidationError(
      'INVALID_AMOUNT',
      `${fieldName} must be a non-negative safe integer`,
    );
  }
}

export interface PactDisputeStore {
  getDisputeState(pactId: string): Promise<DisputeStateRecord | null>;
  saveDisputeState(state: DisputeStateRecord): Promise<void>;

  appendEvidence(
    record: DisputeEvidenceRecord,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<void>;
  listEvidence(pactId: string): Promise<readonly DisputeEvidenceRecord[]>;
  findEvidenceById(pactId: string, evidenceId: string): Promise<DisputeEvidenceRecord | null>;

  appendRationale(
    entry: DisputeRationaleEntry,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<void>;
  listRationales(pactId: string): Promise<readonly DisputeRationaleEntry[]>;

  saveAllocation(
    allocation: ResolverAllocationRecord,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<void>;
  getAllocation(pactId: string): Promise<ResolverAllocationRecord | null>;

  getIdempotencyRecord<T>(scopeKey: string): Promise<IdempotencyEntry<T> | null>;
  setIdempotencyRecord<T>(scopeKey: string, entry: IdempotencyEntry<T>): Promise<void>;

  withPactLock<T>(pactId: string, fn: () => Promise<T>): Promise<T>;
}

export class InMemoryPactDisputeStore implements PactDisputeStore {
  private readonly states = new Map<string, DisputeStateRecord>();
  private readonly evidence = new Map<string, DisputeEvidenceRecord[]>();
  private readonly rationales = new Map<string, DisputeRationaleEntry[]>();
  private readonly allocations = new Map<string, ResolverAllocationRecord>();
  private readonly idempotency = new Map<string, IdempotencyEntry<unknown>>();
  private readonly locks = new Map<string, Promise<void>>();

  async getDisputeState(pactId: string): Promise<DisputeStateRecord | null> {
    const state = this.states.get(pactId);
    return state ? Object.freeze({ ...state }) : null;
  }

  async saveDisputeState(state: DisputeStateRecord): Promise<void> {
    this.states.set(state.pactId, Object.freeze({ ...state }));
  }

  async appendEvidence(
    record: DisputeEvidenceRecord,
    _idempotencyKey: string,
    _fingerprint: string,
  ): Promise<void> {
    const list = this.evidence.get(record.pactId) ?? [];
    list.push(Object.freeze({ ...record }));
    this.evidence.set(record.pactId, list);
  }

  async listEvidence(pactId: string): Promise<readonly DisputeEvidenceRecord[]> {
    return (this.evidence.get(pactId) ?? []).map((item) => Object.freeze({ ...item }));
  }

  async findEvidenceById(
    pactId: string,
    evidenceId: string,
  ): Promise<DisputeEvidenceRecord | null> {
    const found = (this.evidence.get(pactId) ?? []).find(
      (item) => item.evidenceId === evidenceId || item.id === evidenceId,
    );
    return found ? Object.freeze({ ...found }) : null;
  }

  async appendRationale(
    entry: DisputeRationaleEntry,
    _idempotencyKey: string,
    _fingerprint: string,
  ): Promise<void> {
    const list = this.rationales.get(entry.pactId) ?? [];
    if (list.some((existing) => existing.sequence === entry.sequence)) {
      throw new PactConflictError('RATIONALE_SEQUENCE_CONFLICT', 'Duplicate rationale sequence');
    }
    list.push(Object.freeze({ ...entry }));
    this.rationales.set(entry.pactId, list);
  }

  async listRationales(pactId: string): Promise<readonly DisputeRationaleEntry[]> {
    return (this.rationales.get(pactId) ?? []).map((item) => Object.freeze({ ...item }));
  }

  async saveAllocation(
    allocation: ResolverAllocationRecord,
    _idempotencyKey: string,
    _fingerprint: string,
  ): Promise<void> {
    if (this.allocations.has(allocation.pactId)) {
      throw new PactConflictError(
        'ALREADY_RESOLVED',
        'Dispute allocation has already been finalized for this pact',
      );
    }
    this.allocations.set(allocation.pactId, Object.freeze({ ...allocation }));
  }

  async getAllocation(pactId: string): Promise<ResolverAllocationRecord | null> {
    const found = this.allocations.get(pactId);
    return found ? Object.freeze({ ...found }) : null;
  }

  async getIdempotencyRecord<T>(scopeKey: string): Promise<IdempotencyEntry<T> | null> {
    const found = this.idempotency.get(scopeKey);
    return found ? (found as IdempotencyEntry<T>) : null;
  }

  async setIdempotencyRecord<T>(scopeKey: string, entry: IdempotencyEntry<T>): Promise<void> {
    this.idempotency.set(scopeKey, entry as IdempotencyEntry<unknown>);
  }

  async withPactLock<T>(pactId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(pactId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => next);
    this.locks.set(pactId, chained);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(pactId) === chained) {
        this.locks.delete(pactId);
      }
    }
  }
}

export class PostgresPactDisputeStore implements PactDisputeStore {
  private readonly memoryLocks = new Map<string, Promise<void>>();
  private readonly openIdempotency = new Map<string, IdempotencyEntry<unknown>>();

  constructor(private readonly pool: Pool) {}

  async getDisputeState(pactId: string): Promise<DisputeStateRecord | null> {
    const res = await this.pool.query(
      `SELECT pact_id, status, opened_by, opened_reason_hash, fee_recipient,
              fixed_fee_minor, opened_at, resolved_at, resolution_digest
       FROM pact_dispute_states
       WHERE pact_id = $1`,
      [pactId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      pactId: row.pact_id,
      status: row.status,
      openedBy: row.opened_by,
      openedReasonHash: row.opened_reason_hash,
      feeRecipient: row.fee_recipient ?? null,
      fixedFeeMinor: Number(row.fixed_fee_minor),
      openedAt: new Date(row.opened_at).toISOString(),
      resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
      resolutionDigest: row.resolution_digest ?? null,
    };
  }

  async saveDisputeState(state: DisputeStateRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO pact_dispute_states (
         pact_id, status, opened_by, opened_reason_hash, fee_recipient,
         fixed_fee_minor, opened_at, resolved_at, resolution_digest
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (pact_id) DO UPDATE SET
         status = EXCLUDED.status,
         resolved_at = EXCLUDED.resolved_at,
         resolution_digest = EXCLUDED.resolution_digest`,
      [
        state.pactId,
        state.status,
        state.openedBy,
        state.openedReasonHash,
        state.feeRecipient,
        state.fixedFeeMinor,
        state.openedAt,
        state.resolvedAt,
        state.resolutionDigest,
      ],
    );
  }

  async appendEvidence(
    record: DisputeEvidenceRecord,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO pact_dispute_evidence_submissions (
         id, pact_id, evidence_id, uploader_role, uploader_address, version,
         content_type, size_bytes, sha256, idempotency_key, payload_fingerprint, submitted_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        record.id,
        record.pactId,
        record.evidenceId,
        record.uploaderRole,
        record.uploaderAddress,
        record.version,
        record.contentType,
        record.sizeBytes,
        record.sha256,
        idempotencyKey,
        fingerprint,
        record.submittedAt,
      ],
    );
  }

  async listEvidence(pactId: string): Promise<readonly DisputeEvidenceRecord[]> {
    const res = await this.pool.query(
      `SELECT id, pact_id, evidence_id, uploader_role, uploader_address, version,
              content_type, size_bytes, sha256, submitted_at
       FROM pact_dispute_evidence_submissions
       WHERE pact_id = $1
       ORDER BY submitted_at ASC, version ASC`,
      [pactId],
    );
    return res.rows.map((row) => ({
      id: row.id,
      pactId: row.pact_id,
      evidenceId: row.evidence_id,
      uploaderRole: row.uploader_role,
      uploaderAddress: row.uploader_address,
      version: Number(row.version),
      contentType: row.content_type,
      sizeBytes: Number(row.size_bytes),
      sha256: row.sha256,
      submittedAt: new Date(row.submitted_at).toISOString(),
    }));
  }

  async findEvidenceById(
    pactId: string,
    evidenceId: string,
  ): Promise<DisputeEvidenceRecord | null> {
    const res = await this.pool.query(
      `SELECT id, pact_id, evidence_id, uploader_role, uploader_address, version,
              content_type, size_bytes, sha256, submitted_at
       FROM pact_dispute_evidence_submissions
       WHERE pact_id = $1 AND (evidence_id = $2 OR id = $2)
       LIMIT 1`,
      [pactId, evidenceId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      pactId: row.pact_id,
      evidenceId: row.evidence_id,
      uploaderRole: row.uploader_role,
      uploaderAddress: row.uploader_address,
      version: Number(row.version),
      contentType: row.content_type,
      sizeBytes: Number(row.size_bytes),
      sha256: row.sha256,
      submittedAt: new Date(row.submitted_at).toISOString(),
    };
  }

  async appendRationale(
    entry: DisputeRationaleEntry,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO pact_dispute_rationales (
         id, pact_id, sequence, resolver_address, outcome_kind, rationale_digest,
         previous_digest, rationale_summary, idempotency_key, payload_fingerprint, recorded_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        entry.id,
        entry.pactId,
        entry.sequence,
        entry.resolverAddress,
        entry.outcomeKind,
        entry.rationaleDigest,
        entry.previousDigest,
        entry.rationaleSummary,
        idempotencyKey,
        fingerprint,
        entry.recordedAt,
      ],
    );
  }

  async listRationales(pactId: string): Promise<readonly DisputeRationaleEntry[]> {
    const res = await this.pool.query(
      `SELECT id, pact_id, sequence, resolver_address, outcome_kind, rationale_digest,
              previous_digest, rationale_summary, recorded_at
       FROM pact_dispute_rationales
       WHERE pact_id = $1
       ORDER BY sequence ASC`,
      [pactId],
    );
    return res.rows.map((row) => ({
      id: row.id,
      pactId: row.pact_id,
      sequence: Number(row.sequence),
      resolverAddress: row.resolver_address,
      outcomeKind: row.outcome_kind,
      rationaleDigest: row.rationale_digest,
      previousDigest: row.previous_digest ?? null,
      rationaleSummary: row.rationale_summary,
      recordedAt: new Date(row.recorded_at).toISOString(),
    }));
  }

  async saveAllocation(
    allocation: ResolverAllocationRecord,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO pact_resolver_allocations (
           id, pact_id, resolver_address, seller_recipient, buyer_recipient, fee_recipient,
           seller_amount_minor, buyer_amount_minor, fixed_fee_minor, total_amount_minor,
           outcome_kind, rationale_id, rationale_digest, allocation_digest,
           idempotency_key, payload_fingerprint, allocated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          allocation.id,
          allocation.pactId,
          allocation.resolverAddress,
          allocation.sellerRecipient,
          allocation.buyerRecipient,
          allocation.feeRecipient,
          allocation.sellerAmountMinor,
          allocation.buyerAmountMinor,
          allocation.fixedFeeMinor,
          allocation.totalAmountMinor,
          allocation.outcomeKind,
          allocation.rationaleId,
          allocation.rationaleDigest,
          allocation.allocationDigest,
          idempotencyKey,
          fingerprint,
          allocation.allocatedAt,
        ],
      );
    } catch (err: unknown) {
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code?: string }).code === '23505'
      ) {
        throw new PactConflictError(
          'ALREADY_RESOLVED',
          'Dispute allocation has already been finalized for this pact',
        );
      }
      throw err;
    }
  }

  async getAllocation(pactId: string): Promise<ResolverAllocationRecord | null> {
    const res = await this.pool.query(
      `SELECT id, pact_id, resolver_address, seller_recipient, buyer_recipient, fee_recipient,
              seller_amount_minor, buyer_amount_minor, fixed_fee_minor, total_amount_minor,
              outcome_kind, rationale_id, rationale_digest, allocation_digest, allocated_at
       FROM pact_resolver_allocations
       WHERE pact_id = $1`,
      [pactId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      pactId: row.pact_id,
      resolverAddress: row.resolver_address,
      sellerRecipient: row.seller_recipient,
      buyerRecipient: row.buyer_recipient,
      feeRecipient: row.fee_recipient ?? null,
      sellerAmountMinor: Number(row.seller_amount_minor),
      buyerAmountMinor: Number(row.buyer_amount_minor),
      fixedFeeMinor: Number(row.fixed_fee_minor),
      totalAmountMinor: Number(row.total_amount_minor),
      outcomeKind: row.outcome_kind,
      rationaleId: row.rationale_id,
      rationaleDigest: row.rationale_digest,
      allocationDigest: row.allocation_digest,
      allocatedAt: new Date(row.allocated_at).toISOString(),
    };
  }

  async getIdempotencyRecord<T>(scopeKey: string): Promise<IdempotencyEntry<T> | null> {
    const cached = this.openIdempotency.get(scopeKey);
    return cached ? (cached as IdempotencyEntry<T>) : null;
  }

  async setIdempotencyRecord<T>(scopeKey: string, entry: IdempotencyEntry<T>): Promise<void> {
    this.openIdempotency.set(scopeKey, entry as IdempotencyEntry<unknown>);
  }

  async withPactLock<T>(pactId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.memoryLocks.get(pactId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => next);
    this.memoryLocks.set(pactId, chained);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.memoryLocks.get(pactId) === chained) {
        this.memoryLocks.delete(pactId);
      }
    }
  }
}

export interface PactDisputeServiceOptions {
  pactStore: PactStore;
  disputeStore?: PactDisputeStore;
  evidenceService?: EvidenceService;
  evidenceMasterKey?: Buffer;
  now?: () => Date;
  onAccessAudit?: (entry: ResolverCaseAccessAuditEntry) => void;
}

export class PactDisputeService {
  private readonly pactStore: PactStore;
  private readonly disputeStore: PactDisputeStore;
  private readonly evidenceService: EvidenceService;
  private readonly now: () => Date;
  private readonly onAccessAudit?: (entry: ResolverCaseAccessAuditEntry) => void;

  constructor(options: PactDisputeServiceOptions) {
    this.pactStore = options.pactStore;
    this.disputeStore = options.disputeStore ?? new InMemoryPactDisputeStore();
    this.now = options.now ?? (() => new Date());
    this.onAccessAudit = options.onAccessAudit;

    if (options.evidenceService) {
      this.evidenceService = options.evidenceService;
    } else {
      const directory: PactAccessDirectory = {
        getPactAccess: async (pactId: string): Promise<PactAccess | null> => {
          const pact = await this.pactStore.getPact(pactId);
          if (!pact || !pact.buyer) return null;
          const dispute = await this.disputeStore.getDisputeState(pactId);
          return {
            pactId: pact.id,
            buyerId: normalizeStellarAddress(pact.buyer),
            sellerId: normalizeStellarAddress(pact.seller),
            disputeActive: dispute?.status === 'active',
            resolverId: pact.resolver ? normalizeStellarAddress(pact.resolver) : undefined,
          };
        },
      };
      const masterKey =
        options.evidenceMasterKey ??
        crypto.createHash('sha256').update('pactum-dev-evidence-key').digest();
      this.evidenceService = new EvidenceService({
        store: new InMemoryEvidenceStore(),
        directory,
        masterKey,
        now: this.now,
      });
    }
  }

  private async requirePact(pactId: string): Promise<PactRecord> {
    const trimmed = pactId.trim();
    if (!trimmed) {
      throw new PactValidationError('INVALID_PACT_ID', 'Pact ID is required');
    }
    const pact = await this.pactStore.getPact(trimmed);
    if (!pact) {
      throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    }
    return pact;
  }

  private auditCaseAccess(
    actorAddress: string,
    outcome: ResolverCaseAccessAuditEntry['outcome'],
    caseCount: number,
    conflictCount: number,
  ): void {
    this.onAccessAudit?.({
      at: this.now().toISOString(),
      actorAddress: normalizeStellarAddress(actorAddress),
      action: 'list_resolver_cases',
      outcome,
      caseCount,
      conflictCount,
    });
  }

  async listResolverCases(input: {
    actorAddress: string;
    actorAddresses: readonly string[];
  }): Promise<readonly ResolverCaseRecord[]> {
    const actorAddress = normalizeStellarAddress(input.actorAddress);
    const candidates = await this.pactStore.listPactsForAddresses(input.actorAddresses);
    const resolverCandidates = candidates.filter((pact) =>
      hasAnyAddress(pact.resolver, input.actorAddresses),
    );

    if (resolverCandidates.length === 0) {
      this.auditCaseAccess(actorAddress, 'denied', 0, 0);
      throw new PactForbiddenError(
        'RESOLVER_REQUIRED',
        'Only a designated pact resolver may query resolver cases',
      );
    }

    const cases: ResolverCaseRecord[] = [];
    let conflictCount = 0;

    for (const pact of resolverCandidates) {
      const resolverAddress = normalizeStellarAddress(pact.resolver!);
      const role = resolvePactInboxRole(pact, input.actorAddresses);
      const hasConflict =
        role !== 'resolver' ||
        normalizeStellarAddress(pact.seller) === resolverAddress ||
        (pact.buyer !== null && normalizeStellarAddress(pact.buyer) === resolverAddress);

      if (hasConflict) {
        conflictCount += 1;
        continue;
      }

      const dispute = await this.disputeStore.getDisputeState(pact.id);
      if (!dispute || dispute.status !== 'active') continue;

      const rationales = await this.disputeStore.listRationales(pact.id);
      const latest = rationales[rationales.length - 1];
      cases.push(
        Object.freeze({
          pactId: pact.id,
          resolverAddress,
          disputeStatus: 'active',
          openedAt: dispute.openedAt,
          acceptedVersion: pact.acceptedVersion ?? pact.currentVersion,
          termsHash: pact.termsHash,
          rationaleCount: rationales.length,
          latestRationaleDigest: latest?.rationaleDigest ?? null,
        }),
      );
    }

    cases.sort((a, b) => b.openedAt.localeCompare(a.openedAt) || a.pactId.localeCompare(b.pactId));
    this.auditCaseAccess(actorAddress, 'success', cases.length, conflictCount);
    return cases;
  }

  private async checkIdempotency<T>(
    scopeKey: string,
    fingerprint: string,
  ): Promise<CommandExecutionResult<T> | null> {
    const existing = await this.disputeStore.getIdempotencyRecord<T>(scopeKey);
    if (!existing) return null;
    if (existing.fingerprint !== fingerprint) {
      throw new PactConflictError(
        'IDEMPOTENCY_CONFLICT',
        'Idempotency key was already used with a different command payload',
      );
    }
    return { data: existing.data, duplicate: true };
  }

  async openDispute(input: {
    pactId: string;
    actorAddress: string;
    actorAddresses: readonly string[];
    reason: string;
    feeRecipient?: string | null;
    fixedFeeMinor?: number;
    idempotencyKey?: string;
  }): Promise<CommandExecutionResult<DisputeStateRecord>> {
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > 2000) {
      throw new PactValidationError('INVALID_REASON', 'Dispute reason must be 1..2000 characters');
    }

    const fixedFeeMinor = input.fixedFeeMinor ?? 0;
    assertNonNegativeSafeInt(fixedFeeMinor, 'fixedFeeMinor');

    const feeRecipient =
      input.feeRecipient !== undefined && input.feeRecipient !== null && input.feeRecipient !== ''
        ? normalizeStellarAddress(input.feeRecipient)
        : null;
    if (feeRecipient && !STELLAR_ADDRESS_REGEX.test(feeRecipient)) {
      throw new PactValidationError(
        'INVALID_FEE_RECIPIENT',
        'Invalid Stellar fee recipient address',
      );
    }
    if (fixedFeeMinor > 0 && !feeRecipient) {
      throw new PactValidationError(
        'FEE_RECIPIENT_REQUIRED',
        'feeRecipient is required when fixedFeeMinor > 0',
      );
    }

    const actor = normalizeStellarAddress(input.actorAddress);
    const scopeKey = `open:${input.pactId}:${actor}:${idempotencyKey}`;
    const fingerprint = sha256Hex({
      pactId: input.pactId,
      reason,
      feeRecipient,
      fixedFeeMinor,
    });

    return this.disputeStore.withPactLock(input.pactId, async () => {
      const replay = await this.checkIdempotency<DisputeStateRecord>(scopeKey, fingerprint);
      if (replay) return replay;

      const pact = await this.requirePact(input.pactId);
      const role = resolveParticipantRole(pact, input.actorAddresses);
      if (role !== 'buyer' && role !== 'seller') {
        throw new PactForbiddenError(
          'PARTICIPANT_REQUIRED',
          'Only the pact buyer or seller may open a dispute',
        );
      }
      if (pact.status !== 'accepted' && pact.status !== 'frozen') {
        throw new PactConflictError(
          'INVALID_PACT_STATE',
          'Disputes can only be opened on accepted pacts',
        );
      }
      if (fixedFeeMinor > pact.terms.amountMinor) {
        throw new PactValidationError(
          'FEE_EXCEEDS_AMOUNT',
          'fixedFeeMinor cannot exceed pact amount',
        );
      }

      const existingState = await this.disputeStore.getDisputeState(pact.id);
      if (existingState) {
        if (existingState.status === 'resolved') {
          throw new PactConflictError('ALREADY_RESOLVED', 'Dispute has already been resolved');
        }
        throw new PactConflictError('DISPUTE_ALREADY_ACTIVE', 'Dispute is already active');
      }

      const state: DisputeStateRecord = Object.freeze({
        pactId: pact.id,
        status: 'active',
        openedBy: actor,
        openedReasonHash: sha256Hex({ pactId: pact.id, reason }),
        feeRecipient,
        fixedFeeMinor,
        openedAt: this.now().toISOString(),
        resolvedAt: null,
        resolutionDigest: null,
      });

      await this.disputeStore.saveDisputeState(state);
      await this.disputeStore.setIdempotencyRecord(scopeKey, { fingerprint, data: state });
      return { data: state, duplicate: false };
    });
  }

  async submitEvidence(input: {
    pactId: string;
    actorAddress: string;
    actorAddresses: readonly string[];
    contentType: string;
    contentBase64: string;
    idempotencyKey?: string;
  }): Promise<CommandExecutionResult<DisputeEvidenceRecord>> {
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    if (typeof input.contentBase64 !== 'string' || input.contentBase64.trim().length === 0) {
      throw new PactValidationError('INVALID_EVIDENCE', 'contentBase64 payload is required');
    }
    const rawBase64 = input.contentBase64.trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(rawBase64) || rawBase64.length % 4 !== 0) {
      throw new PactValidationError('INVALID_BASE64', 'Evidence payload must be valid base64');
    }
    const bytes = Buffer.from(rawBase64, 'base64');
    const actor = normalizeStellarAddress(input.actorAddress);
    const contentSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const scopeKey = `evidence:${input.pactId}:${actor}:${idempotencyKey}`;
    const fingerprint = sha256Hex({
      pactId: input.pactId,
      contentType: input.contentType,
      contentSha256,
    });

    return this.disputeStore.withPactLock(input.pactId, async () => {
      const replay = await this.checkIdempotency<DisputeEvidenceRecord>(scopeKey, fingerprint);
      if (replay) return replay;

      const pact = await this.requirePact(input.pactId);
      const role = resolveParticipantRole(pact, input.actorAddresses);
      if (role !== 'buyer' && role !== 'seller') {
        throw new PactForbiddenError(
          'PARTICIPANT_REQUIRED',
          'Only the pact buyer or seller may submit dispute evidence',
        );
      }

      const dispute = await this.disputeStore.getDisputeState(pact.id);
      if (!dispute || dispute.status !== 'active') {
        throw new PactConflictError(
          'DISPUTE_NOT_ACTIVE',
          'Evidence can only be submitted while a dispute is active',
        );
      }

      const principal: EvidencePrincipal = {
        id:
          role === 'buyer'
            ? normalizeStellarAddress(pact.buyer!)
            : normalizeStellarAddress(pact.seller),
        role,
      };

      let uploaded;
      try {
        uploaded = await this.evidenceService.upload(principal, {
          pactId: pact.id,
          contentType: input.contentType,
          bytes,
        });
      } catch (err) {
        if (err instanceof EvidenceError) {
          throw new PactError(err.status, err.code, err.message);
        }
        throw err;
      }

      const record: DisputeEvidenceRecord = Object.freeze({
        id: crypto.randomUUID(),
        pactId: pact.id,
        evidenceId: uploaded.evidenceId,
        uploaderRole: role,
        uploaderAddress: principal.id,
        version: uploaded.version,
        contentType: input.contentType,
        sizeBytes: uploaded.sizeBytes,
        sha256: uploaded.sha256,
        submittedAt: this.now().toISOString(),
      });

      await this.disputeStore.appendEvidence(record, idempotencyKey, fingerprint);
      await this.disputeStore.setIdempotencyRecord(scopeKey, { fingerprint, data: record });
      return { data: record, duplicate: false };
    });
  }

  async listEvidence(input: {
    pactId: string;
    actorAddresses: readonly string[];
  }): Promise<readonly DisputeEvidenceRecord[]> {
    const pact = await this.requirePact(input.pactId);
    const role = resolveParticipantRole(pact, input.actorAddresses);
    if (!role) {
      throw new PactForbiddenError(
        'EVIDENCE_FORBIDDEN',
        'Only authorized pact participants may view dispute evidence',
      );
    }
    if (role === 'resolver') {
      const dispute = await this.disputeStore.getDisputeState(pact.id);
      if (!dispute || dispute.status !== 'active') {
        throw new PactForbiddenError(
          'RESOLVER_ACCESS_REVOKED',
          'Resolver evidence access is restricted to active disputes',
        );
      }
    }
    return this.disputeStore.listEvidence(pact.id);
  }

  async issueEvidenceReadToken(input: {
    pactId: string;
    evidenceId: string;
    actorAddresses: readonly string[];
  }): Promise<ReadToken> {
    const pact = await this.requirePact(input.pactId);
    const role = resolveParticipantRole(pact, input.actorAddresses);
    if (!role) {
      throw new PactForbiddenError(
        'EVIDENCE_FORBIDDEN',
        'Only authorized pact participants may access dispute evidence',
      );
    }
    const existing = await this.disputeStore.findEvidenceById(pact.id, input.evidenceId);
    if (!existing) {
      throw new PactNotFoundError('EVIDENCE_NOT_FOUND', 'Dispute evidence not found');
    }

    const principalId =
      role === 'seller'
        ? normalizeStellarAddress(pact.seller)
        : role === 'buyer'
          ? normalizeStellarAddress(pact.buyer!)
          : normalizeStellarAddress(pact.resolver!);

    try {
      return await this.evidenceService.issueReadToken(
        { id: principalId, role },
        existing.evidenceId,
      );
    } catch (err) {
      if (err instanceof EvidenceError) {
        throw new PactError(err.status, err.code, err.message);
      }
      throw err;
    }
  }

  async appendRationale(input: {
    pactId: string;
    actorAddress: string;
    actorAddresses: readonly string[];
    rationaleSummary: string;
    outcomeKind?: RationaleOutcomeKind;
    idempotencyKey?: string;
  }): Promise<CommandExecutionResult<DisputeRationaleEntry>> {
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const summary = input.rationaleSummary.trim();
    if (summary.length === 0 || summary.length > 4000) {
      throw new PactValidationError(
        'INVALID_RATIONALE',
        'rationaleSummary must be 1..4000 characters',
      );
    }
    const outcomeKind: RationaleOutcomeKind = input.outcomeKind ?? 'note';
    const actor = normalizeStellarAddress(input.actorAddress);
    const scopeKey = `rationale:${input.pactId}:${actor}:${idempotencyKey}`;
    const fingerprint = sha256Hex({
      pactId: input.pactId,
      outcomeKind,
      rationaleSummary: summary,
    });

    return this.disputeStore.withPactLock(input.pactId, async () => {
      const replay = await this.checkIdempotency<DisputeRationaleEntry>(scopeKey, fingerprint);
      if (replay) return replay;

      const pact = await this.requirePact(input.pactId);
      const role = resolveParticipantRole(pact, input.actorAddresses);
      if (role !== 'resolver' || !pact.resolver) {
        throw new PactForbiddenError(
          'RESOLVER_ROLE_REQUIRED',
          'Only the designated pact resolver may record decision rationales',
        );
      }

      const dispute = await this.disputeStore.getDisputeState(pact.id);
      if (!dispute) {
        throw new PactConflictError(
          'DISPUTE_NOT_ACTIVE',
          'A dispute must exist before appending a decision rationale',
        );
      }

      const prior = await this.disputeStore.listRationales(pact.id);
      const previous = prior.length > 0 ? prior[prior.length - 1] : null;
      const sequence = (previous?.sequence ?? 0) + 1;
      const previousDigest = previous?.rationaleDigest ?? null;
      const recordedAt = this.now().toISOString();
      const resolverAddress = normalizeStellarAddress(pact.resolver);

      const rationaleDigest = sha256Hex({
        pactId: pact.id,
        sequence,
        resolverAddress,
        outcomeKind,
        previousDigest,
        rationaleSummary: summary,
      });

      const entry: DisputeRationaleEntry = Object.freeze({
        id: crypto.randomUUID(),
        pactId: pact.id,
        sequence,
        resolverAddress,
        outcomeKind,
        rationaleDigest,
        previousDigest,
        rationaleSummary: summary,
        recordedAt,
      });

      await this.disputeStore.appendRationale(entry, idempotencyKey, fingerprint);
      await this.disputeStore.setIdempotencyRecord(scopeKey, { fingerprint, data: entry });
      return { data: entry, duplicate: false };
    });
  }

  async listRationales(input: {
    pactId: string;
    actorAddresses: readonly string[];
  }): Promise<readonly DisputeRationaleEntry[]> {
    const pact = await this.requirePact(input.pactId);
    const role = resolveParticipantRole(pact, input.actorAddresses);
    if (!role) {
      throw new PactForbiddenError(
        'FORBIDDEN',
        'Only authorized pact participants may read decision rationales',
      );
    }
    return this.disputeStore.listRationales(pact.id);
  }

  async executeResolverAllocation(input: {
    pactId: string;
    actorAddress: string;
    actorAddresses: readonly string[];
    sellerRecipient: string;
    buyerRecipient: string;
    sellerAmountMinor: number;
    buyerAmountMinor: number;
    fixedFeeMinor?: number;
    feeRecipient?: string | null;
    rationaleSummary: string;
    idempotencyKey?: string;
  }): Promise<CommandExecutionResult<ResolverAllocationRecord>> {
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const summary = input.rationaleSummary.trim();
    if (summary.length === 0 || summary.length > 4000) {
      throw new PactValidationError(
        'INVALID_RATIONALE',
        'A non-empty decision rationaleSummary (1..4000 chars) is required',
      );
    }

    assertNonNegativeSafeInt(input.sellerAmountMinor, 'sellerAmountMinor');
    assertNonNegativeSafeInt(input.buyerAmountMinor, 'buyerAmountMinor');
    const fixedFeeMinor = input.fixedFeeMinor ?? 0;
    assertNonNegativeSafeInt(fixedFeeMinor, 'fixedFeeMinor');

    const sellerRecipient = normalizeStellarAddress(input.sellerRecipient);
    const buyerRecipient = normalizeStellarAddress(input.buyerRecipient);
    if (
      !STELLAR_ADDRESS_REGEX.test(sellerRecipient) ||
      !STELLAR_ADDRESS_REGEX.test(buyerRecipient)
    ) {
      throw new PactValidationError(
        'INVALID_RECIPIENT',
        'Recipients must be valid Stellar addresses',
      );
    }

    const feeRecipient =
      input.feeRecipient !== undefined && input.feeRecipient !== null && input.feeRecipient !== ''
        ? normalizeStellarAddress(input.feeRecipient)
        : null;
    if (feeRecipient && !STELLAR_ADDRESS_REGEX.test(feeRecipient)) {
      throw new PactValidationError(
        'INVALID_FEE_RECIPIENT',
        'Invalid Stellar fee recipient address',
      );
    }

    const actor = normalizeStellarAddress(input.actorAddress);
    const scopeKey = `allocation:${input.pactId}:${actor}:${idempotencyKey}`;
    const fingerprint = sha256Hex({
      pactId: input.pactId,
      sellerRecipient,
      buyerRecipient,
      feeRecipient,
      sellerAmountMinor: input.sellerAmountMinor,
      buyerAmountMinor: input.buyerAmountMinor,
      fixedFeeMinor,
      rationaleSummary: summary,
    });

    return this.disputeStore.withPactLock(input.pactId, async () => {
      const replay = await this.checkIdempotency<ResolverAllocationRecord>(scopeKey, fingerprint);
      if (replay) return replay;

      const pact = await this.requirePact(input.pactId);
      if (!pact.buyer) {
        throw new PactConflictError('PACT_NOT_ACCEPTED', 'Pact does not have an accepted buyer');
      }
      if (!pact.resolver) {
        throw new PactForbiddenError(
          'RESOLVER_NOT_CONFIGURED',
          'Pact does not have a designated resolver',
        );
      }

      const role = resolveParticipantRole(pact, input.actorAddresses);
      if (role !== 'resolver') {
        throw new PactForbiddenError(
          'RESOLVER_ROLE_REQUIRED',
          'Only the designated pact resolver may execute dispute allocations',
        );
      }

      const resolverAddress = normalizeStellarAddress(pact.resolver);
      const pactSeller = normalizeStellarAddress(pact.seller);
      const pactBuyer = normalizeStellarAddress(pact.buyer);
      if (resolverAddress === pactSeller || resolverAddress === pactBuyer) {
        throw new PactForbiddenError(
          'SELF_RESOLVER_FORBIDDEN',
          'Designated resolver must be independent from buyer and seller',
        );
      }

      const dispute = await this.disputeStore.getDisputeState(pact.id);
      if (!dispute) {
        throw new PactConflictError(
          'DISPUTE_NOT_ACTIVE',
          'Dispute must be opened before resolver allocation',
        );
      }
      if (dispute.status === 'resolved') {
        throw new PactConflictError(
          'ALREADY_RESOLVED',
          'Dispute allocation has already been finalized for this pact',
        );
      }

      // Enforce strict recipient boundaries: zero arbitrary diversion
      if (sellerRecipient !== pactSeller || buyerRecipient !== pactBuyer) {
        throw new PactValidationError(
          'INVALID_RECIPIENT',
          'Allocation recipients must match the agreed pact seller and buyer',
        );
      }
      if (fixedFeeMinor !== dispute.fixedFeeMinor) {
        throw new PactValidationError(
          'FEE_MISMATCH',
          'Allocation fixedFeeMinor must match the pact dispute fixed fee',
        );
      }
      if (fixedFeeMinor > 0 && feeRecipient !== dispute.feeRecipient) {
        throw new PactValidationError(
          'INVALID_FEE_RECIPIENT',
          'Allocation feeRecipient must match the configured fee recipient',
        );
      }

      const sum = input.sellerAmountMinor + input.buyerAmountMinor + fixedFeeMinor;
      if (sum !== pact.terms.amountMinor) {
        throw new PactValidationError(
          'ALLOCATION_SUM_MISMATCH',
          'sellerAmountMinor + buyerAmountMinor + fixedFeeMinor must equal pact amountMinor',
        );
      }

      const outcomeKind = deriveOutcomeKind(input.sellerAmountMinor, input.buyerAmountMinor);
      const priorRationales = await this.disputeStore.listRationales(pact.id);
      const previous =
        priorRationales.length > 0 ? priorRationales[priorRationales.length - 1] : null;
      const sequence = (previous?.sequence ?? 0) + 1;
      const previousDigest = previous?.rationaleDigest ?? null;
      const allocatedAt = this.now().toISOString();

      const rationaleDigest = sha256Hex({
        pactId: pact.id,
        sequence,
        resolverAddress,
        outcomeKind,
        previousDigest,
        rationaleSummary: summary,
      });

      const rationaleEntry: DisputeRationaleEntry = Object.freeze({
        id: crypto.randomUUID(),
        pactId: pact.id,
        sequence,
        resolverAddress,
        outcomeKind,
        rationaleDigest,
        previousDigest,
        rationaleSummary: summary,
        recordedAt: allocatedAt,
      });

      const allocationDigest = sha256Hex({
        pactId: pact.id,
        resolverAddress,
        sellerRecipient,
        buyerRecipient,
        feeRecipient: fixedFeeMinor > 0 ? feeRecipient : null,
        sellerAmountMinor: input.sellerAmountMinor,
        buyerAmountMinor: input.buyerAmountMinor,
        fixedFeeMinor,
        totalAmountMinor: pact.terms.amountMinor,
        outcomeKind,
        rationaleDigest,
      });

      const allocation: ResolverAllocationRecord = Object.freeze({
        id: crypto.randomUUID(),
        pactId: pact.id,
        resolverAddress,
        sellerRecipient,
        buyerRecipient,
        feeRecipient: fixedFeeMinor > 0 ? feeRecipient : null,
        sellerAmountMinor: input.sellerAmountMinor,
        buyerAmountMinor: input.buyerAmountMinor,
        fixedFeeMinor,
        totalAmountMinor: pact.terms.amountMinor,
        outcomeKind,
        rationaleId: rationaleEntry.id,
        rationaleDigest,
        allocationDigest,
        allocatedAt,
      });

      await this.disputeStore.appendRationale(
        rationaleEntry,
        `alloc-rationale:${idempotencyKey}`,
        fingerprint,
      );
      await this.disputeStore.saveAllocation(allocation, idempotencyKey, fingerprint);
      await this.disputeStore.saveDisputeState({
        ...dispute,
        status: 'resolved',
        resolvedAt: allocatedAt,
        resolutionDigest: allocationDigest,
      });

      await this.disputeStore.setIdempotencyRecord(scopeKey, { fingerprint, data: allocation });
      return { data: allocation, duplicate: false };
    });
  }

  async getAllocation(input: {
    pactId: string;
    actorAddresses: readonly string[];
  }): Promise<ResolverAllocationRecord | null> {
    const pact = await this.requirePact(input.pactId);
    const role = resolveParticipantRole(pact, input.actorAddresses);
    if (!role) {
      throw new PactForbiddenError(
        'FORBIDDEN',
        'Only authorized pact participants may view dispute allocations',
      );
    }
    return this.disputeStore.getAllocation(pact.id);
  }
}
