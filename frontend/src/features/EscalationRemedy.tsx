/**
 * EscalationRemedy Component
 *
 * Provides a guided selector for the buyer to choose between refund or dispute
 * when a payment is stuck. Explains the implications of each remedy and captures
 * the buyer's reasoning before submission.
 *
 * Remedies are defined by the settlement policy; this component presents them
 * as distinct choices with clear consequences.
 */

import React, { useState } from 'react';
import { Zap, AlertCircle, Check, ArrowLeft, ArrowRight, Clock, MessageSquare } from 'lucide-react';

export type RemedyType = 'refund' | 'dispute';

export interface EscalationRemedy {
  type: RemedyType;
  label: string;
  headline: string;
  description: string;
  implications: string[];
  timeline: string;
  recommended?: boolean;
}

export const AVAILABLE_REMEDIES: Record<RemedyType, EscalationRemedy> = {
  refund: {
    type: 'refund',
    label: 'Request Refund',
    headline: 'Full Refund',
    description:
      'Request an immediate refund of the escrowed amount. The seller agrees to forfeit the payment.',
    implications: [
      'The escrowed funds are released back to you',
      'The commitment is marked as refunded in your history',
      'The seller cannot resubmit after refund is accepted',
      'No further negotiation on this commitment',
    ],
    timeline: 'Settles within 24 hours once accepted',
    recommended: true,
  },
  dispute: {
    type: 'dispute',
    label: 'Escalate to Dispute',
    headline: 'Third-Party Review',
    description:
      'Escalate to a neutral dispute review. An arbiter will assess the terms and delivery evidence.',
    implications: [
      'A dispute record is created and frozen',
      'An arbiter reviews evidence from both parties',
      'The outcome determines refund, partial payment, or fulfillment',
      'Takes longer but can result in partial remedies',
    ],
    timeline: 'Review typically completes in 5-7 days',
  },
};

interface EscalationRemedyProps {
  pactId: string;
  onSelectRemedy: (remedy: RemedyType, reasoning: string) => void | Promise<void>;
  onCancel: () => void;
  availableRemedies?: RemedyType[];
}

interface RemedyCardProps {
  remedy: EscalationRemedy;
  isSelected: boolean;
  onSelect: () => void;
}

