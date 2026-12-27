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
    assert.equal(config.enforced, false);
    assert.equal(config.enabled, true);
  });

  it('fails closed when enforcement is enabled but caps are misconfigured', () => {
    assert.throws(
      () => loadSponsorshipBudgetConfig({ SPONSORSHIP_BUDGET_ENFORCED: 'true' }),
      SponsorshipConfigurationError,
    );
    assert.throws(
      () =>
        loadSponsorshipBudgetConfig({
          SPONSORSHIP_BUDGET_ENFORCED: 'true',
          SPONSORSHIP_MAX_TX_PER_DAY: '10',
          SPONSORSHIP_MAX_TX_PER_MONTH: 'nope',
          SPONSORSHIP_MAX_STROOPS_PER_MONTH: '1000',
        }),
      /SPONSORSHIP_MAX_TX_PER_MONTH/,
    );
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

    assert.deepEqual(budget.reserve(100), { sponsored: true, selfPayAvailable: true });
    budget.recordActualStroops(120);
    assert.equal(budget.snapshot().stroopsUsedThisMonth, 120);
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
      assert.equal(err.status, 402);
      assert.equal(err.code, SPONSORSHIP_EXHAUSTED_CODE);
      assert.equal(err.body.error.sponsorship.reason, 'daily_tx_cap_reached');
      assert.equal(err.body.error.sponsorship.selfPayAvailable, true);
      assert.equal(err.body.error.sponsorship.resetsAt, '2026-12-17T00:00:00.000Z');
      assert.match(err.body.error.message, /pilot sponsorship limit/);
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
    assert.throws(() => budget.reserve(200), SponsorshipExhaustedError);
    try {
      budget.reserve(200);
    } catch (e) {
      const err = e as SponsorshipExhaustedError;
      assert.equal(err.body.error.sponsorship.reason, 'monthly_stroops_cap_reached');
      assert.equal(err.body.error.sponsorship.cap?.metric, 'maxSponsoredStroopsPerMonth');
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
      assert.equal(err.body.error.sponsorship.reason, 'disabled');
      assert.match(err.body.error.message, /not enabled/);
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
    assert.throws(() => budget.reserve(1), SponsorshipExhaustedError);
    now = new Date('2026-12-17T00:00:01Z');
    assert.equal(budget.reserve(1).sponsored, true);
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
    assert.equal(budget.reserve(999999).sponsored, true);
  });
});
