import { describe, expect, it } from 'vitest';
import { ExactAmountFunding, type FundingReceipt, type FundingReceiptStore } from '../src/funding.js';
import { FixturePactReader, FixturePolicyReader, FIXTURE_BUYER, makePact } from './fixtures.js';

function setup(options: { accepted?: boolean; credit?: bigint } = {}) {
  const pact = makePact({ fundingState: 'awaiting_funding' });
  const records = new Map<string, FundingReceipt>();
  const reserved = new Set<string>();
  const receipts: FundingReceiptStore = {
    get: (id, key) => records.get(`${id}:${key}`),
    reserve: (id, key) => { const k = `${id}:${key}`; if (reserved.has(k)) return false; reserved.add(k); return true; },
    complete: (r) => { records.set(`${r.pactId}:${r.idempotencyKey}`, r); },
    release: (id, key) => { reserved.delete(`${id}:${key}`); },
  };
  let balance = 0n;
  let deposits = 0;
  const command = new ExactAmountFunding({
    pacts: new FixturePactReader([pact]), policies: new FixturePolicyReader(),
    acceptedTerms: { get: () => ({ pactId: pact.pactId, digest: pact.termsDigest, buyerAccepted: options.accepted ?? true, sellerAccepted: true }) },
    receipts,
    escrow: {
      balance: async () => balance,
      deposit: async ({ amount }) => { deposits++; balance = options.credit ?? amount; return 'fixture-tx-hash'; },
    },
  });
  return { command, get deposits() { return deposits; } };
}

describe('ExactAmountFunding', () => {
  it('submits the agreed amount and replays a duplicate without a second deposit', async () => {
    const h = setup();
    const input = { pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, idempotencyKey: 'fund-1' };
    expect((await h.command.fund(input)).receipt.amount).toBe(25_000_000n);
    expect(await h.command.fund(input)).toMatchObject({ duplicate: true });
    expect(h.deposits).toBe(1);
  });
  it('rejects terms that are not accepted by both parties', async () => {
    await expect(setup({ accepted: false }).command.fund({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, idempotencyKey: 'fund-1' }))
      .rejects.toMatchObject({ code: 'TERMS_NOT_ACCEPTED' });
  });
  it('fails closed when credited balance differs from the agreed amount', async () => {
    await expect(setup({ credit: 1n }).command.fund({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, idempotencyKey: 'fund-1' }))
      .rejects.toMatchObject({ code: 'CREDITED_AMOUNT_MISMATCH' });
  });
});
