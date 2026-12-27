/**
 * Stellar Clear transaction review page (issue #349).
 *
 * Renders the structured {@link TransactionWarningReport} produced by the
 * warning engine consistently: every warning shows its severity (as text, never
 * colour alone), headline, explanation, and source of truth. The page is
 * presentational only — it never signs, submits, blocks, or guarantees safety.
 *
 * @see docs/stellar-clear-product-plan.md
 */

import React from 'react';
import {
  type ReviewWarning,
  type TransactionWarningReport,
  type WarningSeverity,
} from '../../lib/wallet-adapters/transaction-warnings';

const SEVERITY_LABEL: Readonly<Record<WarningSeverity, string>> = Object.freeze({
  critical: 'Critical',
  warning: 'Warning',
  info: 'Information',
});

const SEVERITY_STYLE: Readonly<
  Record<WarningSeverity, { border: string; badgeBg: string; badgeFg: string }>
> = Object.freeze({
  critical: { border: '#dc2626', badgeBg: '#fee2e2', badgeFg: '#991b1b' },
  warning: { border: '#d97706', badgeBg: '#fef3c7', badgeFg: '#92400e' },
  info: { border: '#0284c7', badgeBg: '#e0f2fe', badgeFg: '#075985' },
});

export interface TransactionReviewPageProps {
  report: TransactionWarningReport;
  /** Optional human-readable summary of the transaction being reviewed. */
  summary?: string;
  /** Optional network passphrase the transaction was prepared for. */
  networkPassphrase?: string;
}

const WarningCard: React.FC<{ warning: ReviewWarning }> = ({ warning }) => {
  const style = SEVERITY_STYLE[warning.severity];
  return (
    <li
      data-testid={`warning-${warning.id}`}
      data-warning-id={warning.id}
      data-severity={warning.severity}
      style={{
        listStyle: 'none',
        borderLeft: `4px solid ${style.border}`,
        border: '1px solid #e2e8f0',
        borderLeftWidth: '4px',
        borderRadius: '12px',
        padding: '14px 16px',
        marginBottom: '10px',
        background: '#ffffff',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
        <span
          style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: '100px',
            fontSize: '11px',
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            background: style.badgeBg,
            color: style.badgeFg,
          }}
        >
          {SEVERITY_LABEL[warning.severity]}
        </span>
        <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: '#1e293b' }}>
          {warning.headline}
        </h3>
      </div>
      <p style={{ margin: '0 0 8px 0', fontSize: '13px', lineHeight: 1.6, color: '#475569' }}>
        {warning.explanation}
      </p>
      <p style={{ margin: 0, fontSize: '12px', color: '#64748b' }}>
        Source of truth: <span>{warning.sourceOfTruth}</span>
        {warning.assetId ? <> · Asset: {warning.assetId}</> : null}
        {warning.operationIndex !== undefined ? <> · Operation #{warning.operationIndex}</> : null}
      </p>
    </li>
  );
};

export const TransactionReviewPage: React.FC<TransactionReviewPageProps> = ({
  report,
  summary,
  networkPassphrase,
}) => {
  return (
    <section
      aria-label="Transaction review"
      data-warning-count={report.warnings.length}
      style={{ fontFamily: 'inherit', maxWidth: '720px' }}
    >
      <header style={{ marginBottom: '16px' }}>
        <h2 style={{ margin: '0 0 4px 0', fontSize: '18px', fontWeight: 800, color: '#0f172a' }}>
          Review this transaction
        </h2>
        {summary ? (
          <p style={{ margin: '0 0 4px 0', fontSize: '13px', color: '#475569' }}>{summary}</p>
        ) : null}
        {networkPassphrase ? (
          <p style={{ margin: 0, fontSize: '12px', color: '#64748b' }}>
            Network: {networkPassphrase}
          </p>
        ) : null}
      </header>

      {report.warnings.length === 0 ? (
        <p data-testid="review-no-warnings" style={{ fontSize: '13px', color: '#475569' }}>
          No review warnings were produced for this transaction. This is not a safety or legitimacy
          guarantee.
        </p>
      ) : (
        <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
          {report.warnings.map((warning, index) => (
            <WarningCard
              key={`${warning.id}-${warning.operationIndex ?? index}`}
              warning={warning}
            />
          ))}
        </ul>
      )}

      <p
        data-testid="review-disclaimer"
        style={{ margin: '12px 0 0 0', fontSize: '12px', lineHeight: 1.5, color: '#64748b' }}
      >
        Warnings describe transaction details Stellar Clear observed. They are not financial advice
        and do not guarantee safety or legitimacy for any asset, issuer, recipient, or transaction.
        Stellar Clear does not block, sign, or submit transactions.
      </p>
    </section>
  );
};

export default TransactionReviewPage;
