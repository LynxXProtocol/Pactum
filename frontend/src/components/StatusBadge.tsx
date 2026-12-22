/**
 * Shared accessible status badges for Pactum (PACT-022 / Issue #364).
 *
 * - `<StatusBadge />` renders PACT-015 payment states and core presentation
 *   categories (`reserved`, `released`, `refunded`, `pending`, plus `draft`,
 *   `cancelled`, `disputed`, and fail-closed `unknown`).
 * - `<LegacyStatusBadge />` renders legacy registry `CommitmentStatus` values
 *   (`Pending`, `Fulfilled`, `Late`, `Breached`, `Disputed`) without conflating
 *   them with verified payment settlement states.
 *
 * Every badge pairs explicit text, a distinct inline SVG icon (`aria-hidden`),
 * and a distinct border pattern so status is never communicated by color alone.
 */
import React from 'react';
import {
  resolveLegacyStatusBadgeMeta,
  resolvePaymentBadgeMeta,
  type PaymentBadgeInput,
  type StatusIconName,
} from '../lib/statusPresentation';
import './StatusAndMoney.css';

export function StatusIcon({ name, className = 'pact-status-icon' }: { name: StatusIconName; className?: string }) {
  const shared = {
    className,
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
    focusable: 'false' as const,
    'data-icon-shape': name,
  };

  switch (name) {
    case 'lock':
      return (
        <svg {...shared}>
          <rect x="3" y="7" width="10" height="7" rx="1.5" />
          <path d="M5.25 7V5a2.75 2.75 0 0 1 5.5 0v2" />
        </svg>
      );
    case 'check-circle':
      return (
        <svg {...shared}>
          <circle cx="8" cy="8" r="6" />
          <path d="M5.5 8.2 7.2 9.9 10.7 6.3" />
        </svg>
      );
    case 'rotate-ccw':
      return (
        <svg {...shared}>
          <path d="M3 5.5H6.5V2" />
          <path d="M3.4 5.3A5.5 5.5 0 1 1 3.2 10.7" />
        </svg>
      );
    case 'clock':
      return (
        <svg {...shared}>
          <circle cx="8" cy="8" r="6" />
          <path d="M8 4.75V8l2.25 1.5" />
        </svg>
      );
    case 'file-dashed':
      return (
        <svg {...shared}>
          <circle cx="8" cy="8" r="6" strokeDasharray="2.5 2.5" />
          <path d="M6 8h4" />
        </svg>
      );
    case 'ban':
      return (
        <svg {...shared}>
          <circle cx="8" cy="8" r="6" />
          <path d="M4.2 11.8 11.8 4.2" />
        </svg>
      );
    case 'shield-alert':
      return (
        <svg {...shared}>
          <path d="M8 2 13.5 4.2v3.6c0 3.2-2.2 5.4-5.5 6.2-3.3-.8-5.5-3-5.5-6.2V4.2L8 2z" />
          <path d="M8 5.75v2.75" />
          <circle cx="8" cy="11" r="0.5" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'help-circle':
      return (
        <svg {...shared}>
          <circle cx="8" cy="8" r="6" />
          <path d="M6.4 6.3a1.75 1.75 0 0 1 3.3.6c0 1.1-1.7 1.3-1.7 2.4" />
          <circle cx="8" cy="11.5" r="0.5" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'check':
      return (
        <svg {...shared}>
          <path d="M3.2 8.4 6.5 11.7 12.8 4.8" />
        </svg>
      );
    case 'clock-alert':
      return (
        <svg {...shared}>
          <path d="M8 2a6 6 0 1 0 5.6 8.2" />
          <path d="M8 5v3l1.75 1" />
          <path d="M13 3v3" />
          <circle cx="13" cy="8" r="0.5" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'alert-octagon':
      return (
        <svg {...shared}>
          <polygon points="5.5,2 10.5,2 14,5.5 14,10.5 10.5,14 5.5,14 2,10.5 2,5.5" />
          <path d="M8 5.25v3.25" />
          <circle cx="8" cy="11" r="0.5" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

export interface StatusBadgeProps {
  /** Payment state (`reserved`, `released`, `refunded`, `pending`, or any PACT-015 `PactPaymentState`). */
  readonly status: PaymentBadgeInput | string;
  /** Optional override for the visible text (still preserves semantic category and icon). */
  readonly label?: string;
  /** When `true`, displays the expanded `detailLabel` (e.g. `"Reserved in escrow"`). */
  readonly verbose?: boolean;
  /** Visual size variant. */
  readonly size?: 'sm' | 'md';
  /** Shows a loading placeholder badge while authoritative state is being fetched. */
  readonly loading?: boolean;
  /** Additional CSS classes. */
  readonly className?: string;
  readonly id?: string;
  readonly style?: React.CSSProperties;
  readonly testId?: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  status,
  label,
  verbose = false,
  size = 'md',
  loading = false,
  className = '',
  id,
  style,
  testId,
}) => {
  if (loading) {
    return (
      <span
        id={id}
        style={style}
        data-testid={testId}
        className={`pact-status-badge pact-status-badge--loading pact-status-badge--${size} ${className}`.trim()}
        aria-busy="true"
        aria-label="Loading payment status"
        data-badge-category="loading"
        data-payment-state="loading"
      >
        <StatusIcon name="clock" />
        <span className="pact-status-badge__label">Loading status…</span>
      </span>
    );
  }

  const meta = resolvePaymentBadgeMeta(status);
  const displayLabel = label ?? (verbose ? meta.detailLabel : meta.label);

  return (
    <span
      id={id}
      style={style}
      data-testid={testId}
      className={`pact-status-badge pact-status-badge--${meta.category} pact-status-badge--border-${meta.borderStyle} pact-status-badge--${size} ${className}`.trim()}
      title={meta.description}
      aria-label={label ? `Payment status: ${label}` : meta.ariaLabel}
      data-badge-category={meta.category}
      data-payment-state={meta.rawState}
      data-icon={meta.icon}
      data-border-style={meta.borderStyle}
      data-terminal={meta.isTerminal ? 'true' : 'false'}
      data-contract-version={meta.contractVersion}
    >
      <StatusIcon name={meta.icon} />
      <span className="pact-status-badge__label">{displayLabel}</span>
    </span>
  );
};

export interface LegacyStatusBadgeProps {
  /** Legacy commitment status (`Pending`, `Fulfilled`, `Late`, `Breached`, `Disputed`). */
  readonly status: string;
  /** Optional visible text override (e.g. `"Already Initialized"`). */
  readonly label?: string;
  /** Visual size variant. */
  readonly size?: 'sm' | 'md';
  readonly className?: string;
  readonly id?: string;
  readonly style?: React.CSSProperties;
  readonly testId?: string;
}

/**
 * Legacy commitment status badge (`Pending`, `Fulfilled`, `Late`, `Breached`, `Disputed`).
 * Uses distinct SVG icons instead of color-only dots while keeping legacy `.badge`
 * class hooks compatible with existing app surfaces and tests.
 */
export const LegacyStatusBadge: React.FC<LegacyStatusBadgeProps> = ({
  status,
  label,
  size = 'md',
  className = '',
  id,
  style,
  testId,
}) => {
  const meta = resolveLegacyStatusBadgeMeta(status);
  const displayLabel = label ?? meta.label;

  return (
    <span
      id={id}
      style={style}
      data-testid={testId}
      className={`badge ${meta.tone} pact-legacy-badge pact-status-badge--border-${meta.borderStyle} pact-status-badge--${size} ${className}`.trim()}
      title={meta.description}
      aria-label={label ? `Legacy status: ${label}` : meta.ariaLabel}
      data-legacy-status={meta.status}
      data-icon={meta.icon}
      data-border-style={meta.borderStyle}
      data-source="legacy-commitment"
    >
      <StatusIcon name={meta.icon} />
      <span>{displayLabel}</span>
    </span>
  );
};

export default StatusBadge;
