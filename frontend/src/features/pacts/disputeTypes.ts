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
