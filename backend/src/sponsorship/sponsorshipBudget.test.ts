import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SPONSORSHIP_EXHAUSTED_CODE,
  SponsorshipBudget,
  SponsorshipConfigurationError,
  SponsorshipExhaustedError,
  loadSponsorshipBudgetConfig,
} from './sponsorshipBudget';

describe('sponsorshipBudget', () => {
  it('is not enforced by default (legacy behavior preserved)', () => {
    const config = loadSponsorshipBudgetConfig({});
    expect(config.enforced).toBe(false);
    expect(config.enabled).toBe(true);
  });

  it('fails closed when enforcement is enabled but caps are misconfigured', () => {
    expect(() => loadSponsorshipBudgetConfig({ SPONSORSHIP_BUDGET_ENFORCED: 'true' })).toThrow(
      SponsorshipConfigurationError,
    );
    expect(() =>
      loadSponsorshipBudgetConfig({
        SPONSORSHIP_BUDGET_ENFORCED: 'true',
        SPONSORSHIP_MAX_TX_PER_DAY: '10',
        SPONSORSHIP_MAX_TX_PER_MONTH: 'nope',
        SPONSORSHIP_MAX_STROOPS_PER_MONTH: '1000',
      }),
    ).toThrow(/SPONSORSHIP_MAX_TX_PER_MONTH/);
  });

  it('reserves within caps and reports snapshot', () => {
    const now = new Date('2026-12-16T12:00:00Z');
    const budget = new SponsorshipBudget({
      enforced: true,
      enabled: true,
      maxSponsoredTxPerDay: 2,
      maxSponsoredTxPerMonth: 5,
      maxSponsoredStroopsPerMonth: 1000,
      now: () => now,
    });

    expect(budget.reserve(100)).toEqual({ sponsored: true, selfPayAvailable: true });
    budget.recordActualStroops(120);
    expect(budget.snapshot().stroopsUsedThisMonth).toBe(120);
  });

  it('returns a typed exhaustion error when the daily tx cap is reached', () => {
    const budget = new SponsorshipBudget({
      enforced: true,
      enabled: true,
      maxSponsoredTxPerDay: 1,
      maxSponsoredTxPerMonth: 10,
      maxSponsoredStroopsPerMonth: 100000,
      now: () => new Date('2026-12-16T12:00:00Z'),
    });

    budget.reserve(100);
    try {
      budget.reserve(100);
      throw new Error('expected exhaustion');
    } catch (e) {
      const err = e as SponsorshipExhaustedError;
      expect(err.status).toBe(402);
      expect(err.code).toBe(SPONSORSHIP_EXHAUSTED_CODE);
      expect(err.body.error.sponsorship.reason).toBe('daily_tx_cap_reached');
      expect(err.body.error.sponsorship.selfPayAvailable).toBe(true);
      expect(err.body.error.sponsorship.resetsAt).toBe('2026-12-17T00:00:00.000Z');
      expect(err.body.error.message).toMatch(/pilot sponsorship limit/);
    }
  });

  it('returns a typed exhaustion error when the monthly stroops cap is reached', () => {
    const budget = new SponsorshipBudget({
      enforced: true,
      enabled: true,
      maxSponsoredTxPerDay: 10,
      maxSponsoredTxPerMonth: 10,
      maxSponsoredStroopsPerMonth: 500,
      now: () => new Date('2026-12-16T12:00:00Z'),
    });

    budget.reserve(400);
    expect(() => budget.reserve(200)).toThrow(SponsorshipExhaustedError);
    try {
      budget.reserve(200);
    } catch (e) {
      const err = e as SponsorshipExhaustedError;
      expect(err.body.error.sponsorship.reason).toBe('monthly_stroops_cap_reached');
      expect(err.body.error.sponsorship.cap?.metric).toBe('maxSponsoredStroopsPerMonth');
    }
  });

  it('treats a disabled budget as unavailable (not silent) when enforced', () => {
    const budget = new SponsorshipBudget({
      enforced: true,
      enabled: false,
      maxSponsoredTxPerDay: 0,
      maxSponsoredTxPerMonth: 0,
      maxSponsoredStroopsPerMonth: 0,
      now: () => new Date('2026-12-16T12:00:00Z'),
    });
    try {
      budget.reserve(1);
      throw new Error('expected exhaustion');
    } catch (e) {
      const err = e as SponsorshipExhaustedError;
      expect(err.body.error.sponsorship.reason).toBe('disabled');
      expect(err.body.error.message).toMatch(/not enabled/);
    }
  });

  it('resets daily counters at the next UTC day', () => {
    let now = new Date('2026-12-16T23:59:59Z');
    const budget = new SponsorshipBudget({
      enforced: true,
      enabled: true,
      maxSponsoredTxPerDay: 1,
      maxSponsoredTxPerMonth: 10,
      maxSponsoredStroopsPerMonth: 100000,
      now: () => now,
    });
    budget.reserve(1);
    expect(() => budget.reserve(1)).toThrow(SponsorshipExhaustedError);
    now = new Date('2026-12-17T00:00:01Z');
    expect(budget.reserve(1).sponsored).toBe(true);
  });

  it('does not block when enforcement is not enabled (legacy mode)', () => {
    const budget = new SponsorshipBudget({
      enforced: false,
      enabled: true,
      maxSponsoredTxPerDay: 0,
      maxSponsoredTxPerMonth: 0,
      maxSponsoredStroopsPerMonth: 0,
      now: () => new Date('2026-12-16T12:00:00Z'),
    });
    expect(budget.reserve(999999).sponsored).toBe(true);
  });
});
