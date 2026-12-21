import { describe, expect, it } from 'vitest';
import {
  FIXTURE_BUYER,
  FIXTURE_NOW_MS,
  FIXTURE_OTHER_ACCOUNT,
  FIXTURE_PACT_ID,
  FIXTURE_TERMS_DIGEST,
  FIXTURE_TERMS_DIGEST_V2,
  createFixtureOffer,
} from './fixtureGateway';
import { buildBuyerIntent } from './intent';
import {
  buyerJourneyReducer,
  createInitialState,
  type BuyerJourneyAction,
  type BuyerJourneyState,
} from './machine';
import type { FundingReceipt, SharedPactOffer } from './types';

const T = FIXTURE_NOW_MS;
const link = { pactId: FIXTURE_PACT_ID, pinnedTermsDigest: FIXTURE_TERMS_DIGEST };
const draft = createFixtureOffer(T);
const fundable = createFixtureOffer(T, {
  agreementState: 'accepted',
  buyerAccepted: true,
  fundingState: 'awaiting_funding',
});

function run(state: BuyerJourneyState, ...actions: BuyerJourneyAction[]): BuyerJourneyState {
  return actions.reduce(buyerJourneyReducer, state);
}

function loaded(
  offer: SharedPactOffer | null,
  address: string | null = FIXTURE_BUYER,
  network: 'testnet' | 'mainnet' | null = 'testnet',
) {
  return run(
    createInitialState(link, address, network),
    { type: 'LOAD_START' },
    { type: 'LOAD_SUCCESS', offer, nowMs: T },
  );
}

async function inFundReview() {
  const intent = await buildBuyerIntent('FUND_ESCROW', fundable);
  return { intent, state: run(loaded(fundable), { type: 'OPEN_CONFIRM', intent, nowMs: T }) };
}

async function signing() {
  const { intent, state } = await inFundReview();
  return { intent, state: run(state, { type: 'SUBMIT_START', nowMs: T }) };
}

const receiptFor = (key: string, amountMinor = fundable.amountMinor): FundingReceipt => ({
  pactId: FIXTURE_PACT_ID,
  idempotencyKey: key,
  amountMinor,
  transactionHash: 'a'.repeat(64),
});

