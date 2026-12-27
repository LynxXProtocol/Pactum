import { formatBaseUnitsToDecimal } from '@pactum/domain';

export interface ResolverEvidenceItem {
  readonly id: string;
  readonly submittedBy: string;
  readonly role: 'buyer' | 'seller' | 'system';
  readonly kind: 'delivery_artifact' | 'payment_receipt' | 'communication_log' | 'dispute_claim';
  readonly summary: string;
  readonly reference: string;
  readonly sha256: string;
  readonly submittedAt: string;
}

export interface ResolverCase {
  readonly pactId: string;
  readonly title: string;
  readonly termsHash: string;
  readonly termsSummary: string;
  readonly escrowAmountMinor: number;
  readonly asset: string;
  readonly decimals: number;
  readonly buyerAddress: string;
  readonly sellerAddress: string;
  readonly resolverAddress: string;
  readonly disputeOpenedAt: string;
  readonly disputeOpenedBy: 'buyer' | 'seller';
  readonly disputeReason: string;
  readonly evidence: readonly ResolverEvidenceItem[];
}

export type ResolutionKind = 'release_to_seller' | 'refund_to_buyer' | 'split_resolution';

export interface AllocationValidationResult {
  valid: boolean;
  error?: string;
  sellerAmountMinor: number;
  buyerRefundMinor: number;
  totalAllocatedMinor: number;
  resolutionKind?: ResolutionKind;
}

export interface RecipientPayoutPreview {
  role: 'seller' | 'buyer';
  address: string;
  amountMinor: number;
  formattedAmount: string;
}

export interface ResolutionSigningPreview {
  pactId: string;
  termsHash: string;
  resolverAddress: string;
  resolutionKind: ResolutionKind;
  escrowAmountMinor: number;
  asset: string;
  recipients: readonly RecipientPayoutPreview[];
  rationale: string;
  evidenceCount: number;
  previewSummary: string;
}

export type ResolverAuditAction =
  | 'CASE_OPENED'
  | 'EVIDENCE_REVIEWED'
  | 'ALLOCATION_VALIDATED'
  | 'SIGNED_AND_SUBMITTED'
  | 'SIGNING_REJECTED';

export interface ResolverAuditEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly actorAddress: string;
  readonly action: ResolverAuditAction;
  readonly details: string;
  readonly recipients?: readonly RecipientPayoutPreview[];
  readonly txHash?: string;
}

export function validateResolverAuthorization(
  caseItem: ResolverCase,
  connectedAddress: string | null | undefined,
): { authorized: boolean; reason?: string } {
  if (!connectedAddress) {
    return {
      authorized: false,
      reason: 'Connect the designated resolver wallet to sign this resolution.',
    };
  }
  const normalizedConnected = connectedAddress.trim().toUpperCase();
  const normalizedResolver = caseItem.resolverAddress.trim().toUpperCase();
  if (normalizedConnected !== normalizedResolver) {
    return {
      authorized: false,
      reason: `Connected wallet (${connectedAddress.slice(0, 8)}...) is not the designated resolver (${caseItem.resolverAddress.slice(0, 8)}...).`,
    };
  }
  return { authorized: true };
}

export function validateAllocation(
  escrowAmountMinor: number,
  sellerAmountMinor: number,
  buyerRefundMinor: number,
): AllocationValidationResult {
  if (
    !Number.isSafeInteger(escrowAmountMinor) ||
    escrowAmountMinor <= 0 ||
    !Number.isSafeInteger(sellerAmountMinor) ||
    sellerAmountMinor < 0 ||
    !Number.isSafeInteger(buyerRefundMinor) ||
    buyerRefundMinor < 0
  ) {
    return {
      valid: false,
      error: 'Allocation amounts must be non-negative whole minor units.',
      sellerAmountMinor,
      buyerRefundMinor,
      totalAllocatedMinor: sellerAmountMinor + buyerRefundMinor,
    };
  }

  const totalAllocatedMinor = sellerAmountMinor + buyerRefundMinor;
  if (totalAllocatedMinor !== escrowAmountMinor) {
    return {
      valid: false,
      error: `Total allocated (${totalAllocatedMinor}) must exactly equal locked escrow (${escrowAmountMinor}).`,
      sellerAmountMinor,
      buyerRefundMinor,
      totalAllocatedMinor,
    };
  }

  const resolutionKind: ResolutionKind =
    sellerAmountMinor === escrowAmountMinor
      ? 'release_to_seller'
      : buyerRefundMinor === escrowAmountMinor
        ? 'refund_to_buyer'
        : 'split_resolution';

  return {
    valid: true,
    sellerAmountMinor,
    buyerRefundMinor,
    totalAllocatedMinor,
    resolutionKind,
  };
}

export function formatMinorAsset(amountMinor: number, decimals: number, asset: string): string {
  try {
    return `${formatBaseUnitsToDecimal(BigInt(amountMinor), decimals)} ${asset}`;
  } catch {
    return `${amountMinor} ${asset}`;
  }
}

export function buildResolutionSigningPreview(params: {
  caseItem: ResolverCase;
  connectedAddress: string | null | undefined;
  sellerAmountMinor: number;
  buyerRefundMinor: number;
  rationale: string;
}): ResolutionSigningPreview {
  const { caseItem, connectedAddress, sellerAmountMinor, buyerRefundMinor, rationale } = params;
  const auth = validateResolverAuthorization(caseItem, connectedAddress);
  if (!auth.authorized) {
    throw new Error(auth.reason);
  }

  const allocation = validateAllocation(
    caseItem.escrowAmountMinor,
    sellerAmountMinor,
    buyerRefundMinor,
  );
  if (!allocation.valid || !allocation.resolutionKind) {
    throw new Error(allocation.error ?? 'Invalid allocation.');
  }

  const trimmedRationale = rationale.trim();
  if (trimmedRationale.length < 10) {
    throw new Error('Provide a resolution rationale of at least 10 characters before signing.');
  }

  const recipients: RecipientPayoutPreview[] = [
    {
      role: 'seller',
      address: caseItem.sellerAddress,
      amountMinor: sellerAmountMinor,
      formattedAmount: formatMinorAsset(sellerAmountMinor, caseItem.decimals, caseItem.asset),
    },
    {
      role: 'buyer',
      address: caseItem.buyerAddress,
      amountMinor: buyerRefundMinor,
      formattedAmount: formatMinorAsset(buyerRefundMinor, caseItem.decimals, caseItem.asset),
    },
  ];

  return {
    pactId: caseItem.pactId,
    termsHash: caseItem.termsHash,
    resolverAddress: caseItem.resolverAddress,
    resolutionKind: allocation.resolutionKind,
    escrowAmountMinor: caseItem.escrowAmountMinor,
    asset: caseItem.asset,
    recipients,
    rationale: trimmedRationale,
    evidenceCount: caseItem.evidence.length,
    previewSummary: `Resolve ${caseItem.pactId} (${allocation.resolutionKind}): Seller ${recipients[0]!.formattedAmount}, Buyer ${recipients[1]!.formattedAmount}`,
  };
}

export function appendResolverAuditEntry(
  trace: readonly ResolverAuditEntry[],
  entry: Omit<ResolverAuditEntry, 'id' | 'timestamp'>,
): ResolverAuditEntry[] {
  const next: ResolverAuditEntry = {
    ...entry,
    id: `audit-${trace.length + 1}-${Date.now()}`,
    timestamp: new Date().toISOString(),
  };
  return [next, ...trace];
}
