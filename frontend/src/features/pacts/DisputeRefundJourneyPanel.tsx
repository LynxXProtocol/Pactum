import React, { useMemo, useState } from 'react';
import {
  deriveEvidencePermissions,
  deriveMoneyStatus,
  deriveParticipantRole,
  formatStroops,
  validateAllocationInput,
} from './disputeJourney';
import { MoneyActionNotice } from './components/MoneyActionNotice';
import type { TransactionLookup } from './moneyAction';
import { useMoneyAction } from './useMoneyAction';
import type { MoneyStatus, MutualCancellationState, ResolvedAllocationView } from './disputeTypes';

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
  /** Reads a transaction by hash when an outcome is unknown. Defaults to Soroban RPC. */
  lookupTransaction?: (hash: string) => Promise<TransactionLookup>;
}

const MONEY_STATUS_LABELS: Record<MoneyStatus, { label: string; badgeClass: string }> = {
  awaiting_funding: { label: 'Awaiting Funding', badgeClass: 'badge pending' },
  funded_in_escrow: { label: 'Funded in Escrow', badgeClass: 'badge pending' },
  frozen_in_dispute: { label: 'Frozen in Dispute', badgeClass: 'badge disputed' },
  released_to_seller: { label: 'Released to Seller', badgeClass: 'badge fulfilled' },
  refunded_to_buyer: { label: 'Refunded to Buyer', badgeClass: 'badge breached' },
  split_settled: { label: 'Split Settled', badgeClass: 'badge fulfilled' },
  cancelled_refunded: { label: 'Cancelled & Refunded', badgeClass: 'badge late' },
};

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
  lookupTransaction,
}) => {
  // PACT-111: each on-chain action is guarded. Its state is kept per pact in
  // the shared money-action store, so it survives leaving this panel, and an
  // unknown outcome anywhere in the app blocks every money action until its
  // status is checked.
  const disputeAction = useMoneyAction({
    operation: 'Raise dispute',
    scope: `pact:${commitmentId}:dispute`,
    lookupTransaction,
  });
  const resolveAction = useMoneyAction({
    operation: 'Resolve dispute',
    scope: `pact:${commitmentId}:resolve`,
    lookupTransaction,
  });
  const moneyLocked = !disputeAction.canSubmit || !resolveAction.canSubmit;
  const [reason, setReason] = useState('');
  const [mutualCancel, setMutualCancel] = useState<MutualCancellationState>({
    status: 'none',
    buyerApproved: false,
    sellerApproved: false,
  });
  const [sellerAllocInput, setSellerAllocInput] = useState(totalAmountStroops);
  const [buyerAllocInput, setBuyerAllocInput] = useState('0');
  const [resolvedAllocation, setResolvedAllocation] = useState<ResolvedAllocationView | null>(null);
  // A resolution whose outcome was unknown and that a status check later
  // confirmed: show the allocation it submitted, as a direct success does.
  // The submission is never repeated to get here.
  const confirmedAllocation =
    resolveAction.state.phase === 'succeeded' && resolveAction.state.reconciled
      ? (resolveAction.context as ResolvedAllocationView | null)
      : null;
  const shownAllocation = resolvedAllocation ?? confirmedAllocation;
  // Keep it once shown, so dismissing the "Confirmed" notice does not bring
  // the allocation form back.
  if (confirmedAllocation && !resolvedAllocation) setResolvedAllocation(confirmedAllocation);
  const [actionStatus, setActionStatus] = useState<{
    type: 'info' | 'warning' | 'success' | 'error';
    message: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const moneyStatus = useMemo(
    () =>
      mutualCancel.status === 'mutually_agreed'
        ? 'cancelled_refunded'
        : shownAllocation
          ? shownAllocation.outcomeKind === 'split_resolved'
            ? 'split_settled'
            : shownAllocation.outcomeKind === 'refunded'
              ? 'refunded_to_buyer'
              : 'released_to_seller'
          : deriveMoneyStatus(commitmentStatus),
    [commitmentStatus, mutualCancel.status, shownAllocation],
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

  const statusMeta = MONEY_STATUS_LABELS[moneyStatus];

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
      setActionStatus({ type: 'warning', message: 'Provide a dispute reason before submitting.' });
      return;
    }
    if (!onRaiseDispute) return;
    if (moneyLocked) return;
    setBusy(true);
    setActionStatus({ type: 'info', message: 'Submitting dispute transaction...' });
    try {
      const ok = await disputeAction.run(() => onRaiseDispute(commitmentId, reason.trim()));
      // A failure is shown by the dispute notice, which knows whether retrying is safe.
      setActionStatus(
        ok ? { type: 'success', message: `Dispute submitted for Pact #${commitmentId}.` } : null,
      );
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

    const outcomeKind =
      sellerAmount > 0n && buyerAmount > 0n
        ? 'split_resolved'
        : sellerAmount > 0n
          ? 'paid'
          : 'refunded';
    const allocation: ResolvedAllocationView = {
      sellerAddress: seller,
      buyerAddress: buyer,
      sellerAmountStroops: sellerAmount.toString(),
      buyerAmountStroops: buyerAmount.toString(),
      fixedFeeStroops: fixedFee.toString(),
      feeRecipient: fixedFee > 0n ? resolverAddress || null : null,
      outcomeKind,
      resolutionDigest: `pact-${commitmentId}-${outcomeKind}`,
      settledAt: Math.floor(Date.now() / 1000),
    };

    if (moneyLocked) return;
    setBusy(true);
    setActionStatus({ type: 'info', message: 'Executing disclosed resolver allocation...' });
    try {
      if (onResolveDispute) {
        const ok = await resolveAction.run(
          () =>
            onResolveDispute(commitmentId, outcome, {
              sellerAmount,
              buyerAmount,
              fixedFee,
            }),
          undefined,
          // Kept with an unknown outcome, so a later confirmation can show it.
          allocation,
        );
        if (!ok) {
          // The resolution notice explains the failure and what is safe next.
          setActionStatus(null);
          return;
        }
      }
      setResolvedAllocation(allocation);
      setActionStatus({
        type: 'success',
        message: `Resolution executed (${outcomeKind}). Funds allocated only to agreed participants.`,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ marginTop: '20px' }} id="dispute-refund-journey-panel">
      <div
        className="card-header"
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
      >
        <div>
          <div className="card-title">Dispute &amp; Refund Participant Journey</div>
          <div style={{ fontSize: '12px', opacity: 0.75 }}>
            Pact #{commitmentId} · Role: <strong>{role}</strong>
          </div>
        </div>
        <span className={statusMeta.badgeClass}>{statusMeta.label}</span>
      </div>

      <div className="card-body">
        {actionStatus && (
          <div
            className={`inline-alert ${
              actionStatus.type === 'error' || actionStatus.type === 'warning' ? 'warning' : 'info'
            }`}
            style={{ marginBottom: '14px' }}
          >
            {actionStatus.message}
          </div>
        )}
        <div style={{ marginBottom: '14px' }}>
          <MoneyActionNotice action={disputeAction} onRetry={() => void handleDisputeSubmit()} />
          <MoneyActionNotice action={resolveAction} />
        </div>

        {/* 1. Actual Money Status & Resolution Rules */}
        <div className="two-col" style={{ gap: '16px', marginBottom: '16px' }}>
          <div
            style={{
              padding: '12px',
              borderRadius: '10px',
              border: '1px solid var(--border, rgba(255,255,255,0.12))',
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: '6px' }}>Actual Money Status</div>
            <div style={{ fontSize: '13px', lineHeight: 1.6 }}>
              <div>
                Escrowed Total: <strong>{formatStroops(totalAmountStroops)}</strong>
              </div>
              <div>
                Fixed Fee: <strong>{formatStroops(fixedFeeStroops)}</strong>
              </div>
              <div>
                Escrow:{' '}
                <code>
                  {escrowAddress
                    ? `${escrowAddress.slice(0, 8)}...${escrowAddress.slice(-6)}`
                    : 'Bound on-chain'}
                </code>
              </div>
              <div>
                Buyer:{' '}
                <code>{buyer ? `${buyer.slice(0, 8)}...${buyer.slice(-6)}` : 'Unassigned'}</code>
              </div>
              <div>
                Seller:{' '}
                <code>{seller ? `${seller.slice(0, 8)}...${seller.slice(-6)}` : 'Unassigned'}</code>
              </div>
            </div>
          </div>

          <div
            style={{
              padding: '12px',
              borderRadius: '10px',
              border: '1px solid var(--border, rgba(255,255,255,0.12))',
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: '6px' }}>
              Evidence Permissions &amp; Rules
            </div>
            <div style={{ fontSize: '13px', lineHeight: 1.6 }}>
              <div>{permissions.summary}</div>
              <div>
                • Submit Evidence:{' '}
                <strong>{permissions.canSubmitEvidence ? 'Allowed' : 'Locked'}</strong>
              </div>
              <div>
                • Raise Dispute:{' '}
                <strong>{permissions.canInitiateDispute ? 'Allowed (7d window)' : 'Locked'}</strong>
              </div>
              <div>
                • Mutual Cancel:{' '}
                <strong>
                  {permissions.canProposeMutualCancel ? 'Both parties required' : 'Locked'}
                </strong>
              </div>
              <div>
                • Resolver Allocation: <strong>No arbitrary diversion (buyer/seller only)</strong>
              </div>
            </div>
          </div>
        </div>

        {/* 2. Mutual Cancellation */}
        <div
          style={{
            padding: '12px',
            borderRadius: '10px',
            border: '1px solid var(--border, rgba(255,255,255,0.12))',
            marginBottom: '16px',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '8px',
            }}
          >
            <strong>Mutual Cancellation</strong>
            <span className="badge pending">{mutualCancel.status}</span>
          </div>
          <div style={{ fontSize: '13px', marginBottom: '10px' }}>
            Buyer Approved: <strong>{mutualCancel.buyerApproved ? 'Yes' : 'No'}</strong> · Seller
            Approved: <strong>{mutualCancel.sellerApproved ? 'Yes' : 'No'}</strong>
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
          <div
            style={{
              padding: '12px',
              borderRadius: '10px',
              border: '1px solid var(--border, rgba(255,255,255,0.12))',
              marginBottom: '16px',
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: '8px' }}>
              Contest Outcome / Create Dispute
            </div>
            <div className="form-group">
              <textarea
                className="form-textarea"
                rows={2}
                placeholder="Describe the discrepancy and reference evidence digest..."
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-destructive btn-sm"
              disabled={busy || moneyLocked || !permissions.canInitiateDispute}
              onClick={handleDisputeSubmit}
            >
              Submit Dispute
            </button>
          </div>
        )}

        {/* 4. Resolved Allocations */}
        <div
          style={{
            padding: '12px',
            borderRadius: '10px',
            border: '1px solid var(--border, rgba(255,255,255,0.12))',
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: '8px' }}>Resolved Allocations</div>
          {shownAllocation ? (
            <div style={{ fontSize: '13px', lineHeight: 1.6 }}>
              <div>
                Outcome: <strong>{shownAllocation.outcomeKind}</strong>
              </div>
              <div>
                Seller Payout: <strong>{formatStroops(shownAllocation.sellerAmountStroops)}</strong>
              </div>
              <div>
                Buyer Refund: <strong>{formatStroops(shownAllocation.buyerAmountStroops)}</strong>
              </div>
              <div>
                Fixed Fee: <strong>{formatStroops(shownAllocation.fixedFeeStroops)}</strong>
              </div>
              <div>
                Digest: <code>{shownAllocation.resolutionDigest}</code>
              </div>
            </div>
          ) : (
            <div>
              <div className="two-col" style={{ gap: '10px', marginBottom: '10px' }}>
                <div className="form-group">
                  <label className="form-label">Seller Payout (stroops)</label>
                  <input
                    type="text"
                    className="form-input"
                    value={sellerAllocInput}
                    onChange={(e) => setSellerAllocInput(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">Buyer Refund (stroops)</label>
                  <input
                    type="text"
                    className="form-input"
                    value={buyerAllocInput}
                    onChange={(e) => setBuyerAllocInput(e.target.value)}
                  />
                </div>
              </div>
              {!allocationValidation.valid && (
                <div className="inline-alert warning" style={{ marginBottom: '10px' }}>
                  {allocationValidation.error}
                </div>
              )}
              {onResolveDispute && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy || moneyLocked || !allocationValidation.valid}
                    onClick={() => handleResolverAllocate('Fulfilled')}
                  >
                    Execute Split / Fulfilled
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy || moneyLocked || !allocationValidation.valid}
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
