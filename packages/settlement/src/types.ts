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
