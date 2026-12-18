/**
 * CommitmentWithGuidance.example.tsx
 *
 * Example integration showing how to use StuckPaymentGuidance and EscalationRemedy
 * components in a commitment list or detail view.
 *
 * This file demonstrates the recommended integration pattern. Copy and adapt for your use case.
 */

import React, { useState } from 'react';
import StuckPaymentGuidance, { type CommitmentWithAssessment } from './StuckPaymentGuidance';
import EscalationRemedy from './EscalationRemedy';

/**
 * Example: Display a commitment row with stuck payment guidance.
 * Shows compact badge in the list row.
 */
export function CommitmentRowWithGuidance({
  commitment,
  onViewDetails,
}: {
  commitment: CommitmentWithAssessment;
  onViewDetails: (id: string) => void;
}) {
  const [showEscalation, setShowEscalation] = useState(false);

  return (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '16px',
          borderBottom: '1px solid #e5e7eb',
        }}
      >
        <div>
          <div style={{ fontWeight: '700', marginBottom: '4px' }}>
            Commitment #{commitment.id}
          </div>
          <div style={{ fontSize: '12px', color: '#6b7280' }}>
            Due: {new Date(commitment.dueAt * 1000).toLocaleDateString()}
          </div>
        </div>

        {/* Compact guidance badge */}
        <StuckPaymentGuidance
          commitment={commitment}
          onEscalateRefund={() => setShowEscalation(true)}
          onEscalateDispute={() => setShowEscalation(true)}
          onViewDetails={() => onViewDetails(commitment.id)}
          compact={true}
        />
      </div>

      {/* Escalation modal */}
      {showEscalation && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowEscalation(false);
          }}
        >
          <div style={{ maxWidth: '600px', width: '90vw' }}>
            <EscalationRemedy
              pactId={commitment.id}
              onSelectRemedy={(remedy, reasoning) => {
                console.log(`Escalating with ${remedy}: ${reasoning}`);
                // TODO: Call your API to submit the escalation
                // await api.escalate(commitment.id, remedy, reasoning);
                setShowEscalation(false);
              }}
              onCancel={() => setShowEscalation(false)}
            />
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Example: Display full guidance in a commitment detail view.
 * Shows the complete card with all options.
 */
