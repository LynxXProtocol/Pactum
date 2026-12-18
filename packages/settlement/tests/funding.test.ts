import { describe, expect, it } from 'vitest';
import {
  ExactAmountFunding,
  InsufficientFundingError,
  type FundingReceipt,
  type FundingReceiptStore,
} from '../src/funding.js';
import { FixturePactReader, FixturePolicyReader, FIXTURE_BUYER, makePact } from './fixtures.js';

function setup(options: { accepted?: boolean; credit?: bigint; insufficient?: boolean } = {}) {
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
  let insufficient = options.insufficient ?? false;
  const command = new ExactAmountFunding({
    pacts: new FixturePactReader([pact]), policies: new FixturePolicyReader(),
    acceptedTerms: { get: () => ({ pactId: pact.pactId, digest: pact.termsDigest, buyerAccepted: options.accepted ?? true, sellerAccepted: true }) },
    receipts,
    escrow: {
      balance: async () => balance,
      deposit: async ({ amount }) => {
        if (insufficient) throw new InsufficientFundingError();
        deposits++;
        balance = options.credit ?? amount;
        return 'fixture-tx-hash';
      },
    },
  });
  return {
    command,
    pact,
    get deposits() { return deposits; },
    get balance() { return balance; },
    isReserved: (key: string) => reserved.has(`${pact.pactId}:${key}`),
    setInsufficient: (value: boolean) => { insufficient = value; },
  };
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

  it('reports definitive insufficient funding without moving funds or blocking a later retry', async () => {
    const h = setup({ insufficient: true });
    const input = { pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, idempotencyKey: 'fund-1' };

    await expect(h.command.fund(input)).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    expect(h.isReserved('fund-1')).toBe(false);
    expect(h.pact.fundingState).toBe('awaiting_funding');
    expect(h.balance).toBe(0n);
    expect(h.deposits).toBe(0);

    h.setInsufficient(false);
    await expect(h.command.fund(input)).resolves.toMatchObject({ duplicate: false });
    expect(h.deposits).toBe(1);
  });
});
