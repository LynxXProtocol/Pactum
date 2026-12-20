import type {
  EvidencePermission,
  MoneyStatus,
  ParticipantRole,
} from './disputeTypes';

export function deriveParticipantRole(
  viewerAddress: string | null | undefined,
  buyer: string,
  seller: string,
  resolver?: string,
): ParticipantRole {
  if (!viewerAddress) return 'observer';
  if (viewerAddress === buyer) return 'buyer';
  if (viewerAddress === seller) return 'seller';
  if (resolver && viewerAddress === resolver) return 'resolver';
  return 'observer';
}

export function deriveMoneyStatus(
  commitmentStatus: string,
  paidOutcome?: {
    kind?: string | number;
    paid_amount?: string | number | bigint;
    refund_amount?: string | number | bigint;
  } | null,
): MoneyStatus {
  if (paidOutcome && paidOutcome.kind !== undefined) {
    const k = String(paidOutcome.kind).toLowerCase();
    if (k === 'cancelled' || k === '5') return 'cancelled_refunded';
    if (k === 'refunded' || k === '4') return 'refunded_to_buyer';
    if (k === 'splitresolved' || k === 'split_resolved' || k === '3') return 'split_settled';
    if (k === 'paid' || k === 'late' || k === '1' || k === '2') return 'released_to_seller';
  }
  switch (commitmentStatus) {
    case 'Disputed':
      return 'frozen_in_dispute';
    case 'Fulfilled':
    case 'Late':
      return 'released_to_seller';
    case 'Breached':
      return 'refunded_to_buyer';
    case 'Pending':
    default:
      return 'funded_in_escrow';
  }
}

export function deriveEvidencePermissions(
  role: ParticipantRole,
  moneyStatus: MoneyStatus,
  withinDisputeWindow: boolean,
): EvidencePermission {
  const isTerminal =
    moneyStatus === 'released_to_seller' ||
    moneyStatus === 'refunded_to_buyer' ||
    moneyStatus === 'split_settled' ||
    moneyStatus === 'cancelled_refunded';

  if (role === 'observer') {
    return {
      role,
      canSubmitEvidence: false,
      canApproveDelivery: false,
      canInitiateDispute: false,
      canProposeMutualCancel: false,
      canExecuteResolution: false,
      summary: 'Read-only observer: connect buyer, seller, or resolver wallet to act.',
    };
  }

  if (role === 'resolver') {
    return {
      role,
      canSubmitEvidence: false,
      canApproveDelivery: false,
      canInitiateDispute: false,
      canProposeMutualCancel: false,
      canExecuteResolution: moneyStatus === 'frozen_in_dispute',
      summary:
        moneyStatus === 'frozen_in_dispute'
          ? 'Designated resolver: authorized to allocate escrowed funds between buyer and seller.'
          : 'Designated resolver: resolution unlocks only when a dispute freezes the pact.',
    };
  }

  if (role === 'buyer') {
    return {
      role,
      canSubmitEvidence: !isTerminal,
      canApproveDelivery: moneyStatus === 'funded_in_escrow',
      canInitiateDispute: !isTerminal && withinDisputeWindow && moneyStatus !== 'frozen_in_dispute',
      canProposeMutualCancel: moneyStatus === 'funded_in_escrow',
      canExecuteResolution: false,
      summary:
        moneyStatus === 'frozen_in_dispute'
          ? 'Buyer: escrow is frozen; you may submit supporting evidence while awaiting resolver allocation.'
          : 'Buyer: authorized to approve delivery, propose mutual cancellation, or raise a dispute.',
    };
  }

  return {
    role,
    canSubmitEvidence: !isTerminal,
    canApproveDelivery: false,
    canInitiateDispute: !isTerminal && withinDisputeWindow && moneyStatus !== 'frozen_in_dispute',
    canProposeMutualCancel: moneyStatus === 'funded_in_escrow',
    canExecuteResolution: false,
    summary:
      moneyStatus === 'frozen_in_dispute'
        ? 'Seller: escrow is frozen; you may submit delivery evidence while awaiting resolver allocation.'
        : 'Seller: authorized to submit delivery evidence, co-sign mutual cancellation, or contest an outcome.',
  };
}

export function validateAllocationInput(
  totalAmount: bigint,
  sellerAmount: bigint,
  buyerAmount: bigint,
  fixedFee: bigint,
): { valid: boolean; error?: string } {
  if (sellerAmount < 0n || buyerAmount < 0n || fixedFee < 0n) {
    return { valid: false, error: 'Amounts and fixed fee must be non-negative.' };
  }
  const sum = sellerAmount + buyerAmount + fixedFee;
  if (sum !== totalAmount) {
    return {
      valid: false,
      error: `Allocation sum (${sum.toString()}) must equal escrowed total (${totalAmount.toString()}).`,
    };
  }
  return { valid: true };
}

export function formatStroops(amount: bigint | string | number, assetCode = 'XLM'): string {
  const val = typeof amount === 'bigint' ? amount : BigInt(amount || 0);
  const whole = val / 10_000_000n;
  const frac = (val % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${whole.toString()}${frac ? `.${frac}` : ''} ${assetCode}`;
}

export function redactDiagnosticError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Never expose secret keys (Stellar S... seeds) in UI diagnostics.
  return raw.replace(/\bS[A-Z2-7]{55}\b/g, '[REDACTED_SECRET]');
}
