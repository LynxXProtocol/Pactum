/**
 * Buyer acceptance & funding journey (PACT-093 / issue #501) — contract types.
 *
 * The buyer opens a shared link, reads the immutable offer, accepts the terms and
 * funds the escrow. Everything money-related is `bigint` base units; wire payloads
 * carry decimal strings and are converted by `parseSharedOffer`.
 *
 * Interfaces this module consumes rather than owns:
 *  - authorization matrix: `evaluatePactAction` in `@pactum/domain` (PACT-002);
 *  - funding semantics: `ExactAmountFunding` in `@pactum/settlement` (exact amount,
 *    buyer-only, both parties accepted, idempotency reservation, ambiguous failures
 *    keep the reservation);
 *  - accepted policy: `SettlementPolicy` in `@pactum/settlement` (PACT-008).
 */

export const OFFER_SCHEMA_VERSION = 'pact-093.offer.v1' as const;
export const BUYER_INTENT_VERSION = 'pact-093.intent.v1' as const;

export type FundingNetwork = 'testnet' | 'futurenet' | 'mainnet' | 'custom';

/** Mirrors `PactFundingState` in `@pactum/domain`. */
export type OfferFundingState =
  | 'draft'
  | 'awaiting_funding'
  | 'funding_pending'
  | 'funded'
  | 'released'
  | 'refunded'
  | 'cancelled';

export type OfferAgreementState = 'draft' | 'accepted' | 'cancelled';
export type OfferLifecycle = 'active' | 'frozen' | 'closed';
export type OfferRemedy = 'refund' | 'dispute';
export type SilenceAction = 'refund' | 'cancel' | 'dispute';

export interface OfferAsset {
  readonly code: string;
  /** `null` for native XLM. */
  readonly issuer: string | null;
  readonly decimals: number;
}

export interface OfferFees {
  /** Protocol fee in the pact asset's base units. */
  readonly protocolFeeMinor: bigint;
  /** Who bears the protocol fee. The escrow always receives exactly `amountMinor`. */
  readonly protocolFeePayer: 'buyer' | 'seller';
  /** Upper bound on the Stellar network fee, in stroops of XLM. */
  readonly networkFeeMaxStroops: bigint;
}

/** Accepted settlement policy snapshot (subset of `SettlementPolicy`, PACT-008). */
export interface OfferPolicy {
  readonly policyId: string;
  readonly version: number;
  readonly revisionLimit: number;
  readonly deadlineGraceSeconds: number;
  readonly reviewWindowSeconds: number;
  readonly remedies: readonly OfferRemedy[];
  readonly silenceResolutionAction: SilenceAction;
}

export interface FundingReceipt {
  readonly pactId: string;
  readonly idempotencyKey: string;
  readonly amountMinor: bigint;
  readonly transactionHash: string;
}

/**
 * What a shared link resolves to. Private agreement terms are never part of it:
 * only their digest (`termsDigest`) and a public summary.
 */
export interface SharedPactOffer {
  readonly schemaVersion: typeof OFFER_SCHEMA_VERSION;
  readonly pactId: string;
  /** Monotonic; bumps whenever any accepted field changes. */
  readonly offerRevision: number;
  readonly network: FundingNetwork;
  readonly asset: OfferAsset;
  /** Exact escrow deposit, in base units. */
  readonly amountMinor: bigint;
  readonly fees: OfferFees;
  readonly buyer: string;
  readonly seller: string;
  /** `null` when no resolver is configured (disputes then unavailable). */
  readonly resolver: string | null;
  /** Bound escrow contract; empty while unbound. */
  readonly escrowAddress: string;
  /** Lowercase hex SHA-256 of the private terms (PACT-029). */
  readonly termsDigest: string;
  readonly title: string;
  readonly publicSummary: string;
  readonly policy: OfferPolicy;
  /** Unix seconds. */
  readonly acceptBy: number;
  readonly fundBy: number;
  readonly dueAt: number;
  readonly agreementState: OfferAgreementState;
  readonly buyerAccepted: boolean;
  readonly sellerAccepted: boolean;
  readonly fundingState: OfferFundingState;
  readonly lifecycle: OfferLifecycle;
  /** Present once the indexer has observed the credited deposit. */
  readonly fundingReceipt: FundingReceipt | null;
  /** Client clock when this snapshot was received. Not part of the wire format. */
  readonly fetchedAtMs: number;
}

export interface ShareLink {
  readonly pactId: string;
  /** Terms digest pinned in the URL fragment by the sender. */
  readonly pinnedTermsDigest: string;
}

