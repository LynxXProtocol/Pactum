/**
 * Eligibility projection for the `pact-005.v1` paid-history policy (PACT-119).
 *
 * The policy in `./policy.ts` answers one question for one already-in-hand array of
 * final records. This module turns that into a durable, replay-safe *projection*:
 *
 * - a deterministic {@link PaidHistoryProjection} (policy summary + uncertainty
 *   envelope + content digest), and
 * - a {@link PaidHistoryProjector} service that reads final records from a
 *   {@link PaidPactRecordRepository}, evaluates them, and stores the result through a
 *   {@link PaidHistoryProjectionStore} idempotently.
 *
 * # Ownership boundary
 *
 * The durable settlement projection and its storage are owned by PACT-117 (issue #506),
 * which is not complete in this tree. This module therefore does **not** read the
 * settlement store directly and does **not** own a database table. It integrates
 * through the agreed `PaidPactRecord` read boundary instead. A reference in-memory
 * implementation of both interfaces lives in `./memory.ts` for tests and for the
 * default (empty) HTTP wiring until PACT-117 lands.
 *
 * # Idempotency and replay safety
 *
 * A projection's identity is `(policyVersion, subject, digest)`, where `digest` is a
 * SHA-256 over the deterministic public projection content (it excludes `projectedAt`).
 * Re-projecting the same final records therefore produces the same digest and the store
 * reports `unchanged` instead of appending. The store assigns a monotonic `revision`
 * that only advances when the projection content changes, which is the audit handle.
 */

import { createHash } from 'node:crypto';

import { evaluatePaidHistory } from './policy';
import { computePaidHistoryUncertainty } from './uncertainty';
import {
  type PaidHistorySummary,
  type PaidHistoryUncertainty,
  type PaidPactRecord,
} from './types';

/** Version of the projection envelope (summary + uncertainty + digest). */
export const PAID_HISTORY_PROJECTION_VERSION = 'pact-119.v1' as const;

/**
 * A durable, address-scoped eligibility projection.
 *
 * It extends the allowlisted public summary, so it carries no private data. A
 * projection is never a single universal trust rating: it carries the eligibility
 * fact, its reason codes, and an explicit uncertainty envelope.
 */
export interface PaidHistoryProjection extends PaidHistorySummary {
  projectionVersion: typeof PAID_HISTORY_PROJECTION_VERSION;
  uncertainty: PaidHistoryUncertainty;
  /** SHA-256 over the deterministic public projection content; excludes `projectedAt`. */
  digest: string;
  /** Audit timestamp (ISO-8601, injected clock). Not part of {@link digest}. */
  projectedAt: string;
}

export interface ProjectPaidHistoryOptions {
  /** Injected clock so the projection is deterministic under test. */
  now?: () => Date;
}

/**
 * The agreed read boundary for final paid-pact records (PACT-117).
 *
 * Implementations must return at most one final record per pact for `subject`, each
 * with verified evidence, or an empty array when there is no stored history.
 */
export interface PaidPactRecordRepository {
  listFinalRecords(subject: string): Promise<readonly PaidPactRecord[]>;
}

/** Outcome of an idempotent projection write. */
export type PaidHistoryWriteOutcome = 'created' | 'unchanged' | 'updated';

/** A stored projection plus its audit metadata. */
export interface StoredPaidHistoryProjection {
  projection: PaidHistoryProjection;
  /** Monotonic per-subject revision. Advances only when the digest changes. */
  revision: number;
  /** ISO-8601 timestamp of the write that produced this revision. */
  storedAt: string;
}

/** Idempotent, replay-safe storage for eligibility projections. */
export interface PaidHistoryProjectionStore {
  /**
   * Upserts a projection keyed by `(policyVersion, subject, digest)`.
   *
   * - `created`   — no projection existed for the subject.
   * - `unchanged` — the stored digest already matches; **no write** is performed.
   * - `updated`   — a different digest replaced the previous projection.
   */
  save(projection: PaidHistoryProjection): Promise<PaidHistoryWriteOutcome>;
  get(subject: string): Promise<StoredPaidHistoryProjection | null>;
}

export type PaidHistoryProjectionErrorCode =
  | 'repository_unavailable'
  | 'store_unavailable';

/**
 * Typed, retry-aware failure for the projection pipeline.
 *
 * Every current failure is transient, so `retryable` is `true`: the caller may retry
 * the same `subject` without changing state, and the store is never left half-written
 * because `save` is only called after evaluation succeeds.
 */
export class PaidHistoryProjectionError extends Error {
  readonly code: PaidHistoryProjectionErrorCode;
  readonly retryable: boolean;
  readonly cause?: unknown;

  constructor(
    code: PaidHistoryProjectionErrorCode,
    retryable: boolean,
    message: string,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'PaidHistoryProjectionError';
    this.code = code;
    this.retryable = retryable;
    this.cause = cause;
  }
}

