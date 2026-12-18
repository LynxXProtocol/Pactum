/**
 * Proof-of-delivery contract types (PACT-100 / issue #442).
 *
 * Evidence is always described by opaque metadata. There is deliberately no
 * `url`, `publicUrl` or `downloadUrl` field: private evidence is fetched
 * through an authenticated endpoint, never through a shareable public link.
 */

export interface DeliveryEvidenceMeta {
  /** Opaque server-issued id. Never a URL. */
  evidenceId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256?: string;
}

export type DeliveryRevisionStatus = 'draft' | 'submitted' | 'superseded';

export interface DeliveryRevision {
  id: string;
  /** Monotonic human-visible revision number starting at 1. */
  number: number;
  createdAt: string;
  createdBy: string;
  note: string;
  evidence: DeliveryEvidenceMeta;
  status: DeliveryRevisionStatus;
}

export interface DeliveryConfirmationReceipt {
  receiptId: string;
  revisionId: string;
  confirmedAt: string;
  confirmedBy: string;
}

export type DeliverySubmissionStatus =
  | 'draft'
  | 'submitted'
  | 'changes_requested'
  | 'accepted';

export interface DeliverySubmission {
  id: string;
  pactId: string;
  sellerAddress: string;
  status: DeliverySubmissionStatus;
  /** Chronological revision history, oldest first. */
  revisions: DeliveryRevision[];
  currentRevisionId: string | null;
  submittedAt?: string | null;
  confirmationReceipt?: DeliveryConfirmationReceipt | null;
  updatedAt: string;
  /** True when the server reported this snapshot may be behind. */
  stale?: boolean;
}

export interface UploadableFile {
  name: string;
  type: string;
  size: number;
  body: Blob;
}

export interface UploadRevisionInput {
  pactId: string;
  sellerAddress: string;
  file: UploadableFile;
  note: string;
  idempotencyKey: string;
  signal?: AbortSignal;
}

export interface ConfirmSubmissionInput {
  pactId: string;
  sellerAddress: string;
  revisionId: string;
  idempotencyKey: string;
  signal?: AbortSignal;
}

export interface OpenEvidenceInput {
  pactId: string;
  revisionId: string;
  evidenceId: string;
  sellerAddress: string;
}

export type DeliveryErrorCode =
  | 'NETWORK'
  | 'TIMEOUT'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'STALE'
  | 'VALIDATION'
  | 'SERVER'
  | 'ABORTED';

export class DeliveryApiError extends Error {
  readonly code: DeliveryErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: DeliveryErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'DeliveryApiError';
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? (code === 'NETWORK' || code === 'TIMEOUT' || code === 'SERVER');
  }
}

/**
 * Domain, port, and UI contracts for the Approval & Payment-Release Journey (#503).
 *
 * Designed to align 1:1 with `@pactum/settlement` domain types without coupling
 * the frontend bundle to server-only dependencies.
 */

export type Network = 'testnet' | 'futurenet' | 'mainnet' | 'custom';

export type FundingState =
  | 'draft'
  | 'awaiting_funding'
  | 'funding_pending'
  | 'funded'
  | 'released'
  | 'refunded'
  | 'cancelled';

export type PactLifecycle = 'active' | 'frozen' | 'closed';

export interface AssetRef {
  readonly code: string;
  readonly issuer: string | null;
}

export interface ApprovalDeliveryRevision {
  readonly pactId: string;
  /** 1-based, strictly increasing revision number. */
  readonly revision: number;
  readonly seller: string;
  /** Hex-encoded SHA-256 of the delivered work artifact. */
  readonly contentDigest: string;
  /** Hex-encoded SHA-256 of the submitted evidence bundle. */
  readonly evidenceDigest: string;
  /** Unix timestamp in seconds. */
  readonly submittedAt: number;
  readonly previousRevision: number | null;
  readonly previousContentDigest: string | null;
  /** Human-readable summary (non-sensitive public note, never private terms). */
  readonly summary?: string;
}

export interface DeliveryApproval {
  readonly pactId: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly buyer: string;
  readonly approvedAt: number;
}