export function CommitmentDetailWithGuidance({
  commitment,
  onClose,
}: {
  commitment: CommitmentWithAssessment;
  onClose: () => void;
}) {
  const [showEscalation, setShowEscalation] = useState(false);

  return (
    <div style={{ maxWidth: '800px', margin: '0 auto', padding: '20px' }}>
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '24px',
        }}
      >
        <h1 style={{ margin: 0, fontSize: '24px', fontWeight: '800' }}>
          Commitment #{commitment.id}
        </h1>
        <button
          onClick={onClose}
          style={{
            background: 'transparent',
            border: 'none',
            fontSize: '24px',
            cursor: 'pointer',
          }}
        >
          ×
        </button>
      </div>

      {/* Basic info */}
      <div
        style={{
          background: '#f9fafb',
          border: '1px solid #e5e7eb',
          borderRadius: '12px',
          padding: '16px',
          marginBottom: '20px',
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
          <div>
            <div style={{ fontSize: '12px', color: '#6b7280', fontWeight: '600' }}>Issuer</div>
            <div style={{ fontSize: '14px', fontFamily: 'monospace' }}>{commitment.issuer}</div>
          </div>
          <div>
            <div style={{ fontSize: '12px', color: '#6b7280', fontWeight: '600' }}>
              Counterparty
            </div>
            <div style={{ fontSize: '14px', fontFamily: 'monospace' }}>
              {commitment.counterparty}
            </div>
          </div>
          <div>
            <div style={{ fontSize: '12px', color: '#6b7280', fontWeight: '600' }}>Due At</div>
            <div style={{ fontSize: '14px' }}>
              {new Date(commitment.dueAt * 1000).toLocaleString()}
            </div>
          </div>
          <div>
            <div style={{ fontSize: '12px', color: '#6b7280', fontWeight: '600' }}>Status</div>
            <div style={{ fontSize: '14px' }}>{commitment.status}</div>
          </div>
        </div>
      </div>

      {/* Full guidance card */}
      <StuckPaymentGuidance
        commitment={commitment}
        onEscalateRefund={() => setShowEscalation(true)}
        onEscalateDispute={() => setShowEscalation(true)}
        onViewDetails={() => {}} // Already viewing details
        compact={false}
      />

      {/* Escalation modal */}
      {showEscalation && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowEscalation(false);
          }}
        >
          <div style={{ maxWidth: '600px', width: '90vw' }}>
            <EscalationRemedy
              pactId={commitment.id}
              onSelectRemedy={(remedy, reasoning) => {
                console.log(`Escalating with ${remedy}: ${reasoning}`);
                // TODO: Call your API
                setShowEscalation(false);
              }}
              onCancel={() => setShowEscalation(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Example: List of commitments with guidance.
 * Shows how to integrate with existing list components.
 */
export function CommitmentListWithGuidance({
  commitments,
  onSelectCommitment,
}: {
  commitments: CommitmentWithAssessment[];
  onSelectCommitment: (id: string) => void;
}) {
  return (
    <div style={{ background: '#ffffff', border: '1px solid #e5e7eb', borderRadius: '12px' }}>
      <div style={{ padding: '16px', borderBottom: '1px solid #e5e7eb' }}>
        <h2 style={{ margin: 0, fontSize: '16px', fontWeight: '800' }}>Your Commitments</h2>
        <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: '#6b7280' }}>
          {commitments.length} total • {commitments.filter((c) => c.escalationEligibility === 'eligible').length} eligible for escalation
        </p>
      </div>

      {commitments.length === 0 ? (
        <div style={{ padding: '32px', textAlign: 'center', color: '#9ca3af' }}>
          No commitments found
        </div>
      ) : (
        commitments.map((commitment) => (
          <CommitmentRowWithGuidance
            key={commitment.id}
            commitment={commitment}
            onViewDetails={onSelectCommitment}
          />
        ))
      )}
    </div>
  );
}

/**
 * Example data: 5 test commitments demonstrating different states.
 * Use these to test the integration.
 */
export const EXAMPLE_COMMITMENTS: CommitmentWithAssessment[] = [
  {
    id: 'pact-eligible',
    issuer: 'GSELLER123',
    counterparty: 'GBUYER456',
    dueAt: Math.floor(Date.now() / 1000) - 86400,
    status: 'Pending',
    userRole: 'buyer',
    escalationEligibility: 'eligible',
    overdueSeconds: 86400,
  },
  {
    id: 'pact-frozen',
    issuer: 'GSELLER789',
    counterparty: 'GBUYER456',
    dueAt: Math.floor(Date.now() / 1000) - 172800,
    status: 'Pending',
    userRole: 'buyer',
    escalationEligibility: 'frozen',
    overdueSeconds: 172800,
  },
  {
    id: 'pact-on-track',
    issuer: 'GSELLER111',
    counterparty: 'GBUYER456',
    dueAt: Math.floor(Date.now() / 1000) + 86400,
    status: 'Pending',
    userRole: 'buyer',
    escalationEligibility: 'not_due',
    overdueSeconds: 0,
  },
  {
    id: 'pact-approved',
    issuer: 'GSELLER222',
    counterparty: 'GBUYER456',
    dueAt: Math.floor(Date.now() / 1000) - 86400,
    status: 'Fulfilled',
    userRole: 'buyer',
    escalationEligibility: 'delivered',
  },
  {
    id: 'pact-settled',
    issuer: 'GSELLER333',
    counterparty: 'GBUYER456',
    dueAt: Math.floor(Date.now() / 1000) - 259200,
    status: 'Fulfilled',
    userRole: 'buyer',
    escalationEligibility: 'settled',
  },
];

/**
 * Demo: Use this component to preview the integration.
 */
export function StuckPaymentGuidanceDemo() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedCommitment = EXAMPLE_COMMITMENTS.find((c) => c.id === selectedId);

  return (
    <div style={{ padding: '20px' }}>
      <h1>Stuck Payment Guidance Demo</h1>

      {selectedCommitment ? (
        <CommitmentDetailWithGuidance
          commitment={selectedCommitment}
          onClose={() => setSelectedId(null)}
        />
      ) : (
        <CommitmentListWithGuidance
          commitments={EXAMPLE_COMMITMENTS}
          onSelectCommitment={setSelectedId}
        />
      )}
    </div>
  );
}

export default StuckPaymentGuidanceDemo;
