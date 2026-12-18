import type { BaseUnits, OnChainId } from '@pactum/domain';
export type { PactPaymentLifecycleV1, PactPaymentState } from '@pactum/domain';

export type { BaseUnits, OnChainId };

/**
 * Mirrors the on-chain CommitmentStatus enum defined in contracts/registry/src/commitments.rs.
 * Numeric values preserve the SDK's public API; transaction bindings encode the corresponding
 * Soroban unit-variant symbols from the contract ABI.
 */
export enum CommitmentStatus {
  Pending = 0,
  Fulfilled = 1,
  Late = 2,
  Breached = 3,
  Disputed = 4,
}

/**
 * Mirrors the on-chain Commitment struct defined in contracts/registry/src/commitments.rs.
 */
export interface Commitment {
  /** Unique identifier for this commitment. */
  id: bigint;
  /** The party making the commitment. */
  issuer: string;
  /** The party the commitment is owed to. */
  counterparty: string;
  /** Hex-encoded 32-byte hash of the off-chain terms. */
  termsHash: string;
  /** Unix timestamp (seconds) when the commitment is due. */
  dueAt: bigint;
  /** Current lifecycle status. */
  status: CommitmentStatus;
  /** Unix timestamp (seconds) when the commitment was created. */
  createdAt: bigint;
  /** Unix timestamp (seconds) when attested, or null if not yet attested. */
  attestedAt: bigint | null;
  /** Designated dispute resolver, when returned by the deployed contract. */
  resolverAddress?: string;
  /** Optional automated attestor/oracle address. */
  oracle?: string | null;
  /** Optional terms-schema identifier. */
  schemaId?: number | null;
  /** Assigned attestors for M-of-N voting (empty for simple commitments). */
  attestors: string[];
  /** Packed milestone counters returned by current Registry contracts. */
  counters?: bigint;
  /** Number of milestones in the commitment, decoded from `counters`. */
  milestoneCount?: number;
  /** Number of milestones attested, decoded from `counters`. */
  milestonesAttested?: number;
  /** Number of milestones attested late, decoded from `counters`. */
  lateMilestones?: number;
  /** Number of attestor votes required to resolve (0 for simple commitments). */
  threshold: number;
}

/**
 * Mirrors the on-chain Reputation struct defined in contracts/registry/src/reputation.rs.
 */
export interface Reputation {
  /** Number of fulfilled commitments. */
  fulfilledCount: number;
  /** Number of late commitments. */
  lateCount: number;
  /** Number of breached commitments. */
  breachedCount: number;
}

/** Network presets supported by the SDK. */
export type Network = 'mainnet' | 'testnet' | 'futurenet' | 'custom';

/** Configuration for PactumClient. */
export interface PactumClientConfig {
  /**
   * Network preset. Use 'custom' together with `rpcUrl` and `networkPassphrase`
   * to target a non-standard horizon.
   */
  network: Network;
  /**
   * Override the Soroban RPC endpoint. Required when `network` is 'custom'.
   * Optional for named presets (overrides the default URL for that network).
   */
  rpcUrl?: string;
  /**
   * Override the network passphrase. Required when `network` is 'custom'.
   * Optional for named presets.
   */
  networkPassphrase?: string;
  /**
   * Deployed contract address.
   * Defaults to the canonical testnet deployment:
   * CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E
   */
  contractId?: string;
}