export type SettlementApprovalState =
  | { readonly status: 'no_delivery' }
  | { readonly status: 'awaiting_approval'; readonly revision: ApprovalDeliveryRevision }
  | {
      readonly status: 'approved';
      readonly revision: ApprovalDeliveryRevision;
      readonly approval: DeliveryApproval;
    }
  | {
      readonly status: 'approval_stale';
      readonly revision: ApprovalDeliveryRevision;
      readonly approval: DeliveryApproval;
    };

export interface PactSnapshot {
  readonly pactId: string;
  readonly network: Network;
  readonly asset: AssetRef;
  /** Gross escrow amount in smallest unit (e.g. stroops for XLM, 10^7 per unit). */
  readonly amount: bigint;
  /** Protocol/network fee in smallest unit, deducted or itemized in preview. */
  readonly feeAmount: bigint;
  /** Decimal precision for display formatting (7 for Stellar assets). */
  readonly decimals: number;
  readonly escrowAddress: string;
  readonly buyer: string;
  readonly seller: string;
  /** Hex-encoded SHA-256 digest of accepted terms (never raw private terms). */
  readonly termsDigest: string;
  /** Canonical due time as unix seconds. */
  readonly dueAt: number;
  readonly fundingState: FundingState;
  readonly lifecycle: PactLifecycle;
  readonly acceptedPolicyId: string;
  readonly acceptedPolicyVersion: number;
}

export type PayoutWarningSeverity = 'info' | 'warning' | 'critical';

export interface PayoutWarning {
  readonly code:
    | 'IRREVERSIBLE_RELEASE'
    | 'STALE_APPROVAL_REPLACED'
    | 'NON_NATIVE_ASSET'
    | 'TESTNET_ENVIRONMENT'
    | 'DEADLINE_PASSED'
    | 'HIGH_FEE_RATIO';
  readonly severity: PayoutWarningSeverity;
  readonly message: string;
}

export interface PayoutPreview {
  readonly asset: AssetRef;
  readonly decimals: number;
  readonly grossAmount: bigint;
  readonly feeAmount: bigint;
  readonly netSellerPayout: bigint;
  readonly escrowAddress: string;
  readonly recipientAddress: string;
  readonly warnings: readonly PayoutWarning[];
}

/**
 * Snapshot returned by the data source for the buyer approval screen.
 */
export interface ApprovalPactView {
  readonly pact: PactSnapshot;
  readonly approvalState: SettlementApprovalState;
  /** Revision currently targeted for review; null if no delivery exists. */
  readonly latestRevision: ApprovalDeliveryRevision | null;
  /** Epoch milliseconds when this snapshot was fetched from the authoritative source. */
  readonly fetchedAtMs: number;
  /** Monotonic version or etag from the backend/indexer for staleness detection. */
  readonly snapshotVersion: string;
}

/**
 * Canonical, tamper-evident release intent shown to the buyer before signing.
 * Contains zero private terms or signing material.
 */
export interface CanonicalReleaseIntent {
  readonly version: 1;
  readonly action: 'APPROVE_AND_RELEASE_PAYOUT';
  readonly pactId: string;
  readonly network: Network;
  readonly escrowAddress: string;
  readonly buyer: string;
  readonly seller: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly evidenceDigest: string;
  readonly assetKey: string;
  readonly grossAmount: string;
  readonly feeAmount: string;
  readonly netSellerPayout: string;
  readonly idempotencyKey: string;
  /** SHA-256 hex digest of the canonical JSON of all fields above. */
  readonly intentDigest: string;
}

export type ReleaseGatewayErrorCode =
  | 'USER_REJECTED'
  | 'REVISION_CHANGED'
  | 'PACT_DISPUTED'
  | 'UNAUTHORIZED'
  | 'NETWORK_MISMATCH'
  | 'STALE_SNAPSHOT'
  | 'ALREADY_RELEASED'
  | 'TRANSIENT_RPC_ERROR'
  | 'UNKNOWN_ERROR';

export interface ReleaseConfirmation {
  readonly txHash: string;
  readonly pactId: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly netSellerPayout: string;
  readonly assetKey: string;
  readonly confirmedAtMs: number;
  readonly idempotentReplay: boolean;
}

