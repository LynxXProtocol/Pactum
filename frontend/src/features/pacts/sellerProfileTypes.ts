/**
 * Seller profile / sample-size presentation contract (PACT-123 / issue #455).
 *
 * The presentation is built strictly from the allowlisted public paid-history
 * summary owned by PACT-005 (`pact-005.v1`) and the uncertainty envelope owned by
 * PACT-119 (`pact-119.v1`). It never includes pact IDs, counterparty addresses,
 * amounts, timestamps of individual pacts, evidence references, or quality claims.
 *
 * Legacy/self-attested counters are kept in a separate, explicitly labelled type so
 * they can never be summed into verified paid-history counts.
 */

/** Identifies this frontend presentation contract. */
export const SELLER_PROFILE_CONTRACT_VERSION = 'pact-123.v1' as const;

/** Policy version returned by the paid-history summary. */
export const SELLER_PROFILE_POLICY_VERSION = 'pact-005.v1' as const;

/** Projection version returned by PACT-119-aware backends. */
export const SELLER_PROFILE_PROJECTION_VERSION = 'pact-119.v1' as const;

/** Default age after which a profile snapshot is labelled stale in the UI. */
export const SELLER_PROFILE_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export type SellerProfileReasonCode =
  'insufficient_qualifying_history' | 'insufficient_distinct_counterparties';

export type SellerProfileRejectionReason =
  | 'invalid_record'
  | 'subject_mismatch'
  | 'unverified_evidence'
  | 'evidence_kind_mismatch'
  | 'self_dealing'
  | 'category_terms_mismatch'
  | 'duplicate_conflict';

export interface SellerProfileCategoryCounts {
  paid: number;
  late: number;
  splitResolved: number;
  refunded: number;
  disputed: number;
  cancelled: number;
  legacy: number;
}

export interface SellerProfileQualifyingCounts {
  /** Qualifying completions counted after the repeated-client cap. */
  total: number;
  paidOnTime: number;
  late: number;
  splitResolved: number;
  distinctCounterparties: number;
  repeatedCounterpartyExcluded: number;
}

export interface SellerProfileRequirements {
  minimumQualifyingCompletedPacts: number;
  minimumDistinctCounterparties: number;
  maxCountedPactsPerCounterparty: number;
}

export interface SellerProfileDiagnostics {
  inputRecords: number;
  acceptedRecords: number;
  rejectedRecords: number;
  duplicateRecordsIgnored: number;
  rejectionReasons: Partial<Record<SellerProfileRejectionReason, number>>;
}

export type SellerProfileUncertaintyLevel = 'high' | 'moderate' | 'low';

export type SellerProfileUncertaintyFactor =
  | 'no_verified_history'
  | 'ineligible'
  | 'at_completion_threshold'
  | 'at_counterparty_threshold'
  | 'counterparty_cap_applied'
  | 'rejected_records_present'
  | 'duplicate_conflicts_present'
  | 'identity_diversity_unverified';

export interface SellerProfileUncertainty {
  level: SellerProfileUncertaintyLevel;
  factors: SellerProfileUncertaintyFactor[];
  qualifyingCompletionsNeeded: number;
  distinctCounterpartiesNeeded: number;
  countedExcludedByCap: number;
}

export interface SellerProfileSummary {
  policyVersion: typeof SELLER_PROFILE_POLICY_VERSION;
  subject: string;
  eligible: boolean;
  reasonCodes: SellerProfileReasonCode[];
  requirements: SellerProfileRequirements;
  categories: SellerProfileCategoryCounts;
  qualifying: SellerProfileQualifyingCounts;
  diagnostics: SellerProfileDiagnostics;
}

export type SellerProfileFreshnessSource = 'server_projection' | 'paid_history_summary';

export interface SellerProfileFreshness {
  /** Where the timestamp came from. A bare PACT-005 response has no server timestamp. */
  source: SellerProfileFreshnessSource;
  /** ISO timestamp when this browser received the response. */
  fetchedAt: string;
  /** ISO timestamp supplied by PACT-118/PACT-119 projection, when present. */
  projectedAt: string | null;
  /** True when the server explicitly marked this snapshot as behind. */
  serverMarkedStale: boolean;
}

/**
 * Parsed, privacy-safe seller profile snapshot.
 *
 * Extends the public paid-history summary with the uncertainty envelope and
 * freshness metadata. `uncertaintySource` makes it diagnosable whether the backend
 * returned the envelope or this client derived the documented PACT-119 rules from
 * the PACT-005 summary.
 */
export interface SellerProfileSnapshot extends SellerProfileSummary {
  contractVersion: typeof SELLER_PROFILE_CONTRACT_VERSION;
  uncertainty: SellerProfileUncertainty;
  uncertaintySource: 'server' | 'derived';
  freshness: SellerProfileFreshness;
  projectionVersion?: string;
  digest?: string;
}

/**
 * Legacy/self-attested outcome counters from the legacy `GET /reputation/:address`
 * endpoint. They are displayed in a visually distinct section and never added to
 * verified paid-history counts.
 */
export interface LegacyAttestationCounters {
  source: 'legacy_reputation_endpoint';
  address: string;
  fulfilled: number;
  late: number;
  breached: number;
  total: number;
}

export interface SellerProfileLoadResult {
  profile: SellerProfileSnapshot;
  legacy: LegacyAttestationCounters | null;
  legacyError: string | null;
}

export type SellerProfileErrorCode =
  | 'INVALID_ADDRESS'
  | 'NOT_FOUND'
  | 'VALIDATION'
  | 'PRIVACY_VIOLATION'
  | 'SERVER'
  | 'NETWORK'
  | 'ABORTED';

export class SellerProfileError extends Error {
  readonly code: SellerProfileErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: SellerProfileErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'SellerProfileError';
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? (code === 'NETWORK' || code === 'SERVER');
  }
}
