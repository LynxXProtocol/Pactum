import { describe, expect, it } from 'vitest';
import {
  buildAgreementAnnouncement,
  buildErrorSummary,
  describeMoneyState,
  describeWarningSeverity,
} from './agreementAccessibility';
import type { MoneyStatus } from './disputeTypes';

const ALL_MONEY_STATES: readonly MoneyStatus[] = [
  'awaiting_funding',
  'funded_in_escrow',
  'frozen_in_dispute',
  'released_to_seller',
  'refunded_to_buyer',
  'split_settled',
  'cancelled_refunded',
];

describe('agreementAccessibility (PACT-108 / #450)', () => {
  it('assigns every money state a distinct non-color symbol, text label, and ARIA description', () => {
    const labels = new Set<string>();
    const symbols = new Set<string>();

    for (const status of ALL_MONEY_STATES) {
      const meta = describeMoneyState(status);
      expect(meta.status).toBe(status);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.symbol.length).toBeGreaterThan(0);
      expect(meta.ariaLabel).toContain(meta.label);
      expect(meta.description.length).toBeGreaterThan(0);
      labels.add(meta.label);
      symbols.add(meta.symbol);
    }

    expect(labels.size).toBe(ALL_MONEY_STATES.length);
    expect(symbols.size).toBe(ALL_MONEY_STATES.length);
  });

  it('assigns non-color prefixes and symbols to payout warning severities', () => {
    expect(describeWarningSeverity('critical')).toEqual({
      severity: 'critical',
      symbol: '!',
      prefix: 'Critical',
    });
    expect(describeWarningSeverity('warning')).toEqual({
      severity: 'warning',
      symbol: '▲',
      prefix: 'Warning',
    });
    expect(describeWarningSeverity('info')).toEqual({
      severity: 'info',
      symbol: 'i',
      prefix: 'Notice',
    });
  });

  it('builds deduplicated error summaries with accurate pluralization', () => {
    expect(buildErrorSummary([])).toEqual({ count: 0, heading: '', items: [] });

    const single = buildErrorSummary([
      { id: '1', fieldId: 'reason', label: 'Dispute reason', message: 'Provide a reason.' },
      { id: 'dup', fieldId: 'reason', label: 'Dispute reason', message: 'Provide a reason.' },
      { id: 'blank', message: '   ' },
    ]);
    expect(single.count).toBe(1);
    expect(single.heading).toBe('1 problem needs your attention');
    expect(single.items).toHaveLength(1);

    const multi = buildErrorSummary([
      { id: 'a', fieldId: 'seller', message: 'Must be non-negative.' },
      { id: 'b', fieldId: 'buyer', message: 'Must sum to total.' },
    ]);
    expect(multi.count).toBe(2);
    expect(multi.heading).toBe('2 problems need your attention');
  });

  it('formats concise privacy-safe live announcements', () => {
    expect(
      buildAgreementAnnouncement({
        phase: 'Funded in Escrow',
        summary: 'Deposit confirmed on network.',
      }),
    ).toBe('Funded in Escrow: Deposit confirmed on network.');
    expect(buildAgreementAnnouncement({ phase: '', summary: 'Ready' })).toBe('Ready');
  });
});
