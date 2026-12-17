import { createHash } from 'node:crypto';

/**
 * Indexer reconciliation for payment-pact escrow state (PACT-074).
 *
 * RPC retention limits and provider downtime can hide escrow events from the
 * indexer, so the projected pact state can silently diverge from canonical
 * on-chain escrow state. This module compares the projection against
 * canonical state, records every discrepancy it finds, backfills missing
 * events from a configured archival source when one can serve them, and
 * explicitly marks the gaps that cannot be verified instead of pretending
 * the projection is complete.
 *
 * Dependency boundaries (both still open, so this module stops at their
 * agreed interfaces):
 * - PACT-029 (escrow provider adapter) owns reading canonical escrow state;
 *   reconciliation consumes it through {@link CanonicalEscrowSource}.
 * - PACT-073 (escrow event projector) owns applying events to pact state;
 *   reconciliation hands backfilled events to the caller for projection and
 *   never mutates projected state itself.
 *
 * Invariants:
 * - Reconciliation is read-only against canonical and projected state. The
 *   only writes are discrepancy records, and they are idempotent: a
 *   discrepancy id is a deterministic hash of its identity, so re-running
 *   reconciliation upserts instead of duplicating.
 * - Contradictory state (projection ahead of, or absent from, canonical) is
 *   recorded and left untouched. Nothing is auto-deleted or overwritten;
 *   an operator resolves it with the discrepancy record as evidence.
 * - A gap that archival sources cannot serve is `unverifiable`, never
 *   silently treated as verified. `report.clean` is false while any
 *   discrepancy is open or unverifiable.
 * - Audit entries carry pact ids and discrepancy kinds only — no amounts,
 *   no party addresses, no private pact terms.
 */

/** Canonical escrow state for one pact, as read through the provider adapter. */
export interface CanonicalEscrowRecord {
  pactId: string;
  /** Opaque escrow status string from the provider (e.g. funded/released). */
  status: string;
  /** Escrowed amount in stroops, decimal string (bigint-safe). */
  amountStroops: string;
  buyer: string;
  seller: string;
  /** Ledger sequence of the last on-chain change to this pact. */
  updatedAtLedger: number;
}

/** The indexer's projected view of the same pact. */
export interface ProjectedEscrowRecord {
  pactId: string;
  status: string;
  amountStroops: string;
  buyer: string;
  seller: string;
  /** Ledger sequence of the last event the projector applied for this pact. */
  lastEventLedger: number;
}

/** PACT-029 boundary: canonical escrow reads. */
export interface CanonicalEscrowSource {
  listPacts(): Promise<CanonicalEscrowRecord[]>;
}

/** PACT-073 boundary: projected pact state reads. */
export interface ProjectionSource {
  listProjected(): Promise<ProjectedEscrowRecord[]>;
}

/** One archived escrow event, opaque to reconciliation. */
export interface ArchivedEscrowEvent {
  pactId: string;
  ledgerSequence: number;
  /** Provider event name, e.g. `funded`, `released`, `refunded`, `disputed`. */
  type: string;
  /** Opaque provider payload, handed to the projector unchanged. */
  payload: unknown;
}

/**
 * Archival event source used to backfill history the live RPC no longer
 * retains. Returns `null` when the requested range is beyond the archive's
 * retention or the archive is unavailable — the caller must treat that as
 * an unverifiable gap, not as "no events happened".
 */
export interface ArchivalEventSource {
  fetchEvents(
    pactId: string,
    fromLedger: number,
    toLedger: number,
  ): Promise<ArchivedEscrowEvent[] | null>;
}

export type DiscrepancyKind =
  'missing_from_projection' | 'missing_from_canonical' | 'field_mismatch' | 'unverifiable_gap';

export type DiscrepancyStatus = 'open' | 'backfilled' | 'unverifiable';

export interface DiscrepancyRecord {
  /** Deterministic id: re-detecting the same discrepancy upserts. */
  id: string;
  pactId: string;
  kind: DiscrepancyKind;
  status: DiscrepancyStatus;
  /** Differing field names for `field_mismatch`; empty otherwise. */
  fields: string[];
  /** Canonical ledger the discrepancy was detected against, when known. */
  canonicalLedger: number | null;
  /** Ledger range that could not be verified, for `unverifiable_gap`. */
  gap: { fromLedger: number; toLedger: number } | null;
  /** Number of archival events recovered for a `backfilled` discrepancy. */
  backfilledEventCount: number;
  detectedAt: string;
}

export interface DiscrepancyStore {
  upsert(record: DiscrepancyRecord): Promise<void>;
  list(): Promise<DiscrepancyRecord[]>;
}