/** Parameters for createCommitment. */
export interface CreateCommitmentParams {
  /** Address of the issuer (must sign the transaction). */
  issuer: string;
  /** Secret key of the issuer used to sign the transaction. */
  issuerSecret: string;
  /** Address of the counterparty. */
  counterparty: string;
  /** Hex-encoded 32-byte hash of the off-chain terms. */
  termsHash: string;
  /** Unix timestamp (seconds) when the commitment is due. */
  dueAt: bigint;
  /**
   * Address authorized to call `resolve_dispute` for this commitment. Required on-chain, with no
   * safe default: naming `issuer`/`counterparty` here would let a party unilaterally resolve their
   * own dispute (`resolve_dispute`'s only check is `caller == resolverAddress`). Omit this to
   * fall back to the registry's current arbitrator (`getArbitrator()`), which routes disputes
   * through committee majority vote instead of single-delegate resolution -- the standard,
   * no-custom-resolver behavior.
   */
  resolverAddress?: string;
  /**
   * Address additionally authorized to call `attest` for this commitment (alongside issuer and
   * counterparty), for automated/oracle-driven attestation. Omit for the default two-party flow.
   */
  oracle?: string;
  /**
   * Off-chain terms-template identifier echoed in the `commitment_created` event; purely
   * descriptive metadata, never read by the contract. Omit for freeform/untemplated terms.
   */
  schemaId?: number;
  /**
   * Assigned attestors for M-of-N voting. Omit or pass an empty array for
   * simple (single-party) commitments.
   */
  attestors?: string[];
  /**
   * Vote threshold for M-of-N (0 for simple commitments, 1-N for M-of-N).
   * Must be 0 when attestors is empty; between 1 and attestors.length otherwise.
   */
  threshold?: number;
}

/** Parameters for attest. */
export interface AttestParams {
  /** Address of the attesting party (issuer or counterparty). */
  caller: string;
  /** Secret key of the caller used to sign the transaction. */
  callerSecret: string;
  /** ID of the commitment to attest. */
  id: bigint;
  /** Outcome to attest (Fulfilled, Late, or Breached). */
  outcome: CommitmentStatus;
}

/** Parameters for dispute. */
export interface DisputeParams {
  /** Address of the disputing party (issuer or counterparty). */
  caller: string;
  /** Secret key of the caller used to sign the transaction. */
  callerSecret: string;
  /** ID of the commitment to dispute. */
  id: bigint;
}

/** Parameters for resolveDispute. */
export interface ResolveDisputeParams {
  /** Address of the designated arbitrator. */
  arbitrator: string;
  /** Secret key of the arbitrator used to sign the transaction. */
  arbitratorSecret: string;
  /** ID of the disputed commitment. */
  id: bigint;
  /** Final outcome (Fulfilled, Late, or Breached). */
  finalOutcome: CommitmentStatus;
}

/**
 * Resolution action agreed for a commitment whose review window has expired without a
 * buyer response. Silence is never treated as proof of successful delivery: the action
 * must be one of the explicitly agreed non-fulfilment resolutions.
 */
export type EscalationResolutionAction = 'refund' | 'dispute' | 'extend' | 'cancel';

/**
 * Review-expiry state for a commitment awaiting buyer review.
 * `expired` is true once `now >= reviewExpiresAt`; callers must not infer delivery
 * success from an expired review window.
 */
export interface ReviewExpiry {
  /** Unix timestamp (seconds) when the buyer review window closes. */
  reviewExpiresAt: bigint;
  /** Whether the review window has already elapsed at evaluation time. */
  expired: boolean;
  /** Seconds remaining until expiry (0 when expired). */
  remainingSeconds: bigint;
  /** Agreed resolution action to apply if the buyer stays silent. */
  resolutionAction: EscalationResolutionAction;
}

/** Parameters for getReviewExpiry. */
export interface ReviewExpiryParams {
  /** ID of the commitment to inspect. */
  id: bigint;
  /** Optional evaluation timestamp (seconds); defaults to current time. */
  now?: bigint;
}

/** Result of escalating a commitment after buyer silence. */
export interface EscalationResult {
  /** Commitment the escalation applies to. */
  id: bigint;
  /** Resolution action that was applied. */
  action: EscalationResolutionAction;
  /** Whether the escalation was applied (false when not yet expired or already resolved). */
  applied: boolean;
  /** Transaction hash when an on-chain escalation was submitted, otherwise null. */
  txHash: string | null;
  /** Human-readable diagnostic when `applied` is false. */
  reason?: string;
}

