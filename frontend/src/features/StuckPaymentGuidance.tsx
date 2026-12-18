/**
 * StuckPaymentGuidance Component
 * 
 * Displays contextual guidance when a commitment payment is stuck, unresolvedbefore the
 * deadline, or eligible for escalation (refund/dispute). Guides users toward recovery actions
 * based on settlement eligibility.
 * 
 * This component consumes settlement module types (DeadlineAssessment, EscalationEligibility)
 * to render accurate, actionable UI without color-only status indicators.
 */

import React, { useMemo } from 'react';
import {
  AlertCircle,
  CheckCircle,
  Clock,
  Zap,
  HelpCircle,
  ArrowRight,
  AlertTriangle,
  Lock,
  TrendingDown,
} from 'lucide-react';

/** Represents a commitment with settlement metadata needed for escalation assessment. */
export interface CommitmentWithAssessment {
  id: string;
  issuer: string;
  counterparty: string;
  dueAt: number;
  status: 'Pending' | 'Fulfilled' | 'Late' | 'Breached' | 'Disputed';
  /** Milliseconds since epoch; determines if deadline has passed */
  now?: number;
  /** Buyer or seller role relative to current user */
  userRole?: 'buyer' | 'seller' | 'other';
  /** Settlement eligibility state derived from deadline and delivery status */
  escalationEligibility?:
    | 'not_due'
    | 'eligible'
    | 'delivered'
    | 'not_funded'
    | 'settled'
    | 'frozen'
    | 'invalid_due_time';
  /** Seconds overdue; 0 if not yet due */
  overdueSeconds?: number;
  /** Deadline (dueAt + grace) in seconds; determines when escalation is allowed */
  escalationDeadlineAt?: number;
}

interface StuckPaymentGuidanceProps {
  commitment: CommitmentWithAssessment;
  onEscalateRefund?: () => void;
  onEscalateDispute?: () => void;
  onViewDetails?: () => void;
  compact?: boolean;
}

/**
 * Returns localized, actionable help text based on escalation eligibility.
 * Does not use color alone to communicate status.
 */
function getGuidanceMessage(
  commitment: CommitmentWithAssessment,
): {
  headline: string;
  body: string;
  primaryAction: string;
  helpUrl: string;
} {
  const { escalationEligibility, dueAt, now = Math.floor(Date.now() / 1000) } = commitment;

  switch (escalationEligibility) {
    case 'eligible':
      return {
        headline: 'Payment is stuck and eligible for escalation',
        body: `The deadline has passed and no delivery has been approved. You can now refund or escalate this commitment for review. The escrow is held until resolution.`,
        primaryAction: 'View escalation options',
        helpUrl: '/help/stuck-payment-escalation',
      };

    case 'not_due':
      const secondsUntilDue = dueAt - now;
      const daysUntilDue = Math.ceil(secondsUntilDue / 86400);
      return {
        headline: `Payment is on track (due in ${daysUntilDue} day${daysUntilDue !== 1 ? 's' : ''})`,
        body: `Delivery is still being awaited or reviewed. No action is needed yet. If the deadline passes without an approved delivery, you will be able to escalate.`,
        primaryAction: 'View details',
        helpUrl: '/help/commitment-timeline',
      };

    case 'delivered':
      return {
        headline: 'Payment is complete',
        body: `The delivery has been approved and accepted. The payment commitment is settled. No further action is needed.`,
        primaryAction: 'View history',
        helpUrl: '/help/commitment-approved',
      };

    case 'not_funded':
      return {
        headline: 'Payment is not yet funded',
        body: `The escrow has not been funded yet. Once funding is received, the seller can deliver and you can approve or escalate.`,
        primaryAction: 'View funding status',
        helpUrl: '/help/escrow-funding',
      };

    case 'settled':
      return {
        headline: 'Payment is settled',
        body: `This commitment has been closed, refunded, or cancelled. No further escalation is possible.`,
        primaryAction: 'View details',
        helpUrl: '/help/settled-commitments',
      };

    case 'frozen':
      return {
        headline: 'Dispute is in progress',
        body: `A dispute has been opened on this commitment and is frozen pending resolution. You cannot escalate until the dispute is resolved.`,
        primaryAction: 'View dispute status',
        helpUrl: '/help/dispute-resolution',
      };

    case 'invalid_due_time':
      return {
        headline: 'Commitment timeline is invalid',
        body: `The commitment has an invalid due date. Contact support for assistance.`,
        primaryAction: 'Contact support',
        helpUrl: '/help/support',
      };

    default:
      return {
        headline: 'Payment status',
        body: `Check the commitment details for current status and available actions.`,
        primaryAction: 'View details',
        helpUrl: '/help/commitments',
      };
  }
}