export class InMemoryDiscrepancyStore implements DiscrepancyStore {
  private readonly records = new Map<string, DiscrepancyRecord>();

  async upsert(record: DiscrepancyRecord): Promise<void> {
    this.records.set(record.id, { ...record, fields: [...record.fields] });
  }

  async list(): Promise<DiscrepancyRecord[]> {
    return [...this.records.values()].map((record) => ({
      ...record,
      fields: [...record.fields],
    }));
  }
}

export interface ReconciliationAuditEntry {
  at: string;
  action: 'discrepancy_recorded' | 'backfill_recovered' | 'gap_unverifiable';
  pactId: string;
  kind: DiscrepancyKind;
}

export interface ReconciliationReport {
  /** True only when every pact matched or was fully backfilled. */
  clean: boolean;
  checkedPacts: number;
  discrepancies: DiscrepancyRecord[];
  /** Events recovered from the archive, for the projector to apply. */
  backfilledEvents: ArchivedEscrowEvent[];
  audit: ReconciliationAuditEntry[];
}

export interface ReconcilerOptions {
  canonical: CanonicalEscrowSource;
  projection: ProjectionSource;
  /** Optional: without an archive, every missing-event gap is unverifiable. */
  archival?: ArchivalEventSource;
  store: DiscrepancyStore;
  /** For tests / deterministic runs. Defaults to `new Date()`. */
  now?: () => Date;
}

const COMPARED_FIELDS = ['status', 'amountStroops', 'buyer', 'seller'] as const;

function discrepancyId(
  pactId: string,
  kind: DiscrepancyKind,
  canonicalLedger: number | null,
  fields: string[],
): string {
  const identity = [pactId, kind, canonicalLedger ?? '', fields.join(',')].join('|');
  return createHash('sha256').update(identity).digest('hex').slice(0, 32);
}

function differingFields(
  canonical: CanonicalEscrowRecord,
  projected: ProjectedEscrowRecord,
): string[] {
  return COMPARED_FIELDS.filter((field) => canonical[field] !== projected[field]);
}

export class EscrowReconciler {
  private readonly now: () => Date;

