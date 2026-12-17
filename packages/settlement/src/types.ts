/**
 * Domain types for the Pactum settlement package.
 *
 * These types deliberately mirror the fields that are already canonical
 * elsewhere in the protocol:
 *
 * - `FundingState` follows the escrow binding lifecycle owned by PACT-031
 *   ("Bind accepted terms to a unique escrow", issue #481). This package never
 *   *decides* that a pact is funded; it consumes the binding state produced by
 *   that boundary, so an unrelated escrow can never be presented as a funded
 *   pact here.
 * - `SettlementPolicy` is the accepted-policy snapshot owned by PACT-008
 *   ("Define operational dispute policy and launch jurisdiction", issue #405).
 *   Grace windows, revision limits and supported remedies are read from the
 *   policy the parties accepted, never from ambient configuration.
 * - `PactSnapshot.dueAt` is the canonical due time (registry `due_at`). All
 *   deadline arithmetic in this package runs on that value and never on a
 *   client-supplied timestamp.
 */

/** Networks the settlement layer can reason about. */
export type Network = 'testnet' | 'futurenet' | 'mainnet' | 'custom';

/**
 * Funding lifecycle of the escrow bound to a pact (PACT-031).
 *
 * Only `funded` permits delivery submission. Everything before it is a
 * rejection (nothing has been paid for yet) and everything after it is a
 * rejection too (the pact is already settled).
 */
export type FundingState =
  | 'draft'
  | 'awaiting_funding'
  | 'funding_pending'
  | 'funded'
  | 'released'
  | 'refunded'
  | 'cancelled';

/** Lifecycle flag that is independent of funding. */
export type PactLifecycle =
  /** Normal operation. */
  | 'active'
  /** Frozen while a dispute is open (PACT-038 / issue #486). */
  | 'frozen'
  /** Terminally closed. */
  | 'closed';

/** A Stellar asset, or the native lumen when `issuer` is null. */
export interface AssetRef {
  readonly code: string;
  readonly issuer: string | null;
}

/**
 * Canonical asset identifier used by policy allow-lists and audit output:
 * `native` for XLM, otherwise `<CODE>:<ISSUER>`.
 */
export function assetKey(asset: AssetRef): string {
  if (asset.issuer === null || asset.issuer === '') {
    if (asset.code !== 'XLM') {
      throw new Error(`Invalid asset: ${asset.code} without an issuer is only valid for XLM.`);
    }
    return 'native';
  }
  return `${asset.code}:${asset.issuer}`;
}

/**
 * Immutable view of a pact as the settlement layer sees it.
 *
 * The snapshot is supplied by the caller (backend store, test double, or a
 * fixture). Nothing in this package mutates it.
 */
export interface PactSnapshot {
  readonly pactId: string;
  readonly network: Network;
  readonly asset: AssetRef;
  /** Amount in the asset's smallest unit (stroops for XLM). */
  readonly amount: bigint;
  /** Address of the bound escrow contract (PACT-031). Empty while unbound. */
  readonly escrowAddress: string;
  readonly buyer: string;
  readonly seller: string;
  /** Hex-encoded 32-byte digest of the accepted terms (PACT-029). */
  readonly termsDigest: string;
  /** Canonical due time as unix seconds, sourced from the registry commitment. */
  readonly dueAt: number;
  readonly reviewWindowSeconds?: number;
  readonly reviewExpiresAt?: number;
  readonly reviewStartedAt?: number;
  /** Funding state produced by the escrow binding boundary. */
  readonly fundingState: FundingState;
  readonly lifecycle: PactLifecycle;
  /** Id of the policy snapshot the parties accepted. */
  readonly acceptedPolicyId: string;
  /** Version of that policy snapshot, checked against the policy store. */
  readonly acceptedPolicyVersion: number;
}

/** Remedies a policy can offer when a seller misses the delivery deadline. */
export type Remedy = 'refund' | 'dispute';

/**
 * Resolution action agreed for a pact whose buyer never reviews a delivered
 * revision before the review window closes (PACT-041 / issue #411).
 *
 * Silence is never treated as acceptance: the action is always an explicit
 * remedy the parties accepted, never a release of funds.
 */
export type EscalationResolutionAction = 'refund' | 'cancel' | 'dispute';

/**
 * Accepted settlement policy (PACT-008). Resolved by id *and* version: a pact
 * pinned to version 3 must not silently run under version 4's grace window.
 */
export interface SettlementPolicy {
  readonly policyId: string;
  readonly version: number;
  /** Maximum number of delivery revisions allowed for one pact. */
  readonly revisionLimit: number;
  /** Seconds after the canonical due time before escalation becomes eligible. */
  readonly deadlineGraceSeconds: number;
  readonly supportedNetworks: readonly Network[];
  /** Values produced by {@link assetKey}. */
  readonly supportedAssets: readonly string[];
  /** Ordered list of remedies the parties accepted. */
  readonly remedies: readonly Remedy[];
  /**
   * Optional buyer review window in seconds (PACT-041). When omitted, the
   * existing grace semantics apply: the review window equals
   * `deadlineGraceSeconds`, so policies written before PACT-041 keep their
   * behaviour unchanged.
   */
  readonly reviewWindowSeconds?: number;
  /**
   * Optional action agreed for buyer silence (PACT-041). When omitted, the
   * first supported remedy in `remedies` is used, falling back to `'dispute'`.
   */
  readonly silenceResolutionAction?: EscalationResolutionAction;
}

/**
 * Review window derived from canonical pact data (PACT-041).
 *
 * `reviewExpiresAt` is always computed from `PactSnapshot.dueAt` plus the
 * accepted policy's review window; a client-supplied timestamp is never used.
 */