const RemedyCard: React.FC<RemedyCardProps> = ({ remedy, isSelected, onSelect }) => {
  const isRefund = remedy.type === 'refund';

  return (
    <button
      onClick={onSelect}
      style={{
        display: 'block',
        width: '100%',
        background: isSelected ? (isRefund ? '#ecfdf5' : '#f3f4f6') : '#ffffff',
        border: isSelected
          ? isRefund
            ? '2px solid #16a34a'
            : '2px solid #374151'
          : '1.5px solid #e5e7eb',
        borderRadius: '12px',
        padding: '20px',
        textAlign: 'left',
        cursor: 'pointer',
        transition: 'all 0.2s ease',
      }}
      onMouseEnter={(e) => {
        if (!isSelected) {
          (e.currentTarget as HTMLButtonElement).style.borderColor = '#d1d5db';
          (e.currentTarget as HTMLButtonElement).style.boxShadow = '0 4px 12px rgba(0,0,0,0.08)';
        }
      }}
      onMouseLeave={(e) => {
        if (!isSelected) {
          (e.currentTarget as HTMLButtonElement).style.borderColor = '#e5e7eb';
          (e.currentTarget as HTMLButtonElement).style.boxShadow = 'none';
        }
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: '16px',
        }}
      >
        {/* Selection indicator */}
        <div
          style={{
            width: '24px',
            height: '24px',
            borderRadius: '50%',
            border: isSelected
              ? isRefund
                ? '2px solid #16a34a'
                : '2px solid #374151'
              : '2px solid #d1d5db',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            marginTop: '2px',
            background: isSelected ? (isRefund ? '#16a34a' : '#374151') : 'transparent',
            transition: 'all 0.2s ease',
          }}
        >
          {isSelected && <Check size={16} style={{ color: '#ffffff' }} />}
        </div>

        {/* Content */}
        <div style={{ flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
            <h3
              style={{
                fontSize: '16px',
                fontWeight: '800',
                color: '#1f2937',
                margin: 0,
              }}
            >
              {remedy.headline}
            </h3>
            {remedy.recommended && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '3px 8px',
                  borderRadius: '4px',
                  background: '#dcfce7',
                  color: '#15803d',
                  fontSize: '11px',
                  fontWeight: '700',
                  border: '1px solid #bbf7d0',
                }}
              >
                ✓ Recommended
              </span>
            )}
          </div>

          <p
            style={{
              fontSize: '14px',
              color: '#6b7280',
              margin: '0 0 12px 0',
              lineHeight: '1.5',
            }}
          >
            {remedy.description}
          </p>

          {/* Implications */}
          <div style={{ marginBottom: '12px' }}>
            <div
              style={{
                fontSize: '12px',
                fontWeight: '700',
                color: '#374151',
                marginBottom: '6px',
              }}
            >
              What happens:
            </div>
            <ul
              style={{
                margin: 0,
                paddingLeft: '20px',
                listStyle: 'none',
              }}
            >
              {remedy.implications.map((implication, idx) => (
                <li
                  key={idx}
                  style={{
                    fontSize: '13px',
                    color: '#6b7280',
                    lineHeight: '1.5',
                    marginBottom: '4px',
                    paddingLeft: '0',
                    position: 'relative',
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      left: '-16px',
                      top: '0',
                      color: '#d1d5db',
                    }}
                  >
                    •
                  </span>
                  {implication}
                </li>
              ))}
            </ul>
          </div>

          {/* Timeline */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '12px',
              color: '#6b7280',
              fontWeight: '500',
            }}
          >
            <Clock size={14} />
            {remedy.timeline}
          </div>
        </div>
      </div>
    </button>
  );
};