/** Normalizes a subject address the same way the policy does. Exported for stores. */
export function normalizePaidHistorySubject(value: string): string {
  return value.trim().toUpperCase();
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Deterministic public content that defines a projection's identity. */
function projectionDigestContent(
  summary: PaidHistorySummary,
  uncertainty: PaidHistoryUncertainty,
): unknown {
  return {
    policyVersion: summary.policyVersion,
    projectionVersion: PAID_HISTORY_PROJECTION_VERSION,
    subject: summary.subject,
    eligible: summary.eligible,
    reasonCodes: summary.reasonCodes,
    requirements: summary.requirements,
    categories: summary.categories,
    qualifying: summary.qualifying,
    diagnostics: {
      inputRecords: summary.diagnostics.inputRecords,
      acceptedRecords: summary.diagnostics.acceptedRecords,
      rejectedRecords: summary.diagnostics.rejectedRecords,
      duplicateRecordsIgnored: summary.diagnostics.duplicateRecordsIgnored,
      rejectionReasons: summary.diagnostics.rejectionReasons,
    },
    uncertainty: {
      level: uncertainty.level,
      factors: uncertainty.factors,
      qualifyingCompletionsNeeded: uncertainty.qualifyingCompletionsNeeded,
      distinctCounterpartiesNeeded: uncertainty.distinctCounterpartiesNeeded,
      countedExcludedByCap: uncertainty.countedExcludedByCap,
    },
  };
}

/**
 * Projects one subject's final records into a deterministic eligibility projection.
 *
 * Deterministic given the same record set and clock: input order does not matter, and
 * `projectedAt` is the only field outside the digest.
 *
 * Throws only for caller misuse (empty subject / non-array records), matching
 * `evaluatePaidHistory`.
 */
export function projectPaidHistory(
  subjectInput: string,
  records: readonly PaidPactRecord[],
  options: ProjectPaidHistoryOptions = {},
): PaidHistoryProjection {
  const summary = evaluatePaidHistory(subjectInput, records);
  const uncertainty = computePaidHistoryUncertainty(summary);
  const digest = createHash('sha256')
    .update(stableStringify(projectionDigestContent(summary, uncertainty)))
    .digest('hex');
  const projectedAt = (options.now?.() ?? new Date()).toISOString();

  return {
    ...summary,
    projectionVersion: PAID_HISTORY_PROJECTION_VERSION,
    uncertainty,
    digest,
    projectedAt,
  };
}

export interface PaidHistoryProjectorOptions {
  now?: () => Date;
}

/**
 * Reads final records through the PACT-117 boundary, evaluates them, and stores the
 * projection idempotently.
 *
 * Concurrency and partial-failure semantics:
 * - Concurrent `project` calls for the same subject share a single in-flight run, so
 *   exactly one repository read and one store write happen per content change.
 * - A repository failure surfaces as a retryable `repository_unavailable` error and
 *   nothing is written.
 * - A store failure surfaces as a retryable `store_unavailable` error; because the
 *   write is a single idempotent `save`, retrying the same subject recovers cleanly.
 */
export class PaidHistoryProjector {
  private readonly inFlight = new Map<string, Promise<PaidHistoryProjection>>();

  constructor(
    private readonly repository: PaidPactRecordRepository,
    private readonly store: PaidHistoryProjectionStore,
    private readonly options: PaidHistoryProjectorOptions = {},
  ) {}

  /** Evaluates and persists the subject's projection, returning it. */
  async project(subjectInput: string): Promise<PaidHistoryProjection> {
    const subject = this.normalizeSubject(subjectInput);

    const existing = this.inFlight.get(subject);
    if (existing) return existing;

    const run = this.runProjection(subject).finally(() => this.inFlight.delete(subject));
    this.inFlight.set(subject, run);
    return run;
  }

  /** Reads the stored projection without re-evaluating. */
  async get(subjectInput: string): Promise<StoredPaidHistoryProjection | null> {
    return this.store.get(this.normalizeSubject(subjectInput));
  }

  /** Returns the stored projection, projecting on demand when none is stored yet. */
  async getOrProject(subjectInput: string): Promise<StoredPaidHistoryProjection> {
    const subject = this.normalizeSubject(subjectInput);
    const stored = await this.store.get(subject);
    if (stored) return stored;

    await this.project(subject);
    const after = await this.store.get(subject);
    if (!after) {
      throw new PaidHistoryProjectionError(
        'store_unavailable',
        true,
        'Paid-history projection store did not return the projection it accepted',
      );
    }
    return after;
  }

  private normalizeSubject(subjectInput: string): string {
    if (typeof subjectInput !== 'string' || subjectInput.trim().length === 0) {
      throw new Error('Paid history projection requires a non-empty subject');
    }
    return normalizePaidHistorySubject(subjectInput);
  }

  private async runProjection(subject: string): Promise<PaidHistoryProjection> {
    let records: readonly PaidPactRecord[];
    try {
      records = await this.repository.listFinalRecords(subject);
    } catch (cause) {
      throw new PaidHistoryProjectionError(
        'repository_unavailable',
        true,
        `Failed to read final pact records for ${subject}`,
        cause,
      );
    }

    const projection = projectPaidHistory(subject, records, this.options);

    try {
      await this.store.save(projection);
    } catch (cause) {
      throw new PaidHistoryProjectionError(
        'store_unavailable',
        true,
        `Failed to persist paid-history projection for ${subject}`,
        cause,
      );
    }

    return projection;
  }
}