export interface ReviewWindow {
  readonly pactId: string;
  /** Canonical due time (unix seconds) the window is anchored to. */
  readonly dueAt: number;
  /** Effective review window length in seconds. */
  readonly reviewWindowSeconds: number;
  /** Unix seconds at which buyer silence becomes escalatable. */
  readonly reviewExpiresAt: number;
}

/**
 * Result of evaluating buyer silence for a pact (PACT-041).
 *
 * `deliveryProven` is always `false`: silence is never proof of successful
 * delivery, and no consumer may read this assessment as an approval.
 */
export interface BuyerSilenceAssessment {
  readonly pactId: string;
  readonly reviewWindow: ReviewWindow;
  /** Seconds past `reviewExpiresAt`; `0` while the window is still open. */
  readonly overdueSeconds: number;
  /** True once the review window has closed without buyer action. */
  readonly expired: boolean;
  /** Agreed resolution action for the silence. */
  readonly resolutionAction: EscalationResolutionAction;
  /** Explicit marker: silence never proves delivery. */
  readonly deliveryProven: false;
}

/** Alias kept for callers that refer to the expiry itself. */
export type ReviewExpiry = ReviewWindow;

/**
 * Failure kinds surfaced when an issuer or destination rejects a transfer
 * (PACT-042 / issue #412).
 */
export type TokenFailureKind =
  | 'trustline_missing'
  | 'not_authorized'
  | 'transfer_failed'
  | 'issuer_rejected'
  | 'destination_invalid';

/** Alias used by the token-restriction guard for the failure classification. */
export type TokenFailureClass = TokenFailureKind;

/**
 * Report of a token restriction or failed recipient (PACT-042).
 *
 * `fundsPreserved` and `revalidationRequired` are always `true`: a failed
 * transfer must never move funds, and a retry must revalidate the destination
 * and authorization state before submitting again.
 */
export interface TokenRestrictionReport {
  readonly kind: TokenFailureKind;
  /** Canonical asset key produced by {@link assetKey}. */
  readonly assetKey: string;
  /** Destination address that failed, or `null` when unknown. */
  readonly destination: string | null;
  /** Human-readable, non-sensitive diagnostic. */
  readonly detail: string;
  /** Funds were not moved by the failed attempt. */
  readonly fundsPreserved: true;
  /** A retry must revalidate before resubmission. */
  readonly revalidationRequired: true;
}

/** Outcome of revalidating a destination before retrying a failed transfer. */
export interface RevalidationResult {
  readonly ok: boolean;
  /** Present when `ok` is false. */
  readonly failure?: TokenRestrictionReport;
  /** Unix seconds at which revalidation was performed. */
  readonly checkedAt: number;
}

/** One immutable delivery revision recorded under seller authorization. */
export interface DeliveryRevision {
  readonly pactId: string;
  /** 1-based, strictly increasing, never reused. */
  readonly revision: number;
  readonly seller: string;
  /** sha256 of the submitted work artifact, hex encoded. */
  readonly contentDigest: string;
  /** sha256 of the evidence bundle submitted with that revision, hex encoded. */
  readonly evidenceDigest: string;
  readonly submittedAt: number;
  /** `null` for the first revision. */
  readonly previousRevision: number | null;
  readonly previousContentDigest: string | null;
  readonly idempotencyKey: string;
}

/** Buyer approval bound to one exact revision and digest. */
export interface DeliveryApproval {
  readonly pactId: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly buyer: string;
  readonly approvedAt: number;
}

/** Result of a delivery submission. `duplicate` is true on an idempotent replay. */
export interface DeliverySubmission {
  readonly revision: DeliveryRevision;
  readonly duplicate: boolean;
}

/**
 * Diagnostic state of the buyer approval gate for a pact's latest revision.
 *
 * Settlement may only read `approved`. `approval_stale` is what protects the
 * buyer from a seller swapping the artifact after approval: the approval is
 * still recorded (it is immutable history) but it no longer covers the latest
 * revision.
 */
export type SettlementApprovalState =
  | { readonly status: 'no_delivery' }
  | { readonly status: 'awaiting_approval'; readonly revision: DeliveryRevision }
  | {
      readonly status: 'approved';
      readonly revision: DeliveryRevision;
      readonly approval: DeliveryApproval;
    }
  | {
      readonly status: 'approval_stale';
      readonly revision: DeliveryRevision;
      readonly approval: DeliveryApproval;
    };

/** Minimal read boundary for pacts. Backed by the pact repository in production. */
export interface PactReader {
  get(pactId: string): PactSnapshot | undefined;
}

/** Minimal read boundary for accepted policies. */
export interface PolicyReader {
  get(policyId: string, version: number): SettlementPolicy | undefined;
}

/** Injected time source so deadline and ordering behaviour stay deterministic. */
export interface Clock {
  /** Current unix time in seconds. Must be integral. */
  nowSeconds(): number;
}

/** Fixed clock used by tests and deterministic fixtures. */
export class FixedClock implements Clock {
  private seconds: number;

  constructor(seconds: number) {
    if (!Number.isInteger(seconds) || seconds < 0) {
      throw new Error(`FixedClock requires a non-negative integer second, received ${seconds}.`);
    }
    this.seconds = seconds;
  }

  nowSeconds(): number {
    return this.seconds;
  }

  /** Moves the clock forward (or backward, for stale-clock tests). */
  set(seconds: number): void {
    if (!Number.isInteger(seconds) || seconds < 0) {
      throw new Error(`FixedClock requires a non-negative integer second, received ${seconds}.`);
    }
    this.seconds = seconds;
  }

  advance(seconds: number): void {
    this.set(this.seconds + seconds);
  }
}
