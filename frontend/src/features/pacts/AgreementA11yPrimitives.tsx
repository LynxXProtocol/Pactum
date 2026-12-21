import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import {
  buildErrorSummary,
  describeMoneyState,
  type AccessibleErrorItem,
} from './agreementAccessibility';
import type { MoneyStatus } from './disputeTypes';

export interface MoneyStateBadgeProps {
  readonly status: MoneyStatus;
  readonly className?: string;
}

/**
 * Non-color-only money state badge combining a distinct icon symbol, visible
 * status text, and a descriptive `aria-label` for assistive technologies.
 */
export function MoneyStateBadge({ status, className = '' }: MoneyStateBadgeProps) {
  const meta = describeMoneyState(status);
  return (
    <span
      className={`${meta.badgeClass} ${className}`.trim()}
      role="status"
      aria-label={meta.ariaLabel}
      data-money-state={meta.status}
      data-money-tone={meta.tone}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        fontWeight: 700,
      }}
    >
      <span aria-hidden="true" data-testid="money-state-symbol">
        {meta.symbol}
      </span>
      <span>{meta.label}</span>
    </span>
  );
}

export interface AccessibleErrorSummaryProps {
  readonly items: readonly AccessibleErrorItem[];
  /** Move keyboard focus to the summary whenever the error list becomes non-empty or changes. */
  readonly autoFocus?: boolean;
  readonly className?: string;
}

/**
 * WCAG 2.2 AA error summary banner (`role="alert"`, focusable heading, and
 * jump-to-field buttons so keyboard and screen-reader users can locate and fix
 * errors immediately).
 */
export function AccessibleErrorSummary({
  items,
  autoFocus = true,
  className = '',
}: AccessibleErrorSummaryProps) {
  const summary = buildErrorSummary(items);
  const headingId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const signature = summary.items.map((i) => `${i.fieldId ?? ''}:${i.message}`).join('|');

  useEffect(() => {
    if (autoFocus && summary.count > 0) {
      containerRef.current?.focus();
    }
  }, [autoFocus, summary.count, signature]);

  if (summary.count === 0) return null;

  const focusField = (fieldId: string) => {
    const target = document.getElementById(fieldId);
    if (target instanceof HTMLElement) {
      target.focus();
    }
  };

  return (
    <div
      ref={containerRef}
      role="alert"
      aria-labelledby={headingId}
      tabIndex={-1}
      data-testid="agreement-error-summary"
      className={className}
      style={{
        padding: '12px 14px',
        borderRadius: '10px',
        border: '2px solid #b91c1c',
        background: '#fef2f2',
        color: '#991b1b',
        marginBottom: '12px',
        fontSize: '13px',
      }}
    >
      <strong id={headingId} style={{ display: 'block', marginBottom: '6px' }}>
        <span aria-hidden="true">! </span>
        {summary.heading}
      </strong>
      <ul style={{ margin: 0, paddingLeft: '18px', display: 'grid', gap: '4px' }}>
        {summary.items.map((item) => (
          <li key={item.id}>
            {item.fieldId ? (
              <button
                type="button"
                onClick={() => focusField(item.fieldId!)}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  color: 'inherit',
                  textDecoration: 'underline',
                  fontWeight: 600,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                {item.label ? `${item.label}: ` : ''}
                {item.message}
              </button>
            ) : (
              <span>
                {item.label ? `${item.label}: ` : ''}
                {item.message}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface UseDialogFocusManagementOptions {
  readonly open: boolean;
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  readonly fallbackFocus?: () => HTMLElement | null;
  readonly onEscape?: () => void;
  readonly escapeDisabled?: boolean;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Moves focus into a dialog/review panel on open, traps Tab focus inside while
 * open, handles Escape dismissal, and restores focus to the triggering element
 * (or fallback) when closed.
 */
export function useDialogFocusManagement({
  open,
  containerRef,
  initialFocusRef,
  fallbackFocus,
  onEscape,
  escapeDisabled = false,
}: UseDialogFocusManagementOptions): {
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
} {
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const fallbackRef = useRef(fallbackFocus);
  fallbackRef.current = fallbackFocus;

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const active = document.activeElement;
      openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
      wasOpenRef.current = true;
      const target = initialFocusRef?.current ?? containerRef.current;
      target?.focus();
      return;
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener.isConnected) {
        opener.focus();
      } else {
        fallbackRef.current?.()?.focus();
      }
    }
  }, [open, containerRef, initialFocusRef]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!open) return;

    if (event.key === 'Escape') {
      if (!escapeDisabled && onEscape) {
        event.preventDefault();
        onEscape();
      }
      return;
    }

    if (event.key !== 'Tab' || !containerRef.current) return;
    const focusables = Array.from(
      containerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    );
    if (focusables.length === 0) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === containerRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return { onKeyDown };
}