/**
 * Returns a human-readable status indicator label (not just color).
 */
function getStatusLabel(commitment: CommitmentWithAssessment): string {
  const { status, escalationEligibility } = commitment;

  if (escalationEligibility === 'eligible') {
    return 'Stuck — Escalation available';
  }
  if (escalationEligibility === 'frozen') {
    return 'Dispute in progress';
  }
  if (escalationEligibility === 'delivered') {
    return 'Approved';
  }
  if (escalationEligibility === 'not_funded') {
    return 'Awaiting funding';
  }
  if (escalationEligibility === 'settled') {
    return 'Settled';
  }
  if (escalationEligibility === 'not_due') {
    return 'On track — Pending';
  }
  if (escalationEligibility === 'invalid_due_time') {
    return 'Timeline invalid';
  }

  switch (status) {
    case 'Fulfilled':
      return 'Fulfilled';
    case 'Late':
      return 'Late (Fulfilled after deadline)';
    case 'Breached':
      return 'Breached (Failed)';
    case 'Disputed':
      return 'Disputed';
    case 'Pending':
      return 'Pending';
    default:
      return 'Unknown';
  }
}

/**
 * Returns the appropriate icon based on escalation eligibility.
 */
function getStatusIcon(commitment: CommitmentWithAssessment): React.ReactNode {
  const { escalationEligibility, status } = commitment;

  if (escalationEligibility === 'eligible') {
    return <AlertTriangle size={20} style={{ color: '#dc2626' }} />;
  }
  if (escalationEligibility === 'frozen') {
    return <Lock size={20} style={{ color: '#9333ea' }} />;
  }
  if (escalationEligibility === 'delivered' || status === 'Fulfilled') {
    return <CheckCircle size={20} style={{ color: '#16a34a' }} />;
  }
  if (status === 'Late') {
    return <Clock size={20} style={{ color: '#f59e0b' }} />;
  }
  if (status === 'Breached') {
    return <TrendingDown size={20} style={{ color: '#ef4444' }} />;
  }

  return <AlertCircle size={20} style={{ color: '#6b7280' }} />;
}