export type ReleaseGatewayResult =
  | { readonly ok: true; readonly confirmation: ReleaseConfirmation }
  | {
      readonly ok: false;
      readonly code: ReleaseGatewayErrorCode;
      readonly message: string;
      readonly retryable: boolean;
      /** Populated when `code === 'REVISION_CHANGED'` so the UI can show what changed. */
      readonly observedRevision?: number;
      readonly observedContentDigest?: string;
    };

/**
 * Port interface for reading pact & delivery revision state (PACT-035/060 boundary).
 */
export interface PactApprovalDataSource {
  fetchApprovalView(pactId: string, signal?: AbortSignal): Promise<ApprovalPactView | null>;
}

/**
 * Port interface for signing and submitting the approval + payout release (PACT-036/079/080 boundary).
 */
export interface PayoutReleaseGateway {
  executeRelease(params: {
    readonly intent: CanonicalReleaseIntent;
    readonly signerAddress: string;
    readonly connectedNetwork: Network;
    readonly signal?: AbortSignal;
  }): Promise<ReleaseGatewayResult>;
}

/**
 * Redacted, structured diagnostic event for observability.
 * Strictly excludes private terms, signatures, secret keys, and raw XDR secrets.
 */
export interface DiagnosticEvent {
  readonly timestampMs: number;
  readonly type:
    | 'view_loaded'
    | 'stale_detected'
    | 'intent_prepared'
    | 'release_started'
    | 'release_confirmed'
    | 'release_disputed'
    | 'release_changed'
    | 'release_failed'
    | 'wallet_changed'
    | 'network_changed'
    | 'retry_requested';
  readonly pactId: string;
  readonly revision?: number;
  readonly intentDigest?: string;
  readonly idempotencyKey?: string;
  readonly errorCode?: ReleaseGatewayErrorCode;
}

export type ParticipantRole = 'buyer' | 'seller' | 'resolver' | 'observer';

export type MoneyStatus =
  | 'awaiting_funding'
  | 'funded_in_escrow'
  | 'frozen_in_dispute'
  | 'released_to_seller'
  | 'refunded_to_buyer'
  | 'split_settled'
  | 'cancelled_refunded';

export interface EvidencePermission {
  readonly role: ParticipantRole;
  readonly canSubmitEvidence: boolean;
  readonly canApproveDelivery: boolean;
  readonly canInitiateDispute: boolean;
  readonly canProposeMutualCancel: boolean;
  readonly canExecuteResolution: boolean;
  readonly summary: string;
}

export interface ResolutionRuleSummary {
  readonly policyId: string;
  readonly policyVersion: number;
  readonly disputeWindowSeconds: number;
  readonly deadlineGraceSeconds: number;
  readonly remedies: readonly ('refund' | 'dispute')[];
  readonly fixedFeeStroops: string;
  readonly resolverAddress: string;
  readonly requiresBothPartiesForCancel: boolean;
}

export interface MutualCancellationState {
  readonly status: 'none' | 'proposed_by_buyer' | 'proposed_by_seller' | 'mutually_agreed';
  readonly buyerApproved: boolean;
  readonly sellerApproved: boolean;
  readonly reasonDigest?: string;
  readonly updatedAt?: number;
}

export interface ResolvedAllocationView {
  readonly sellerAddress: string;
  readonly buyerAddress: string;
  readonly sellerAmountStroops: string;
  readonly buyerAmountStroops: string;
  readonly fixedFeeStroops: string;
  readonly feeRecipient: string | null;
  readonly outcomeKind: 'paid' | 'refunded' | 'split_resolved' | 'cancelled';
  readonly resolutionDigest: string;
  readonly settledAt?: number;
}

export interface JourneyTimelineEntry {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly status: 'completed' | 'active' | 'pending' | 'failed';
  readonly timestamp?: number;
}

export interface PactDisputeJourneyState {
  readonly commitmentId: number;
  readonly buyer: string;
  readonly seller: string;
  readonly escrowAddress: string;
  readonly totalAmountStroops: string;
  readonly assetCode: string;
  readonly moneyStatus: MoneyStatus;
  readonly evidencePermissions: EvidencePermission;
  readonly resolutionRules: ResolutionRuleSummary;
  readonly mutualCancellation: MutualCancellationState;
  readonly resolvedAllocation: ResolvedAllocationView | null;
  readonly timeline: readonly JourneyTimelineEntry[];
}
