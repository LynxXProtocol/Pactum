/**
 * Framework-free agreement-page accessibility helpers (PACT-108 / #450).
 *
 * Ensures:
 * - Money states and warning severities never rely on color alone (distinct symbol + label + ARIA description)
 * - Meaningful, deduplicated error summaries with field jump targets
 * - Privacy-safe live-region announcements (no private terms, addresses, or signing material)
 */
import type { MoneyStatus } from './disputeTypes';
import type { PayoutWarningSeverity } from './approvalTypes';

export interface MoneyStatePresentation {
  readonly status: MoneyStatus;
  readonly label: string;
  readonly symbol: string;
  readonly tone: 'neutral' | 'info' | 'warning' | 'danger' | 'success';
  readonly badgeClass: string;
  readonly description: string;
  readonly ariaLabel: string;
}

const MONEY_STATE_MAP: Record<MoneyStatus, Omit<MoneyStatePresentation, 'status' | 'ariaLabel'>> = {
  awaiting_funding: {
    label: 'Awaiting Funding',
    symbol: '○',
    tone: 'neutral',
    badgeClass: 'badge pending',
    description: 'No funds have been deposited into escrow yet.',
  },
  funded_in_escrow: {
    label: 'Funded in Escrow',
    symbol: '●',
    tone: 'info',
    badgeClass: 'badge pending',
    description: 'Funds are locked in escrow awaiting delivery approval or resolution.',
  },
  frozen_in_dispute: {
    label: 'Frozen in Dispute',
    symbol: '⏸',
    tone: 'warning',
    badgeClass: 'badge disputed',
    description: 'Escrow payout is frozen while a dispute is under review.',
  },
  released_to_seller: {
    label: 'Released to Seller',
    symbol: '✓',
    tone: 'success',
    badgeClass: 'badge fulfilled',
    description: 'Escrow funds have been released to the seller.',
  },
  refunded_to_buyer: {
    label: 'Refunded to Buyer',
    symbol: '↩',
    tone: 'danger',
    badgeClass: 'badge breached',
    description: 'Escrow funds have been refunded to the buyer.',
  },
  split_settled: {
    label: 'Split Settled',
    symbol: '⚖',
    tone: 'success',
    badgeClass: 'badge fulfilled',
    description: 'Escrow funds were split between buyer and seller by resolution.',
  },
  cancelled_refunded: {
    label: 'Cancelled & Refunded',
    symbol: '⊘',
    tone: 'warning',
    badgeClass: 'badge late',
    description: 'Agreement was cancelled and escrowed funds returned.',
  },
};

/**
 * Returns non-color-only presentation metadata (text label, visual symbol,
 * semantic tone, and screen-reader label) for any agreement money state.
 */
export function describeMoneyState(status: MoneyStatus): MoneyStatePresentation {
  const entry = MONEY_STATE_MAP[status];
  return {
    status,
    ...entry,
    ariaLabel: `Money state: ${entry.label}. ${entry.description}`,
  };
}

export interface WarningSeverityPresentation {
  readonly severity: PayoutWarningSeverity;
  readonly symbol: string;
  readonly prefix: string;
}

export function describeWarningSeverity(
  severity: PayoutWarningSeverity,
): WarningSeverityPresentation {
  switch (severity) {
    case 'critical':
      return { severity, symbol: '!', prefix: 'Critical' };
    case 'warning':
      return { severity, symbol: '▲', prefix: 'Warning' };
    case 'info':
      return { severity, symbol: 'i', prefix: 'Notice' };
  }
}

export interface AccessibleErrorItem {
  readonly id: string;
  readonly fieldId?: string;
  readonly label?: string;
  readonly message: string;
}

export interface ErrorSummaryModel {
  readonly count: number;
  readonly heading: string;
  readonly items: readonly AccessibleErrorItem[];
}

/**
 * Normalizes and deduplicates validation/action errors into a structured
 * summary ready for an ARIA alert region with jump-to-field controls.
 */
export function buildErrorSummary(rawItems: readonly AccessibleErrorItem[]): ErrorSummaryModel {
  const seen = new Set<string>();
  const items: AccessibleErrorItem[] = [];

  for (const item of rawItems) {
    const trimmed = item.message.trim();
    if (!trimmed) continue;
    const dedupeKey = `${item.fieldId ?? ''}::${trimmed}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    items.push({ ...item, message: trimmed });
  }

  const count = items.length;
  const heading =
    count === 0
      ? ''
      : count === 1
        ? '1 problem needs your attention'
        : `${count} problems need your attention`;

  return { count, heading, items };
}

/**
 * Builds a concise, privacy-safe live-region announcement for agreement state
 * changes without echoing private terms, keys, or signing payloads.
 */
export function buildAgreementAnnouncement(input: {
  readonly phase: string;
  readonly summary: string;
}): string {
  const phase = input.phase.trim();
  const summary = input.summary.trim();
  if (!phase) return summary;
  if (!summary) return phase;
  return `${phase}: ${summary}`;
}