describe('resting status', () => {
  it.each<[string, SharedPactOffer | null, string | null, 'testnet' | 'mainnet' | null, string]>([
    ['not found', null, FIXTURE_BUYER, 'testnet', 'not_found'],
    ['wallet disconnected (terms still readable)', draft, null, null, 'wallet_disconnected'],
    ['another account', draft, FIXTURE_OTHER_ACCOUNT, 'testnet', 'wrong_account'],
    ['wrong network', draft, FIXTURE_BUYER, 'mainnet', 'wrong_network'],
    ['draft, buyer to accept', draft, FIXTURE_BUYER, 'testnet', 'review_terms'],
    [
      'buyer accepted, seller pending',
      { ...draft, buyerAccepted: true, sellerAccepted: false },
      FIXTURE_BUYER,
      'testnet',
      'awaiting_counterparty',
    ],
    [
      'accepted, escrow not bound',
      { ...fundable, fundingState: 'draft', escrowAddress: '' },
      FIXTURE_BUYER,
      'testnet',
      'awaiting_counterparty',
    ],
    ['awaiting funding', fundable, FIXTURE_BUYER, 'testnet', 'ready_to_fund'],
    [
      'funding pending elsewhere is not funded',
      { ...fundable, fundingState: 'funding_pending' },
      FIXTURE_BUYER,
      'testnet',
      'funding_submitted',
    ],
    ['cancelled', { ...draft, agreementState: 'cancelled' }, FIXTURE_BUYER, 'testnet', 'closed'],
    ['frozen', { ...fundable, lifecycle: 'frozen' }, FIXTURE_BUYER, 'testnet', 'closed'],
    [
      'accept deadline passed',
      { ...draft, acceptBy: T / 1000 - 1 },
      FIXTURE_BUYER,
      'testnet',
      'closed',
    ],
    [
      'fund deadline passed',
      { ...fundable, acceptBy: T / 1000 - 10, fundBy: T / 1000 - 1 },
      FIXTURE_BUYER,
      'testnet',
      'closed',
    ],
    [
      'terms differ from the link',
      { ...draft, termsDigest: FIXTURE_TERMS_DIGEST_V2 },
      FIXTURE_BUYER,
      'testnet',
      'link_mismatch',
    ],
  ])('%s', (_name, offer, address, network, expected) => {
    expect(loaded(offer, address, network).status).toBe(expected);
  });

  it('shows funded only with a receipt for exactly the agreed amount', () => {
    const funded = {
      ...fundable,
      fundingState: 'funded' as const,
      fundingReceipt: receiptFor('fund_x'),
    };
    expect(loaded(funded).status).toBe('funded');
    expect(loaded({ ...funded, fundingReceipt: receiptFor('fund_x', 1n) })).toMatchObject({
      status: 'failed',
      blockReason: 'CREDITED_AMOUNT_MISMATCH',
    });
  });

  it('fails closed when the snapshot goes stale, and recovers on refresh', () => {
    const stale = run(loaded(draft), { type: 'TICK', nowMs: T + 61_000 });
    expect(stale.status).toBe('stale');
    const fresh = run(
      stale,
      { type: 'LOAD_START' },
      { type: 'LOAD_SUCCESS', offer: { ...draft, fetchedAtMs: T + 61_000 }, nowMs: T + 61_000 },
    );
    expect(fresh.status).toBe('review_terms');
  });

  it('treats a load error as retryable and a private-data payload as unsafe', () => {
    const failed = run(createInitialState(link, null, null), {
      type: 'LOAD_FAILED',
      code: 'SERVICE_UNAVAILABLE',
      message: 'x',
      nowMs: T,
    });
    expect(failed.status).toBe('load_failed');
    const unsafe = run(createInitialState(link, null, null), {
      type: 'LOAD_FAILED',
      code: 'PRIVATE_DATA_REJECTED',
      message: 'x',
      nowMs: T,
    });
    expect(unsafe.status).toBe('invalid_offer');
  });
});

describe('consent and signing', () => {
  it('opens review only for the action the state allows', async () => {
    const accept = await buildBuyerIntent('ACCEPT_TERMS', draft);
    const fund = await buildBuyerIntent('FUND_ESCROW', fundable);
    expect(run(loaded(draft), { type: 'OPEN_CONFIRM', intent: fund, nowMs: T }).status).toBe(
      'review_terms',
    );
    expect(run(loaded(draft), { type: 'OPEN_CONFIRM', intent: accept, nowMs: T }).status).toBe(
      'confirm_accept',
    );
    expect(
      run(loaded(draft, null, null), { type: 'OPEN_CONFIRM', intent: accept, nowMs: T }).status,
    ).toBe('wallet_disconnected');
  });

  it('aborts a review when the wallet account or network changes', async () => {
    const { state } = await inFundReview();
    for (const change of [
      { address: FIXTURE_OTHER_ACCOUNT, network: 'testnet' as const },
      { address: FIXTURE_BUYER, network: 'mainnet' as const },
      { address: null, network: null },
    ]) {
      const next = run(state, { type: 'WALLET_CHANGED', ...change, nowMs: T });
      expect(next.intent).toBeNull();
      expect(next.status).not.toBe('confirm_fund');
      expect(next.notice?.message).toMatch(/changed/);
    }
  });

  it('drops the review when the snapshot goes stale', async () => {
    const { state } = await inFundReview();
    expect(run(state, { type: 'TICK', nowMs: T + 1000 }).status).toBe('confirm_fund');
    expect(run(state, { type: 'TICK', nowMs: T + 61_000 })).toMatchObject({
      status: 'stale',
      intent: null,
    });
  });

  it('moves to terms_changed when the pre-sign check fails, without signing', async () => {
    const { state } = await inFundReview();
    const next = run(state, { type: 'PRESIGN_MISMATCH', offer: null, nowMs: T });
    expect(next).toMatchObject({ status: 'terms_changed', intent: null, outstandingFunding: null });
  });

  it('ignores a double submit', async () => {
    const { state } = await signing();
    expect(run(state, { type: 'SUBMIT_START', nowMs: T })).toBe(state);
  });

  it('returns to review after a declined acceptance, and ignores a stale acceptance result', async () => {
    const intent = await buildBuyerIntent('ACCEPT_TERMS', draft);
    const accepting = run(
      loaded(draft),
      { type: 'OPEN_CONFIRM', intent, nowMs: T },
      { type: 'SUBMIT_START', nowMs: T },
    );
    expect(accepting.status).toBe('accepting');
    const declined = run(accepting, {
      type: 'ACCEPT_RESULT',
      attempt: accepting.acceptAttempt,
      result: { ok: false, code: 'WALLET_REJECTED', message: '' },
      nowMs: T,
    });
    expect(declined.status).toBe('review_terms');
    expect(declined.notice?.message).toMatch(/Nothing was accepted/);
    const ignored = run(accepting, {
      type: 'ACCEPT_RESULT',
      attempt: accepting.acceptAttempt - 1,
      result: { ok: true },
      nowMs: T,
    });
    expect(ignored).toBe(accepting);
  });
});