export const StuckPaymentGuidance: React.FC<StuckPaymentGuidanceProps> = ({
  commitment,
  onEscalateRefund,
  onEscalateDispute,
  onViewDetails,
  compact = false,
}) => {
  const guidance = useMemo(() => getGuidanceMessage(commitment), [commitment]);
  const statusLabel = useMemo(() => getStatusLabel(commitment), [commitment]);
  const icon = useMemo(() => getStatusIcon(commitment), [commitment]);

  const isEligibleForEscalation = commitment.escalationEligibility === 'eligible';
  const isBuyerRole = commitment.userRole === 'buyer';

  if (compact) {
    // Compact inline badge for lists
    return (
      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '8px',
          padding: '6px 14px',
          borderRadius: '100px',
          fontSize: '12px',
          fontWeight: '700',
          border: '1.5px solid',
          backgroundColor:
            isEligibleForEscalation && isBuyerRole
              ? '#fee2e2' // Red for buyer with stuck payment
              : commitment.status === 'Fulfilled'
                ? '#dcfce7'
                : commitment.status === 'Late'
                  ? '#fef3c7'
                  : '#f1f5f9',
          borderColor:
            isEligibleForEscalation && isBuyerRole
              ? '#fecdd3'
              : commitment.status === 'Fulfilled'
                ? '#bbf7d0'
                : commitment.status === 'Late'
                  ? '#fde68a'
                  : '#e2e8f0',
          color:
            isEligibleForEscalation && isBuyerRole
              ? '#be123c'
              : commitment.status === 'Fulfilled'
                ? '#15803d'
                : commitment.status === 'Late'
                  ? '#b45309'
                  : '#475569',
        }}
      >
        {icon}
        {statusLabel}
      </div>
    );
  }

  // Full guidance card
  return (
    <div
      style={{
        background: '#ffffff',
        border: '1.5px solid #e2e8f0',
        borderRadius: '16px',
        padding: '20px 24px',
        marginBottom: '16px',
      }}
    >
      {/* Header with status */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: '12px',
          marginBottom: '14px',
        }}
      >
        <div style={{ marginTop: '2px' }}>{icon}</div>
        <div style={{ flex: 1 }}>
          <h3
            style={{
              margin: '0 0 4px 0',
              fontSize: '15px',
              fontWeight: '800',
              color: '#1e293b',
            }}
          >
            {guidance.headline}
          </h3>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '12px',
              color: '#64748b',
              fontWeight: '500',
            }}
          >
            <span
              style={{
                display: 'inline-block',
                width: '4px',
                height: '4px',
                borderRadius: '50%',
                background: '#cbd5e1',
              }}
            />
            {statusLabel}
            {commitment.overdueSeconds && commitment.overdueSeconds > 0 && (
              <>
                <span
                  style={{
                    display: 'inline-block',
                    width: '4px',
                    height: '4px',
                    borderRadius: '50%',
                    background: '#cbd5e1',
                  }}
                />
                <span>
                  {Math.floor(commitment.overdueSeconds / 86400)} day
                  {Math.floor(commitment.overdueSeconds / 86400) !== 1 ? 's' : ''} overdue
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Body text */}
      <p
        style={{
          margin: '0 0 16px 0',
          fontSize: '14px',
          lineHeight: '1.6',
          color: '#475569',
        }}
      >
        {guidance.body}
      </p>

      {/* Action buttons — buyer-specific for escalation */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          flexWrap: 'wrap',
        }}
      >
        {isEligibleForEscalation && isBuyerRole && (
          <>
            <button
              onClick={onEscalateRefund}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 16px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: '700',
                border: 'none',
                background: '#16a34a',
                color: '#ffffff',
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLButtonElement).style.background = '#15803d';
                (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(-1px)';
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLButtonElement).style.background = '#16a34a';
                (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(0)';
              }}
            >
              <Zap size={14} />
              Request Refund
            </button>

            <button
              onClick={onEscalateDispute}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 16px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: '700',
                border: '1.5px solid #dc2626',
                background: '#fff1f2',
                color: '#be123c',
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLButtonElement).style.background = '#fee2e2';
                (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(-1px)';
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLButtonElement).style.background = '#fff1f2';
                (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(0)';
              }}
            >
              <AlertCircle size={14} />
              Escalate Dispute
            </button>
          </>
        )}

        <button
          onClick={onViewDetails}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '8px 16px',
            borderRadius: '8px',
            fontSize: '13px',
            fontWeight: '700',
            border: '1.5px solid #cbd5e1',
            background: '#f8fafc',
            color: '#475569',
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLButtonElement).style.borderColor = '#94a3b8';
            (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(-1px)';
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLButtonElement).style.borderColor = '#cbd5e1';
            (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(0)';
          }}
        >
          <ArrowRight size={14} />
          Details
        </button>

        <a
          href={guidance.helpUrl}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            padding: '8px 14px',
            fontSize: '13px',
            fontWeight: '600',
            color: '#6366f1',
            textDecoration: 'none',
            transition: 'color 0.15s ease',
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLAnchorElement).style.color = '#4f46e5';
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLAnchorElement).style.color = '#6366f1';
          }}
        >
          <HelpCircle size={14} />
          Learn more
        </a>
      </div>
    </div>
  );
};

export default StuckPaymentGuidance;