export type BuyerIntentAction = 'ACCEPT_TERMS' | 'FUND_ESCROW';

/** Canonical, tamper-evident description of exactly what the buyer signs. */
export interface BuyerIntent {
  readonly version: typeof BUYER_INTENT_VERSION;
  readonly action: BuyerIntentAction;
  readonly pactId: string;
  readonly network: FundingNetwork;
  readonly offerRevision: number;
  readonly termsDigest: string;
  readonly buyer: string;
  readonly seller: string;
  readonly resolver: string | null;
  readonly escrowAddress: string;
  readonly assetKey: string;
  readonly decimals: number;
  readonly amountMinor: string;
  readonly protocolFeeMinor: string;
  readonly protocolFeePayer: 'buyer' | 'seller';
  readonly buyerDebitMinor: string;
  readonly networkFeeMaxStroops: string;
  readonly policyId: string;
  readonly policyVersion: number;
  readonly acceptBy: number;
  readonly fundBy: number;
  readonly dueAt: number;
  readonly idempotencyKey: string;
  readonly intentDigest: string;
}

/**
 * Stable failure codes. Server-side codes match `SettlementError` codes from
 * `@pactum/settlement` (see docs/payment-pacts/status-mapping.md).
 */
export type BuyerErrorCode =
  | 'PACT_NOT_FOUND'
  | 'INVALID_OFFER'
  | 'PRIVATE_DATA_REJECTED'
  | 'LINK_INVALID'
  | 'TERMS_CHANGED'
  | 'STALE_OFFER'
  | 'SERVICE_UNAVAILABLE'
  | 'WALLET_REQUIRED'
  | 'WALLET_REJECTED'
  | 'WRONG_ACCOUNT'
  | 'NETWORK_MISMATCH'
  | 'BUYER_ROLE_REQUIRED'
  | 'AGREEMENT_NOT_DRAFT'
  | 'TERMS_NOT_ACCEPTED'
  | 'FUNDING_STATE_CONFLICT'
  | 'FUNDING_IN_PROGRESS'
  | 'INSUFFICIENT_FUNDS'
  | 'ESCROW_NOT_BOUND'
  | 'ESCROW_BALANCE_CONFLICT'
  | 'CREDITED_AMOUNT_MISMATCH'
  | 'UNSUPPORTED_ASSET'
  | 'UNSUPPORTED_NETWORK'
  | 'DEADLINE_PASSED'
  | 'PACT_CLOSED'
  | 'AMBIGUOUS';

export interface SubmitRequest {
  readonly intent: BuyerIntent;
  readonly signerAddress: string;
  readonly network: FundingNetwork;
}

export type AcceptResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: BuyerErrorCode; readonly message: string };

/**
 * Outcome of a funding submission. `submitted` means a transaction was sent but the
 * credited deposit has not been observed yet: the UI must not present it as funded.
 * A thrown error means the outcome is unknown (treated as `AMBIGUOUS`).
 */
export type FundResult =
  | { readonly kind: 'confirmed'; readonly receipt: FundingReceipt }
  | { readonly kind: 'submitted'; readonly transactionHash: string }
  | { readonly kind: 'rejected'; readonly code: BuyerErrorCode; readonly message: string };

/** Reconciliation view keyed by `(pactId, idempotencyKey)`. */
export type FundingStatus =
  | { readonly kind: 'none' }
  | { readonly kind: 'pending'; readonly transactionHash: string }
  | { readonly kind: 'confirmed'; readonly receipt: FundingReceipt }
  | { readonly kind: 'failed'; readonly code: BuyerErrorCode; readonly message: string };

/**
 * Transport + wallet boundary. A production implementation calls the pact API and
 * the PACT-031 escrow adapter and asks the wallet to sign; the server must enforce
 * the same rules (buyer-only, current terms, idempotency) independently.
 */
export interface BuyerFundingGateway {
  /** Raw wire offer, or `null` when the pact does not exist. */
  fetchOffer(pactId: string, signal?: AbortSignal): Promise<unknown | null>;
  acceptTerms(request: SubmitRequest): Promise<AcceptResult>;
  fundEscrow(request: SubmitRequest): Promise<FundResult>;
  getFundingStatus(
    request: { readonly pactId: string; readonly idempotencyKey: string },
    signal?: AbortSignal,
  ): Promise<FundingStatus>;
}

export class BuyerFundingError extends Error {
  readonly code: BuyerErrorCode;

  constructor(code: BuyerErrorCode, message: string) {
    super(message);
    this.name = 'BuyerFundingError';
    this.code = code;
  }
}