describe('funding outcomes (invariants 3 and 4)', () => {
  it('a submitted payment is not funded until the receipt arrives', async () => {
    const { intent, state } = await signing();
    const submitted = run(state, {
      type: 'FUND_RESULT',
      idempotencyKey: intent.idempotencyKey,
      result: { kind: 'submitted', transactionHash: 'b'.repeat(64) },
      nowMs: T,
    });
    expect(submitted.status).toBe('funding_submitted');
    expect(submitted.receipt).toBeNull();
    // A refresh that still says awaiting_funding (index lag) must not reopen funding.
    const refreshed = run(
      submitted,
      { type: 'LOAD_START' },
      { type: 'LOAD_SUCCESS', offer: fundable, nowMs: T },
    );
    expect(refreshed.status).toBe('funding_submitted');
    const confirmed = run(refreshed, {
      type: 'STATUS_RESULT',
      idempotencyKey: intent.idempotencyKey,
      status: { kind: 'confirmed', receipt: receiptFor(intent.idempotencyKey) },
      nowMs: T,
    });
    expect(confirmed).toMatchObject({ status: 'funded', outstandingFunding: null });
  });

  it('rejects a receipt for the wrong amount or a different attempt', async () => {
    const { intent, state } = await signing();
    for (const receipt of [
      receiptFor(intent.idempotencyKey, 1n),
      receiptFor('fund_someone_else'),
    ]) {
      const next = run(state, {
        type: 'FUND_RESULT',
        idempotencyKey: intent.idempotencyKey,
        result: { kind: 'confirmed', receipt },
        nowMs: T,
      });
      expect(next).toMatchObject({ status: 'failed', blockReason: 'CREDITED_AMOUNT_MISMATCH' });
      expect(next.outstandingFunding).not.toBeNull(); // still latched: do not pay again
    }
  });

  it.each(['WALLET_REJECTED', 'INSUFFICIENT_FUNDS'] as const)(
    '%s clears the latch and allows a retry with the same key',
    async (code) => {
      const { intent, state } = await signing();
      const next = run(state, {
        type: 'FUND_RESULT',
        idempotencyKey: intent.idempotencyKey,
        result: { kind: 'rejected', code, message: '' },
        nowMs: T,
      });
      expect(next).toMatchObject({ status: 'ready_to_fund', outstandingFunding: null });
      expect(next.notice?.message).toMatch(/No funds moved/);
      const again = await buildBuyerIntent('FUND_ESCROW', fundable);
      expect(again.idempotencyKey).toBe(intent.idempotencyKey);
    },
  );

  it('an ambiguous submission latches: no new funding attempt until reconciled', async () => {
    const { intent, state } = await signing();
    const unknown = run(state, {
      type: 'FUND_RESULT',
      idempotencyKey: intent.idempotencyKey,
      result: null,
      nowMs: T,
    });
    expect(unknown.status).toBe('funding_unknown');
    expect(unknown.notice?.message).toMatch(/Don't pay again/);
    expect(run(unknown, { type: 'OPEN_CONFIRM', intent, nowMs: T })).toBe(unknown);
    expect(
      run(unknown, { type: 'LOAD_START' }, { type: 'LOAD_SUCCESS', offer: fundable, nowMs: T })
        .status,
    ).toBe('funding_unknown');
    expect(
      run(unknown, { type: 'LOAD_FAILED', code: 'SERVICE_UNAVAILABLE', message: '', nowMs: T })
        .outstandingFunding,
    ).not.toBeNull();
    expect(
      run(unknown, {
        type: 'STATUS_RESULT',
        idempotencyKey: intent.idempotencyKey,
        status: null,
        nowMs: T,
      }).status,
    ).toBe('funding_unknown');
    const cleared = run(unknown, {
      type: 'STATUS_RESULT',
      idempotencyKey: intent.idempotencyKey,
      status: { kind: 'none' },
      nowMs: T,
    });
    expect(cleared).toMatchObject({ status: 'ready_to_fund', outstandingFunding: null });
  });

  it('FUNDING_IN_PROGRESS and unknown server codes keep the latch', async () => {
    const { intent, state } = await signing();
    for (const code of ['FUNDING_IN_PROGRESS', 'SERVICE_UNAVAILABLE'] as const) {
      const next = run(state, {
        type: 'FUND_RESULT',
        idempotencyKey: intent.idempotencyKey,
        result: { kind: 'rejected', code, message: '' },
        nowMs: T,
      });
      expect(next.status).toBe('funding_unknown');
      expect(next.outstandingFunding?.idempotencyKey).toBe(intent.idempotencyKey);
    }
  });

  it('a wallet change while signing a payment becomes unknown, not cancelled', async () => {
    const { state } = await signing();
    const next = run(state, {
      type: 'WALLET_CHANGED',
      address: FIXTURE_OTHER_ACCOUNT,
      network: 'testnet',
      nowMs: T,
    });
    expect(next.status).toBe('funding_unknown');
    expect(next.outstandingFunding).not.toBeNull();
  });

  it('ignores results for a different idempotency key (replay safety)', async () => {
    const { state } = await signing();
    const next = run(state, {
      type: 'FUND_RESULT',
      idempotencyKey: 'fund_other',
      result: { kind: 'confirmed', receipt: receiptFor('fund_other') },
      nowMs: T,
    });
    expect(next).toBe(state);
  });

  it('a lagging "none" after a reported transaction does not clear the latch', async () => {
    const { intent, state } = await signing();
    const submitted = run(state, {
      type: 'FUND_RESULT',
      idempotencyKey: intent.idempotencyKey,
      result: { kind: 'submitted', transactionHash: 'c'.repeat(64) },
      nowMs: T,
    });
    const next = run(submitted, {
      type: 'STATUS_RESULT',
      idempotencyKey: intent.idempotencyKey,
      status: { kind: 'none' },
      nowMs: T,
    });
    expect(next.status).toBe('funding_submitted');
    expect(next.outstandingFunding).not.toBeNull();
  });
});

describe('diagnostics (invariant 5)', () => {
  it('never record addresses, amounts or the terms digest, and stay bounded', async () => {
    const { intent, state } = await signing();
    let next = run(state, {
      type: 'FUND_RESULT',
      idempotencyKey: intent.idempotencyKey,
      result: null,
      nowMs: T,
    });
    for (let i = 0; i < 80; i += 1) {
      next = run(next, {
        type: 'STATUS_RESULT',
        idempotencyKey: intent.idempotencyKey,
        status: null,
        nowMs: T + i,
      });
    }
    expect(next.diagnostics.length).toBeLessThanOrEqual(50);
    const dump = JSON.stringify(
      run(state, {
        type: 'FUND_RESULT',
        idempotencyKey: intent.idempotencyKey,
        result: null,
        nowMs: T,
      }).diagnostics,
    );
    for (const secret of [
      FIXTURE_BUYER,
      fundable.seller,
      fundable.resolver!,
      fundable.escrowAddress,
      FIXTURE_TERMS_DIGEST,
      '2500000000',
      '2512500000',
    ]) {
      expect(dump).not.toContain(secret);
    }
  });
});
