/**
 * Deterministic reference implementations of the PACT-119 projection interfaces.
 *
 * These are the documented deterministic fixtures used by tests and by the default
 * HTTP wiring until PACT-117 (issue #506) lands the durable settlement projection and
 * its storage. They are not a substitute for PACT-117: only the interfaces are the
 * contract, and the durable implementation replaces these without touching callers.
 *
 * Behaviour is deterministic:
 * - the repository returns records in insertion order grouped by subject;
 * - the store is idempotent on `(subject, digest)` and advances `revision` only when
 *   the digest changes.
 */

import type { PaidPactRecord } from './types';
import {
  normalizePaidHistorySubject,
  type PaidHistoryProjection,
  type PaidHistoryProjectionStore,
  type PaidHistoryWriteOutcome,
  type PaidPactRecordRepository,
  type StoredPaidHistoryProjection,
} from './projection';

/** In-memory {@link PaidPactRecordRepository} seeded with synthetic fixtures. */
export class InMemoryPaidPactRecordRepository implements PaidPactRecordRepository {
  private readonly bySubject = new Map<string, PaidPactRecord[]>();

  constructor(seed: readonly PaidPactRecord[] = []) {
    for (const record of seed) this.addRecord(record);
  }

  /** Replaces the stored final records for `subject`. */
  setRecords(subject: string, records: readonly PaidPactRecord[]): void {
    this.bySubject.set(normalizePaidHistorySubject(subject), [...records]);
  }

  addRecord(record: PaidPactRecord): void {
    const subject = normalizePaidHistorySubject(record.subject);
    const bucket = this.bySubject.get(subject) ?? [];
    bucket.push(record);
    this.bySubject.set(subject, bucket);
  }

  async listFinalRecords(subject: string): Promise<readonly PaidPactRecord[]> {
    return [...(this.bySubject.get(normalizePaidHistorySubject(subject)) ?? [])];
  }
}

/** In-memory {@link PaidHistoryProjectionStore} with `(subject, digest)` idempotency. */
export class InMemoryPaidHistoryProjectionStore implements PaidHistoryProjectionStore {
  private readonly records = new Map<string, StoredPaidHistoryProjection>();

  async save(projection: PaidHistoryProjection): Promise<PaidHistoryWriteOutcome> {
    const key = normalizePaidHistorySubject(projection.subject);
    const existing = this.records.get(key);

    if (!existing) {
      this.records.set(key, { projection, revision: 1, storedAt: projection.projectedAt });
      return 'created';
    }

    if (existing.projection.digest === projection.digest) {
      return 'unchanged';
    }

    this.records.set(key, {
      projection,
      revision: existing.revision + 1,
      storedAt: projection.projectedAt,
    });
    return 'updated';
  }

  async get(subject: string): Promise<StoredPaidHistoryProjection | null> {
    return this.records.get(normalizePaidHistorySubject(subject)) ?? null;
  }

  /** Test-only helper: the current stored revision, or 0 when nothing is stored. */
  revisionOf(subject: string): number {
    return this.records.get(normalizePaidHistorySubject(subject))?.revision ?? 0;
  }
}