/** Parameters for escalateBuyerSilence. */
export interface EscalateBuyerSilenceParams {
  /** Address of the party triggering the escalation. */
  caller: string;
  /** Secret key of the caller used to sign the transaction. */
  callerSecret: string;
  /** ID of the commitment whose review window has expired. */
  id: bigint;
  /** Optional evaluation timestamp (seconds); defaults to current time. */
  now?: bigint;
}

/**
 * Categories of token restriction / recipient failure surfaced from simulation or
 * settlement. These are diagnostic only and never authorize a retry on their own.
 */
export type TokenRestrictionCode =
  | 'trustline_missing'
  | 'issuer_unauthorized'
  | 'asset_not_authorized'
  | 'recipient_rejected'
  | 'recipient_frozen'
  | 'transfer_failed'
  | 'unsupported_asset'
  | 'unsupported_network'
  | 'unknown';

/** Structured diagnostic for a token restriction or failed recipient. */
export interface TokenRestrictionDiagnostic {
  /** Machine-readable failure category. */
  code: TokenRestrictionCode;
  /** Whether funds were preserved (no value left the payer). */
  fundsPreserved: boolean;
  /** Whether a revalidation is required before any retry is attempted. */
  revalidationRequired: boolean;
  /** Optional asset identifier (code:issuer) involved in the failure. */
  asset?: string;
  /** Optional recipient address involved in the failure. */
  recipient?: string;
  /** Optional transaction hash of the failed submission, if one was submitted. */
  txHash?: string;
  /** Safe, non-sensitive human-readable message. */
  message: string;
}

/** Parameters for diagnoseTokenRestriction. */
export interface TokenRestrictionParams {
  /** ID of the commitment to diagnose. */
  id: bigint;
  /** Optional asset identifier to check (code:issuer). */
  asset?: string;
  /** Optional recipient address to check. */
  recipient?: string;
}

/** Parameters for revalidateSettlement. */
export interface RevalidationParams {
  /** ID of the commitment to revalidate. */
  id: bigint;
  /** Optional asset identifier to revalidate (code:issuer). */
  asset?: string;
  /** Optional recipient address to revalidate. */
  recipient?: string;
}

/** Result of revalidating a previously failed settlement before retry. */
export interface RevalidationResult {
  /** Commitment that was revalidated. */
  id: bigint;
  /** Whether the settlement is now safe to retry. */
  valid: boolean;
  /** Diagnostic describing the current restriction state, if any. */
  diagnostic: TokenRestrictionDiagnostic | null;
  /** Whether funds remain preserved (no value moved). */
  fundsPreserved: boolean;
  /** Unix timestamp (seconds) when revalidation was performed. */
  checkedAt: bigint;
}

/** Parameters for mutual cancellation and full-refund validation (#485). */
export interface MutualCancelConsentParams {
  /** Commitment / pact ID. */
  id: bigint;
  /** Expected buyer address (must match refundDestination). */
  buyer: string;
  /** Expected seller address. */
  seller: string;
  /** Explicit refund destination (must match buyer). */
  refundDestination: string;
  /** Canonical state digest both parties consented to. */
  expectedStateDigest: string;
  /** Buyer's consented state digest. */
  buyerStateDigest: string;
  /** Seller's consented state digest. */
  sellerStateDigest: string;
  /** Whether the buyer has consented. */
  buyerApproved: boolean;
  /** Whether the seller has consented. */
  sellerApproved: boolean;
  /** Total escrowed amount to refund in full. */
  totalEscrowAmount: bigint;
  /** Whether a settlement release is already approved or in flight. */
  settlementApprovedOrInFlight?: boolean;
}

/** Validated mutual cancellation full-refund allocation (#485). */
export interface ValidatedMutualCancellation {
  id: bigint;
  buyer: string;
  seller: string;
  refundDestination: string;
  refundAmount: bigint;
  sellerAmount: bigint;
  fixedFee: bigint;
  stateDigest: string;
}
