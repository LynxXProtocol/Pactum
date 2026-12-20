import React, { useId, useMemo, useState } from 'react';
import {
  deriveEvidencePermissions,
  deriveMoneyStatus,
  deriveParticipantRole,
  formatStroops,
  redactDiagnosticError,
  validateAllocationInput,
} from './disputeJourney';
import type {
  MutualCancellationState,
  ResolvedAllocationView,
} from './disputeTypes';
import type { AccessibleErrorItem } from './agreementAccessibility';
import { AccessibleErrorSummary, MoneyStateBadge } from './AgreementA11yPrimitives';

export interface DisputeRefundJourneyPanelProps {
  commitmentId?: number;
  buyer?: string;
  seller?: string;
  resolverAddress?: string;
  escrowAddress?: string;
  totalAmountStroops?: string;
  fixedFeeStroops?: string;
  commitmentStatus?: string;
  viewerAddress?: string | null;
  onRaiseDispute?: (commitmentId: number, reason: string) => Promise<void>;
  onResolveDispute?: (
    commitmentId: number,
    outcome: 'Fulfilled' | 'Late' | 'Breached',
    allocation: { sellerAmount: bigint; buyerAmount: bigint; fixedFee: bigint },
  ) => Promise<void>;
}

export const DisputeRefundJourneyPanel: React.FC<DisputeRefundJourneyPanelProps> = ({
  commitmentId = 1,
  buyer = '',
  seller = '',
  resolverAddress = '',
  escrowAddress = '',
  totalAmountStroops = '10000000',
  fixedFeeStroops = '0',
  commitmentStatus = 'Pending',
  viewerAddress = null,
  onRaiseDispute,
  onResolveDispute,
}) => {
  const [reason, setReason] = useState('');
  const [mutualCancel, setMutualCancel] = useState<MutualCancellationState>({
    status: 'none',
    buyerApproved: false,
    sellerApproved: false,
  });
  const [sellerAllocInput, setSellerAllocInput] = useState(totalAmountStroops);
  const [buyerAllocInput, setBuyerAllocInput] = useState('0');
  const [resolvedAllocation, setResolvedAllocation] = useState<ResolvedAllocationView | null>(null);
  const [actionStatus, setActionStatus] = useState<{
    type: 'info' | 'warning' | 'success' | 'error';
    message: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const reasonId = useId();
  const reasonErrorId = useId();
  const sellerAllocId = useId();
  const buyerAllocId = useId();
  const allocErrorId = useId();

  const moneyStatus = useMemo(
    () =>
      mutualCancel.status === 'mutually_agreed'
        ? 'cancelled_refunded'
        : resolvedAllocation
          ? resolvedAllocation.outcomeKind === 'split_resolved'
            ? 'split_settled'
            : resolvedAllocation.outcomeKind === 'refunded'
              ? 'refunded_to_buyer'
              : 'released_to_seller'
          : deriveMoneyStatus(commitmentStatus),
    [commitmentStatus, mutualCancel.status, resolvedAllocation],
  );

  const role = useMemo(
    () => deriveParticipantRole(viewerAddress, buyer, seller, resolverAddress),
    [viewerAddress, buyer, seller, resolverAddress],
  );

  const permissions = useMemo(
    () => deriveEvidencePermissions(role, moneyStatus, true),
    [role, moneyStatus],
  );

  const allocationValidation = useMemo(() => {
    try {
      return validateAllocationInput(
        BigInt(totalAmountStroops || '0'),
        BigInt(sellerAllocInput || '0'),
        BigInt(buyerAllocInput || '0'),
        BigInt(fixedFeeStroops || '0'),
      );
    } catch {
      return { valid: false, error: 'Enter valid integer stroop amounts.' };
    }
  }, [totalAmountStroops, sellerAllocInput, buyerAllocInput, fixedFeeStroops]);

  const errorSummaryItems = useMemo<AccessibleErrorItem[]>(() => {
    const items: AccessibleErrorItem[] = [];
    if (reasonError) {
      items.push({
        id: 'dispute-reason-error',
        fieldId: reasonId,
        label: 'Dispute reason',
        message: reasonError,
      });
    }
    if (!allocationValidation.valid && allocationValidation.error) {
      items.push({
        id: 'allocation-error',
        fieldId: sellerAllocId,
        label: 'Payout allocation',
        message: allocationValidation.error,
      });
    }
    if (actionStatus && (actionStatus.type === 'error' || actionStatus.type === 'warning')) {
      items.push({
        id: 'action-error',
        message: actionStatus.message,
      });
    }
    return items;
  }, [reasonError, reasonId, allocationValidation, sellerAllocId, actionStatus]);

  const handleProposeOrConfirmCancel = () => {
    if (role !== 'buyer' && role !== 'seller') {
      setActionStatus({
        type: 'warning',
        message: 'Only the agreed buyer or seller can propose or co-sign mutual cancellation.',
      });
      return;
    }
    setMutualCancel((prev) => {
      const buyerApproved = prev.buyerApproved || role === 'buyer';
      const sellerApproved = prev.sellerApproved || role === 'seller';
      const status =
        buyerApproved && sellerApproved
          ? 'mutually_agreed'
          : role === 'buyer'
            ? 'proposed_by_buyer'
            : 'proposed_by_seller';
      return {
        status,
        buyerApproved,
        sellerApproved,
        updatedAt: Math.floor(Date.now() / 1000),
      };
    });
    setActionStatus({
      type: 'success',
      message:
        role === 'buyer'
          ? 'Buyer cancellation approval recorded. Waiting for seller co-signature unless already approved.'
          : 'Seller cancellation approval recorded. Waiting for buyer co-signature unless already approved.',
    });
  };

  const handleDisputeSubmit = async () => {
    if (!reason.trim()) {
      const msg = 'Provide a dispute reason before submitting.';
      setReasonError(msg);
      setActionStatus({ type: 'warning', message: msg });
      return;
    }
    setReasonError(null);
    if (!onRaiseDispute) return;
    setBusy(true);
    setActionStatus({ type: 'info', message: 'Submitting dispute transaction...' });
    try {
      await onRaiseDispute(commitmentId, reason.trim());
      setActionStatus({ type: 'success', message: `Dispute submitted for Pact #${commitmentId}.` });
    } catch (err) {
      setActionStatus({
        type: 'error',
        message: `Dispute failed (retryable): ${redactDiagnosticError(err)}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResolverAllocate = async (outcome: 'Fulfilled' | 'Late' | 'Breached') => {
    if (!allocationValidation.valid) {
      setActionStatus({
        type: 'warning',
        message: allocationValidation.error ?? 'Invalid allocation.',
      });
      return;
    }
    const sellerAmount = BigInt(sellerAllocInput || '0');
    const buyerAmount = BigInt(buyerAllocInput || '0');
    const fixedFee = BigInt(fixedFeeStroops || '0');

    setBusy(true);
    setActionStatus({ type: 'info', message: 'Executing disclosed resolver allocation...' });
    try {
      if (onResolveDispute) {
        await onResolveDispute(commitmentId, outcome, {
          sellerAmount,
          buyerAmount,
          fixedFee,
        });
      }
      const outcomeKind =
        sellerAmount > 0n && buyerAmount > 0n
          ? 'split_resolved'
          : sellerAmount > 0n
            ? 'paid'
            : 'refunded';
      setResolvedAllocation({
        sellerAddress: seller,
        buyerAddress: buyer,
        sellerAmountStroops: sellerAmount.toString(),
        buyerAmountStroops: buyerAmount.toString(),
        fixedFeeStroops: fixedFee.toString(),
        feeRecipient: fixedFee > 0n ? resolverAddress || null : null,
        outcomeKind,
        resolutionDigest: `pact-${commitmentId}-${outcomeKind}`,
        settledAt: Math.floor(Date.now() / 1000),
      });
      setActionStatus({
        type: 'success',
        message: `Resolution executed (${outcomeKind}). Funds allocated only to agreed participants.`,
      });
    } catch (err) {
      setActionStatus({
        type: 'error',
        message: `Resolution failed (retryable): ${redactDiagnosticError(err)}`,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ marginTop: '20px' }} id="dispute-refund-journey-panel">
      <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div className="card-title">Dispute &amp; Refund Participant Journey</div>
          <div style={{ fontSize: '12px', opacity: 0.75 }}>
            Pact #{commitmentId} · Role: <strong>{role}</strong>
          </div>
        </div>
        <MoneyStateBadge status={moneyStatus} />
      </div>

      <div className="card-body">
        <AccessibleErrorSummary items={errorSummaryItems} />

        {actionStatus && (
          <div
            role={actionStatus.type === 'error' || actionStatus.type === 'warning' ? 'alert' : 'status'}
            aria-live={actionStatus.type === 'error' || actionStatus.type === 'warning' ? 'assertive' : 'polite'}
            className={`inline-alert ${
              actionStatus.type === 'error' || actionStatus.type === 'warning' ? 'warning' : 'info'
            }`}
            style={{ marginBottom: '14px' }}
          >
            {actionStatus.message}
          </div>
        )}

        {/* 1. Actual Money Status & Resolution Rules */}
        <div className="two-col" style={{ gap: '16px', marginBottom: '16px' }}>
          <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--border, rgba(255,255,255,0.12))' }}>
            <div style={{ fontWeight: 600, marginBottom: '6px' }}>Actual Money Status</div>
            <div style={{ fontSize: '13px', lineHeight: 1.6 }}>
              <div>Escrowed Total: <strong>{formatStroops(totalAmountStroops)}</strong></div>
              <div>Fixed Fee: <strong>{formatStroops(fixedFeeStroops)}</strong></div>
              <div>Escrow: <code>{escrowAddress ? `${escrowAddress.slice(0, 8)}...${escrowAddress.slice(-6)}` : 'Bound on-chain'}</code></div>
              <div>Buyer: <code>{buyer ? `${buyer.slice(0, 8)}...${buyer.slice(-6)}` : 'Unassigned'}</code></div>
              <div>Seller: <code>{seller ? `${seller.slice(0, 8)}...${seller.slice(-6)}` : 'Unassigned'}</code></div>
            </div>
          </div>

          <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--border, rgba(255,255,255,0.12))' }}>
            <div style={{ fontWeight: 600, marginBottom: '6px' }}>Evidence Permissions &amp; Rules</div>
            <div style={{ fontSize: '13px', lineHeight: 1.6 }}>
              <div>{permissions.summary}</div>
              <div>• Submit Evidence: <strong>{permissions.canSubmitEvidence ? 'Allowed' : 'Locked'}</strong></div>
              <div>• Raise Dispute: <strong>{permissions.canInitiateDispute ? 'Allowed (7d window)' : 'Locked'}</strong></div>
              <div>• Mutual Cancel: <strong>{permissions.canProposeMutualCancel ? 'Both parties required' : 'Locked'}</strong></div>
              <div>• Resolver Allocation: <strong>No arbitrary diversion (buyer/seller only)</strong></div>
            </div>
          </div>
        </div>

        {/* 2. Mutual Cancellation */}
        <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--border, rgba(255,255,255,0.12))', marginBottom: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <strong>Mutual Cancellation</strong>
            <span className="badge pending">{mutualCancel.status}</span>
          </div>
          <div style={{ fontSize: '13px', marginBottom: '10px' }}>
            Buyer Approved: <strong>{mutualCancel.buyerApproved ? 'Yes' : 'No'}</strong> · Seller Approved:{' '}
            <strong>{mutualCancel.sellerApproved ? 'Yes' : 'No'}</strong>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy || !permissions.canProposeMutualCancel}
            onClick={handleProposeOrConfirmCancel}
          >
            {mutualCancel.status === 'none'
              ? 'Propose Mutual Cancellation'
              : 'Co-sign Mutual Cancellation'}
          </button>
        </div>

        {/* 3. Dispute Creation */}
        {onRaiseDispute && (
          <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--border, rgba(255,255,255,0.12))', marginBottom: '16px' }}>
            <div style={{ fontWeight: 600, marginBottom: '8px' }}>Contest Outcome / Create Dispute</div>
            <div className="form-group">
              <label htmlFor={reasonId} className="form-label">
                Dispute reason
              </label>
              <textarea
                id={reasonId}
                className="form-textarea"
                rows={2}
                placeholder="Describe the discrepancy and reference evidence digest..."
                value={reason}
                aria-invalid={reasonError ? 'true' : undefined}
                aria-describedby={reasonError ? reasonErrorId : undefined}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (reasonError) setReasonError(null);
                }}
              />
              {reasonError && (
                <div id={reasonErrorId} role="alert" style={{ color: '#b91c1c', fontSize: '12px', marginTop: '4px' }}>
                  {reasonError}
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn-destructive btn-sm"
              disabled={busy || !permissions.canInitiateDispute}
              onClick={handleDisputeSubmit}
            >
              Submit Dispute
            </button>
          </div>
        )}

        {/* 4. Resolved Allocations */}
        <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--border, rgba(255,255,255,0.12))' }}>
          <div style={{ fontWeight: 600, marginBottom: '8px' }}>Resolved Allocations</div>
          {resolvedAllocation ? (
            <div style={{ fontSize: '13px', lineHeight: 1.6 }}>
              <div>Outcome: <strong>{resolvedAllocation.outcomeKind}</strong></div>
              <div>Seller Payout: <strong>{formatStroops(resolvedAllocation.sellerAmountStroops)}</strong></div>
              <div>Buyer Refund: <strong>{formatStroops(resolvedAllocation.buyerAmountStroops)}</strong></div>
              <div>Fixed Fee: <strong>{formatStroops(resolvedAllocation.fixedFeeStroops)}</strong></div>
              <div>Digest: <code>{resolvedAllocation.resolutionDigest}</code></div>
            </div>
          ) : (
            <div>
              <div className="two-col" style={{ gap: '10px', marginBottom: '10px' }}>
                <div className="form-group">
                  <label htmlFor={sellerAllocId} className="form-label">
                    Seller Payout (stroops)
                  </label>
                  <input
                    id={sellerAllocId}
                    type="text"
                    className="form-input"
                    value={sellerAllocInput}
                    aria-invalid={!allocationValidation.valid ? 'true' : undefined}
                    aria-describedby={!allocationValidation.valid ? allocErrorId : undefined}
                    onChange={(e) => setSellerAllocInput(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor={buyerAllocId} className="form-label">
                    Buyer Refund (stroops)
                  </label>
                  <input
                    id={buyerAllocId}
                    type="text"
                    className="form-input"
                    value={buyerAllocInput}
                    aria-invalid={!allocationValidation.valid ? 'true' : undefined}
                    aria-describedby={!allocationValidation.valid ? allocErrorId : undefined}
                    onChange={(e) => setBuyerAllocInput(e.target.value)}
                  />
                </div>
              </div>
              {!allocationValidation.valid && (
                <div
                  id={allocErrorId}
                  role="alert"
                  className="inline-alert warning"
                  style={{ marginBottom: '10px' }}
                >
                  {allocationValidation.error}
                </div>
              )}
              {onResolveDispute && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy || !allocationValidation.valid}
                    onClick={() => handleResolverAllocate('Fulfilled')}
                  >
                    Execute Split / Fulfilled
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy || !allocationValidation.valid}
                    onClick={() => handleResolverAllocate('Breached')}
                  >
                    Execute Refund / Breached
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
