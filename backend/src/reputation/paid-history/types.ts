/**
 * Versioned types for the PACT-005 paid-history reputation policy.
 *
 * These types describe objective settlement evidence for Payment Pacts. They are
 * deliberately separate from the legacy issuer outcome counters in
 * `contracts/registry/src/reputation.rs` and from the legacy 0..1000 ZK score in
 * `zk/src/score.ts`. A paid receipt is not a quality rating.
 */

/** Identifies the policy rules and public summary shape. Bump on any semantic change. */
export const PAID_HISTORY_POLICY_VERSION = 'pact-005.v1' as const;

/** Minimum qualifying completed pacts before a subject can be eligible. */
export const MIN_QUALIFYING_COMPLETED_PACTS = 3;

/** Minimum distinct counterparties behind the qualifying completed pacts. */
export const MIN_DISTINCT_COUNTERPARTIES = 2;

/** Maximum qualifying pacts one counterparty can contribute to the eligible totals. */
export const MAX_COUNTED_PACTS_PER_COUNTERPARTY = 2;

/**
 * Final paid-history categories.
 *
 * - `paid`: full payment finalized on or before the due date.
 * - `late`: full payment finalized after the due date.
 * - `split_resolved`: dispute resolved with both a payment and a refund.
 * - `refunded`: full refund of the paid amount; never a completion.
 * - `disputed`: unresolved dispute; never a completion.
 * - `cancelled`: cancelled with no money movements; never a completion and not a breach.
 * - `legacy`: legacy contract attestation, kept separate and never a paid receipt.
 */
export type PaidPactCategory =
  | 'paid'
  | 'late'
  | 'split_resolved'
  | 'refunded'
  | 'disputed'
  | 'cancelled'
  | 'legacy';

/** Evidence kinds accepted for each category. */
export type PaidPactEvidenceKind =
  | 'settlement_receipt'
  | 'refund_receipt'
  | 'split_resolution'
  | 'dispute_record'
  | 'cancellation_record'
  | 'legacy_attestation';

export type LegacyOutcome = 'fulfilled' | 'late' | 'breached';

/**
 * Evidence attached to a final paid-pact record.
 *
 * `reference` is private correlation data (for example a settlement or dispute
 * transaction reference). It is used for duplicate checks but is never included in the
 * public summary returned by `evaluatePaidHistory`.
 */
export interface PaidPactEvidence {
  kind: PaidPactEvidenceKind;
  verified: boolean;
  reference?: string;
}

/**
 * A final, already-projected Payment Pact outcome supplied by the settlement projector.
 *
 * `subject` is the party whose completion history is evaluated. `counterparty` is the
 * other party. Amounts are integer minor units so no floating point is involved.
 *
 * The input contract is a documented fixture boundary while PACT-002 is incomplete:
 * the upstream projector must supply one final record per pact. Subjective fields such
 * as ratings, reviews, or quality claims are not part of this type and are ignored.
 */
export interface PaidPactRecord {
  pactId: string;
  subject: string;
  counterparty: string;
  category: PaidPactCategory;
  dueAt: string;
  finalizedAt: string;
  paidAmountMinor: number;
  refundAmountMinor: number;
  evidence: PaidPactEvidence;
  legacyOutcome?: LegacyOutcome;
}

export type PaidHistoryRejectionReason =
  | 'invalid_record'
  | 'subject_mismatch'
  | 'unverified_evidence'
  | 'evidence_kind_mismatch'
  | 'self_dealing'
  | 'category_terms_mismatch'
  | 'duplicate_conflict';

export type PaidHistoryEligibilityReason =
  | 'insufficient_qualifying_history'
  | 'insufficient_distinct_counterparties';

export type PaidHistoryReasonCode =
  | PaidHistoryRejectionReason
  | PaidHistoryEligibilityReason;

export interface PaidHistoryCategoryCounts {
  paid: number;
  late: number;
  splitResolved: number;
  refunded: number;
  disputed: number;
  cancelled: number;
  legacy: number;
}

export interface PaidHistoryQualifyingCounts {
  /** Qualifying completions counted after the repeated-counterparty cap. */
  total: number;
  paidOnTime: number;
  late: number;
  splitResolved: number;
  distinctCounterparties: number;
  repeatedCounterpartyExcluded: number;
}

export interface PaidHistoryRequirements {
  minimumQualifyingCompletedPacts: number;
  minimumDistinctCounterparties: number;
  maxCountedPactsPerCounterparty: number;
}

export interface PaidHistoryDiagnostics {
  inputRecords: number;
  acceptedRecords: number;
  rejectedRecords: number;
  duplicateRecordsIgnored: number;
  rejectionReasons: Partial<Record<PaidHistoryRejectionReason, number>>;
}

/**
 * How confident the eligibility projection is. This is deliberately coarse and is
 * never a "certain" value: `low` is the best achievable because the policy cannot
 * prove that distinct counterparties are not one controlling entity.
 */
export type PaidHistoryUncertaintyLevel = 'high' | 'moderate' | 'low';

/**
 * Machine-readable reasons the projection is uncertain. Ordered deterministically by
 * {@link PAID_HISTORY_UNCERTAINTY_FACTOR_ORDER}; callers must not depend on insertion.
 */
export type PaidHistoryUncertaintyFactor =
  | 'no_verified_history'
  | 'ineligible'
  | 'at_completion_threshold'
  | 'at_counterparty_threshold'
  | 'counterparty_cap_applied'
  | 'rejected_records_present'
  | 'duplicate_conflicts_present'
  | 'identity_diversity_unverified';

/**
 * Uncertainty envelope for an eligibility projection.
 *
 * It exposes how far the subject is from each threshold and which eligibility-shaping
 * factors are in play, so a consumer reports "eligible, with these reasons and this
 * uncertainty" instead of a single universal trust rating. It contains counts and
 * reason codes only — never names, addresses, amounts, or timestamps.
 */
export interface PaidHistoryUncertainty {
  level: PaidHistoryUncertaintyLevel;
  factors: PaidHistoryUncertaintyFactor[];
  /** Counted completions still needed to reach the completion threshold (0 when met). */
  qualifyingCompletionsNeeded: number;
  /** Distinct counted counterparties still needed to reach the counterparty threshold. */
  distinctCounterpartiesNeeded: number;
  /** Qualifying pacts left out of the counted totals by the per-counterparty cap. */
  countedExcludedByCap: number;
}

/**
 * Public, address-scoped summary. It contains counts, policy version, eligibility,
 * reason codes, and rejection counts only. It never contains pact IDs, counterparty
 * addresses, amounts, timestamps, evidence references, or quality claims.
 */
export interface PaidHistorySummary {
  policyVersion: typeof PAID_HISTORY_POLICY_VERSION;
  subject: string;
  eligible: boolean;
  reasonCodes: PaidHistoryEligibilityReason[];
  requirements: PaidHistoryRequirements;
  categories: PaidHistoryCategoryCounts;
  qualifying: PaidHistoryQualifyingCounts;
  diagnostics: PaidHistoryDiagnostics;
}