  constructor(private readonly options: ReconcilerOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async reconcile(): Promise<ReconciliationReport> {
    const detectedAt = this.now().toISOString();
    const [canonicalPacts, projectedPacts] = await Promise.all([
      this.options.canonical.listPacts(),
      this.options.projection.listProjected(),
    ]);
    const projectedById = new Map(projectedPacts.map((pact) => [pact.pactId, pact]));
    const canonicalIds = new Set(canonicalPacts.map((pact) => pact.pactId));

    const discrepancies: DiscrepancyRecord[] = [];
    const backfilledEvents: ArchivedEscrowEvent[] = [];
    const audit: ReconciliationAuditEntry[] = [];

    const record = async (discrepancy: DiscrepancyRecord): Promise<void> => {
      discrepancies.push(discrepancy);
      await this.options.store.upsert(discrepancy);
      audit.push({
        at: detectedAt,
        action:
          discrepancy.status === 'backfilled'
            ? 'backfill_recovered'
            : discrepancy.status === 'unverifiable'
              ? 'gap_unverifiable'
              : 'discrepancy_recorded',
        pactId: discrepancy.pactId,
        kind: discrepancy.kind,
      });
    };

    // Attempt to recover the events between the projection's last applied
    // ledger and canonical state. Returns the recovered events, or null
    // when the gap cannot be verified from the configured archive.
    const tryBackfill = async (
      pactId: string,
      fromLedger: number,
      toLedger: number,
    ): Promise<ArchivedEscrowEvent[] | null> => {
      if (!this.options.archival) return null;
      const events = await this.options.archival.fetchEvents(pactId, fromLedger, toLedger);
      if (events === null) return null;
      // An archive that answers but holds nothing for a range canonical
      // state says changed is not proof of completeness.
      if (events.length === 0) return null;
      return events;
    };

    for (const canonical of canonicalPacts) {
      const projected = projectedById.get(canonical.pactId);

      if (!projected) {
        const events = await tryBackfill(canonical.pactId, 0, canonical.updatedAtLedger);
        if (events) {
          backfilledEvents.push(...events);
          await record({
            id: discrepancyId(
              canonical.pactId,
              'missing_from_projection',
              canonical.updatedAtLedger,
              [],
            ),
            pactId: canonical.pactId,
            kind: 'missing_from_projection',
            status: 'backfilled',
            fields: [],
            canonicalLedger: canonical.updatedAtLedger,
            gap: null,
            backfilledEventCount: events.length,
            detectedAt,
          });
        } else {
          await record({
            id: discrepancyId(canonical.pactId, 'unverifiable_gap', canonical.updatedAtLedger, []),
            pactId: canonical.pactId,
            kind: 'unverifiable_gap',
            status: 'unverifiable',
            fields: [],
            canonicalLedger: canonical.updatedAtLedger,
            gap: { fromLedger: 0, toLedger: canonical.updatedAtLedger },
            backfilledEventCount: 0,
            detectedAt,
          });
        }
        continue;
      }

      const fields = differingFields(canonical, projected);
      if (fields.length === 0) continue;

      if (projected.lastEventLedger < canonical.updatedAtLedger) {
        // Projection is behind canonical: events were missed. Backfill the
        // missing range if the archive can serve it.
        const events = await tryBackfill(
          canonical.pactId,
          projected.lastEventLedger + 1,
          canonical.updatedAtLedger,
        );
        if (events) {
          backfilledEvents.push(...events);
          await record({
            id: discrepancyId(
              canonical.pactId,
              'field_mismatch',
              canonical.updatedAtLedger,
              fields,
            ),
            pactId: canonical.pactId,
            kind: 'field_mismatch',
            status: 'backfilled',
            fields,
            canonicalLedger: canonical.updatedAtLedger,
            gap: null,
            backfilledEventCount: events.length,
            detectedAt,
          });
        } else {
          await record({
            id: discrepancyId(
              canonical.pactId,
              'unverifiable_gap',
              canonical.updatedAtLedger,
              fields,
            ),
            pactId: canonical.pactId,
            kind: 'unverifiable_gap',
            status: 'unverifiable',
            fields,
            canonicalLedger: canonical.updatedAtLedger,
            gap: {
              fromLedger: projected.lastEventLedger + 1,
              toLedger: canonical.updatedAtLedger,
            },
            backfilledEventCount: 0,
            detectedAt,
          });
        }
      } else {
        // Projection is at or ahead of canonical yet disagrees: contradictory
        // state. Record it; never overwrite either side automatically.
        await record({
          id: discrepancyId(canonical.pactId, 'field_mismatch', canonical.updatedAtLedger, fields),
          pactId: canonical.pactId,
          kind: 'field_mismatch',
          status: 'open',
          fields,
          canonicalLedger: canonical.updatedAtLedger,
          gap: null,
          backfilledEventCount: 0,
          detectedAt,
        });
      }
    }

    for (const projected of projectedPacts) {
      if (canonicalIds.has(projected.pactId)) continue;
      await record({
        id: discrepancyId(projected.pactId, 'missing_from_canonical', null, []),
        pactId: projected.pactId,
        kind: 'missing_from_canonical',
        status: 'open',
        fields: [],
        canonicalLedger: null,
        gap: null,
        backfilledEventCount: 0,
        detectedAt,
      });
    }

    const clean = discrepancies.every((discrepancy) => discrepancy.status === 'backfilled');
    return {
      clean,
      checkedPacts: canonicalPacts.length,
      discrepancies,
      backfilledEvents,
      audit,
    };
  }
}

/**
 * Deterministic in-memory sources for tests and local runs while the
 * PACT-029 provider adapter and archival integration are incomplete.
 * These are fixtures, not production data paths.
 */
export class FixtureCanonicalEscrowSource implements CanonicalEscrowSource {
  constructor(private readonly pacts: CanonicalEscrowRecord[]) {}

  async listPacts(): Promise<CanonicalEscrowRecord[]> {
    return this.pacts.map((pact) => ({ ...pact }));
  }
}

export class FixtureProjectionSource implements ProjectionSource {
  constructor(private readonly pacts: ProjectedEscrowRecord[]) {}

  async listProjected(): Promise<ProjectedEscrowRecord[]> {
    return this.pacts.map((pact) => ({ ...pact }));
  }
}

export class FixtureArchivalEventSource implements ArchivalEventSource {
  /**
   * @param eventsByPact archived events per pact id
   * @param unavailablePacts pact ids whose history is beyond retention
   */
  constructor(
    private readonly eventsByPact: Map<string, ArchivedEscrowEvent[]>,
    private readonly unavailablePacts: Set<string> = new Set(),
  ) {}

  async fetchEvents(
    pactId: string,
    fromLedger: number,
    toLedger: number,
  ): Promise<ArchivedEscrowEvent[] | null> {
    if (this.unavailablePacts.has(pactId)) return null;
    return (this.eventsByPact.get(pactId) ?? []).filter(
      (event) => event.ledgerSequence >= fromLedger && event.ledgerSequence <= toLedger,
    );
  }
}