export const EscalationRemedy: React.FC<EscalationRemedyProps> = ({
  onSelectRemedy,
  onCancel,
  availableRemedies = ['refund', 'dispute'],
}) => {
  const [selectedRemedy, setSelectedRemedy] = useState<RemedyType | null>(null);
  const [reasoning, setReasoning] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);

  const selectedRemedyData = selectedRemedy ? AVAILABLE_REMEDIES[selectedRemedy] : null;

  const handleNext = () => {
    if (selectedRemedy) {
      setShowConfirmation(true);
    }
  };

  const handleSubmit = async () => {
    if (!selectedRemedy) return;

    setIsSubmitting(true);
    try {
      // Allow parent to handle async submission
      await onSelectRemedy(selectedRemedy, reasoning);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleBack = () => {
    setShowConfirmation(false);
  };

  if (showConfirmation && selectedRemedyData) {
    // Confirmation screen
    return (
      <div
        style={{
          background: '#ffffff',
          border: '1.5px solid #e5e7eb',
          borderRadius: '16px',
          padding: '28px',
          maxWidth: '600px',
          margin: '0 auto',
        }}
      >
        <h2
          style={{
            fontSize: '20px',
            fontWeight: '800',
            color: '#1f2937',
            margin: '0 0 16px 0',
          }}
        >
          Confirm Escalation
        </h2>

        {/* Selected remedy summary */}
        <div
          style={{
            background: '#f9fafb',
            border: '1px solid #e5e7eb',
            borderRadius: '12px',
            padding: '16px',
            marginBottom: '20px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
              marginBottom: '12px',
            }}
          >
            {selectedRemedy === 'refund' ? (
              <Zap size={18} style={{ color: '#16a34a' }} />
            ) : (
              <AlertCircle size={18} style={{ color: '#374151' }} />
            )}
            <div>
              <div style={{ fontSize: '12px', color: '#6b7280', fontWeight: '600' }}>
                Selected Remedy
              </div>
              <div
                style={{
                  fontSize: '15px',
                  fontWeight: '700',
                  color: '#1f2937',
                }}
              >
                {selectedRemedyData.headline}
              </div>
            </div>
          </div>

          <p
            style={{
              fontSize: '13px',
              color: '#6b7280',
              margin: '0',
              lineHeight: '1.5',
            }}
          >
            {selectedRemedyData.description}
          </p>
        </div>

        {/* Key implications checklist */}
        <div style={{ marginBottom: '24px' }}>
          <div
            style={{
              fontSize: '12px',
              fontWeight: '700',
              color: '#374151',
              marginBottom: '10px',
            }}
          >
            Key implications:
          </div>
          {selectedRemedyData.implications.slice(0, 2).map((implication, idx) => (
            <div
              key={idx}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '13px',
                color: '#6b7280',
                marginBottom: '6px',
              }}
            >
              <Check size={16} style={{ color: '#6b7280', flexShrink: 0 }} />
              {implication}
            </div>
          ))}
        </div>

        {/* Reasoning input */}
        <div style={{ marginBottom: '20px' }}>
          <label
            style={{
              display: 'block',
              fontSize: '13px',
              fontWeight: '700',
              color: '#374151',
              marginBottom: '8px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <MessageSquare size={14} />
              Optional: Explain your reasoning (visible in dispute record)
            </div>
          </label>
          <textarea
            value={reasoning}
            onChange={(e) => setReasoning(e.target.value)}
            placeholder="Describe why you're escalating (e.g., seller missed deadline, delivery not approved, etc.)"
            style={{
              width: '100%',
              minHeight: '100px',
              padding: '12px',
              borderRadius: '8px',
              border: '1px solid #e5e7eb',
              fontSize: '13px',
              fontFamily: 'inherit',
              color: '#1f2937',
              boxSizing: 'border-box',
              fontWeight: '500',
              lineHeight: '1.5',
              resize: 'vertical',
            }}
          />
          <div
            style={{
              fontSize: '11px',
              color: '#9ca3af',
              marginTop: '6px',
            }}
          >
            {reasoning.length} / 500 characters
          </div>
        </div>

        {/* Warning for disputes */}
        {selectedRemedy === 'dispute' && (
          <div
            style={{
              background: '#fef3c7',
              border: '1px solid #fde68a',
              borderRadius: '8px',
              padding: '12px',
              marginBottom: '20px',
              display: 'flex',
              gap: '10px',
              fontSize: '13px',
              color: '#78350f',
            }}
          >
            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
            <div>
              <div style={{ fontWeight: '700', marginBottom: '4px' }}>Dispute Takes Time</div>
              <div>
                Your funds remain escrowed during review (5-7 days). Both parties can submit
                evidence.
              </div>
            </div>
          </div>
        )}

        {/* Action buttons */}
        <div
          style={{
            display: 'flex',
            gap: '12px',
            justifyContent: 'flex-end',
          }}
        >
          <button
            onClick={handleBack}
            disabled={isSubmitting}
            style={{
              padding: '10px 20px',
              borderRadius: '8px',
              fontSize: '13px',
              fontWeight: '700',
              border: '1.5px solid #d1d5db',
              background: '#f9fafb',
              color: '#374151',
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
              opacity: isSubmitting ? 0.5 : 1,
              transition: 'all 0.15s ease',
            }}
            onMouseEnter={(e) => {
              if (!isSubmitting) {
                (e.currentTarget as HTMLButtonElement).style.background = '#f3f4f6';
              }
            }}
            onMouseLeave={(e) => {
              if (!isSubmitting) {
                (e.currentTarget as HTMLButtonElement).style.background = '#f9fafb';
              }
            }}
          >
            <ArrowLeft size={14} style={{ display: 'inline', marginRight: '6px' }} />
            Back
          </button>

          <button
            onClick={handleSubmit}
            disabled={isSubmitting}
            style={{
              padding: '10px 24px',
              borderRadius: '8px',
              fontSize: '13px',
              fontWeight: '700',
              border: 'none',
              background: selectedRemedy === 'refund' ? '#16a34a' : '#374151',
              color: '#ffffff',
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
              opacity: isSubmitting ? 0.7 : 1,
              transition: 'all 0.15s ease',
            }}
            onMouseEnter={(e) => {
              if (!isSubmitting) {
                (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(-1px)';
                (e.currentTarget as HTMLButtonElement).style.boxShadow =
                  '0 4px 12px rgba(0,0,0,0.15)';
              }
            }}
            onMouseLeave={(e) => {
              if (!isSubmitting) {
                (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(0)';
                (e.currentTarget as HTMLButtonElement).style.boxShadow = 'none';
              }
            }}
          >
            {isSubmitting ? (
              <>
                <span
                  style={{
                    display: 'inline-block',
                    marginRight: '6px',
                    animation: 'spin 1s linear infinite',
                  }}
                >
                  ⏳
                </span>
                Submitting…
              </>
            ) : (
              <>
                <Check size={14} style={{ display: 'inline', marginRight: '6px' }} />
                Confirm {selectedRemedyData.label}
              </>
            )}
          </button>
        </div>
      </div>
    );
  }

  // Selection screen
  return (
    <div
      style={{
        background: '#ffffff',
        border: '1.5px solid #e5e7eb',
        borderRadius: '16px',
        padding: '28px',
        maxWidth: '700px',
        margin: '0 auto',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '24px',
        }}
      >
        <h2
          style={{
            fontSize: '20px',
            fontWeight: '800',
            color: '#1f2937',
            margin: 0,
          }}
        >
          How would you like to proceed?
        </h2>
        <button
          onClick={onCancel}
          style={{
            background: 'transparent',
            border: 'none',
            fontSize: '24px',
            cursor: 'pointer',
            color: '#9ca3af',
            padding: '0',
            width: '32px',
            height: '32px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          ×
        </button>
      </div>

      <p
        style={{
          fontSize: '14px',
          color: '#6b7280',
          marginBottom: '20px',
          lineHeight: '1.6',
        }}
      >
        Choose a remedy to resolve this stuck commitment. Each option has different implications and
        timelines.
      </p>

      {/* Remedy cards */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          marginBottom: '24px',
        }}
      >
        {availableRemedies.map((remedyType) => (
          <RemedyCard
            key={remedyType}
            remedy={AVAILABLE_REMEDIES[remedyType]}
            isSelected={selectedRemedy === remedyType}
            onSelect={() => setSelectedRemedy(remedyType)}
          />
        ))}
      </div>

      {/* Action buttons */}
      <div
        style={{
          display: 'flex',
          gap: '12px',
          justifyContent: 'flex-end',
        }}
      >
        <button
          onClick={onCancel}
          style={{
            padding: '10px 20px',
            borderRadius: '8px',
            fontSize: '13px',
            fontWeight: '700',
            border: '1.5px solid #d1d5db',
            background: '#f9fafb',
            color: '#374151',
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = '#f3f4f6';
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = '#f9fafb';
          }}
        >
          Cancel
        </button>

        <button
          onClick={handleNext}
          disabled={!selectedRemedy}
          style={{
            padding: '10px 24px',
            borderRadius: '8px',
            fontSize: '13px',
            fontWeight: '700',
            border: 'none',
            background: selectedRemedy ? '#6366f1' : '#d1d5db',
            color: '#ffffff',
            cursor: selectedRemedy ? 'pointer' : 'not-allowed',
            transition: 'all 0.15s ease',
          }}
          onMouseEnter={(e) => {
            if (selectedRemedy) {
              (e.currentTarget as HTMLButtonElement).style.background = '#4f46e5';
              (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(-1px)';
            }
          }}
          onMouseLeave={(e) => {
            if (selectedRemedy) {
              (e.currentTarget as HTMLButtonElement).style.background = '#6366f1';
              (e.currentTarget as HTMLButtonElement).style.transform = 'translateY(0)';
            }
          }}
        >
          Continue
          <ArrowRight size={14} style={{ display: 'inline', marginLeft: '6px' }} />
        </button>
      </div>
    </div>
  );
};

export default EscalationRemedy;
