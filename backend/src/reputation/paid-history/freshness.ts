/**
 * Freshness resolution for public paid-history claims (PACT-126 / issue #458).
 *
 * A rebuilt summary is only a claim about the settlement facts the indexer has
 * projected so far. This module compares that claim's ledger evidence against the
 * deterministic indexer's watermark and reports an explicit freshness envelope
 * instead of implying completeness.
 *
 * Dependency boundaries (both still open, so reads stop at their agreed interfaces):
 * - The watermark is the deterministic indexer checkpoint (`indexer_checkpoint`),
 *   the same store PACT-074 reconciliation reconciles against. When it cannot be
 *   read, freshness is `stale`, never guessed.
 * - Final settlement facts arrive through the PACT-117 projector boundary; a fact
 *   that carries no ledger attribution cannot be proven covered by the watermark
 *   and therefore makes the claim stale.
 *
 * The envelope contains status, reason codes, and ledger numbers only — never
 * addresses, amounts, or evidence references.
 */

import { Pool } from 'pg';
import type { RebuiltPaidHistoryFact } from './corrections';

export type PaidHistoryFreshnessStatus = 'fresh' | 'stale';

export type PaidHistoryFreshnessReason =
  | 'indexer_watermark_read_failed'
  | 'indexer_watermark_unavailable'
  | 'fact_ledger_unknown'
  | 'settlement_projection_behind';

export const PAID_HISTORY_FRESHNESS_REASON_ORDER: readonly PaidHistoryFreshnessReason[] = [
  'indexer_watermark_read_failed',
  'indexer_watermark_unavailable',
  'fact_ledger_unknown',
  'settlement_projection_behind',
];

/** Public freshness envelope attached to a paid-history read. */
export interface PaidHistoryFreshness {
  status: PaidHistoryFreshnessStatus;
  reasons: PaidHistoryFreshnessReason[];
  /** Latest ledger the indexer has committed, when it could be established. */
  indexedLedgerSequence: number | null;
}

/**
 * Ledger evidence backing one rebuilt summary. Derived from the active (not
 * correction-excluded) facts, so a cached summary can be re-checked against the
 * live watermark without re-reading private settlement rows.
 */
export interface PaidHistoryFreshnessEvidence {
  activeFacts: number;
  /** Active facts whose settlement reference carries no ledger sequence. */
  unattributedFacts: number;
  /** Highest ledger sequence attributed to any active fact, when known. */
  maxFactLedgerSequence: number | null;
}

/** Boundary the freshness resolver reads the indexer watermark through. */
export interface PaidHistoryWatermarkSource {
  getLatestIndexedLedger(): Promise<number | null>;
}

export function paidHistoryFreshnessEvidence(
  facts: readonly RebuiltPaidHistoryFact[],
): PaidHistoryFreshnessEvidence {
  let activeFacts = 0;
  let unattributedFacts = 0;
  let maxFactLedgerSequence: number | null = null;

  for (const fact of facts) {
    if (fact.excluded) continue;
    activeFacts += 1;
    const sequence = fact.originalSettlementRef.ledgerSequence;
    if (sequence === undefined) {
      unattributedFacts += 1;
      continue;
    }
    maxFactLedgerSequence =
      maxFactLedgerSequence === null || sequence > maxFactLedgerSequence
        ? sequence
        : maxFactLedgerSequence;
  }

  return { activeFacts, unattributedFacts, maxFactLedgerSequence };
}

/** Coerces an untrusted cached evidence object into a safe one. */
export function coercePaidHistoryFreshnessEvidence(
  value: unknown,
): PaidHistoryFreshnessEvidence {
  const raw = (value ?? {}) as Record<string, unknown>;
  const activeFacts = Number(raw.activeFacts);
  const unattributedFacts = Number(raw.unattributedFacts);
  const maxRaw = Number(raw.maxFactLedgerSequence);
  return {
    activeFacts: Number.isSafeInteger(activeFacts) && activeFacts >= 0 ? activeFacts : 0,
    unattributedFacts:
      Number.isSafeInteger(unattributedFacts) && unattributedFacts >= 0 ? unattributedFacts : 0,
    maxFactLedgerSequence: Number.isSafeInteger(maxRaw) && maxRaw > 0 ? maxRaw : null,
  };
}

export class PaidHistoryFreshnessResolver {
  constructor(private readonly watermark: PaidHistoryWatermarkSource) {}

  async resolve(
    evidence: PaidHistoryFreshnessEvidence,
  ): Promise<PaidHistoryFreshness> {
    let indexedLedgerSequence: number | null = null;
    let readFailed = false;
    try {
      indexedLedgerSequence = await this.watermark.getLatestIndexedLedger();
    } catch (error) {
      readFailed = true;
      console.error('[paid-history] Failed to read the indexer watermark', error);
    }

    const reasons = new Set<PaidHistoryFreshnessReason>();
    if (readFailed) {
      reasons.add('indexer_watermark_read_failed');
    } else if (indexedLedgerSequence === null) {
      reasons.add('indexer_watermark_unavailable');
    }
    if (evidence.unattributedFacts > 0) {
      reasons.add('fact_ledger_unknown');
    }
    if (
      indexedLedgerSequence !== null &&
      evidence.maxFactLedgerSequence !== null &&
      evidence.maxFactLedgerSequence > indexedLedgerSequence
    ) {
      reasons.add('settlement_projection_behind');
    }

    const ordered = PAID_HISTORY_FRESHNESS_REASON_ORDER.filter((reason) =>
      reasons.has(reason),
    );
    return {
      status: ordered.length === 0 ? 'fresh' : 'stale',
      reasons: ordered,
      indexedLedgerSequence: readFailed ? null : indexedLedgerSequence,
    };
  }
}

/** Reads the watermark from the deterministic indexer checkpoint table. */
export class PostgresIndexerWatermark implements PaidHistoryWatermarkSource {
  constructor(private readonly pool: Pool) {}

  async getLatestIndexedLedger(): Promise<number | null> {
    const result = await this.pool.query<{ sequence: string | number }>(
      `SELECT sequence FROM indexer_checkpoint WHERE singleton = TRUE`,
    );
    const row = result.rows[0];
    return row ? Number(row.sequence) : null;
  }
}
