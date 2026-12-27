import { describe, expect, it } from 'vitest';
import {
  FIXTURE_BUYER,
  FIXTURE_NOW_MS,
  FIXTURE_OTHER_ACCOUNT,
  FIXTURE_PACT_ID,
  createFixtureBuyerFundingGateway,
  type FixtureScenario,
} from './fixtureGateway';
import { buildBuyerIntent } from './intent';
import { parseSharedOffer } from './offer';

async function offerOf(gateway: ReturnType<typeof createFixtureBuyerFundingGateway>) {
  return parseSharedOffer(await gateway.fetchOffer(FIXTURE_PACT_ID), FIXTURE_NOW_MS);
}

async function acceptedGateway(scenario: FixtureScenario = 'happy') {
  const gateway = createFixtureBuyerFundingGateway({ scenario });
  const intent = await buildBuyerIntent('ACCEPT_TERMS', await offerOf(gateway));
  expect(
    await gateway.acceptTerms({ intent, signerAddress: FIXTURE_BUYER, network: 'testnet' }),
  ).toEqual({ ok: true });
  return gateway;
}

async function fundRequest(gateway: ReturnType<typeof createFixtureBuyerFundingGateway>) {
  const intent = await buildBuyerIntent('FUND_ESCROW', await offerOf(gateway));
  return { intent, signerAddress: FIXTURE_BUYER, network: 'testnet' as const };
}

describe('fixture gateway authorization', () => {
  it('only the buyer, on the pact network, with the current terms, may accept', async () => {
    const gateway = createFixtureBuyerFundingGateway();
    const intent = await buildBuyerIntent('ACCEPT_TERMS', await offerOf(gateway));
    expect(
      await gateway.acceptTerms({
        intent,
        signerAddress: FIXTURE_OTHER_ACCOUNT,
        network: 'testnet',
      }),
    ).toMatchObject({ ok: false, code: 'BUYER_ROLE_REQUIRED' });
    expect(
      await gateway.acceptTerms({ intent, signerAddress: FIXTURE_BUYER, network: 'mainnet' }),
    ).toMatchObject({ ok: false, code: 'NETWORK_MISMATCH' });
    expect(
      await gateway.acceptTerms({
        intent: { ...intent, amountMinor: '1' },
        signerAddress: FIXTURE_BUYER,
        network: 'testnet',
      }),
    ).toMatchObject({ ok: false, code: 'TERMS_CHANGED' });
    expect(gateway.current().buyerAccepted).toBe(false);
  });

  it('refuses funding before both parties accepted', async () => {
    const gateway = createFixtureBuyerFundingGateway({ scenario: 'seller_pending' });
    const intent = await buildBuyerIntent('ACCEPT_TERMS', await offerOf(gateway));
    await gateway.acceptTerms({ intent, signerAddress: FIXTURE_BUYER, network: 'testnet' });
    const offer = await offerOf(gateway);
    expect(offer).toMatchObject({ buyerAccepted: true, agreementState: 'draft' });
    const fund = await buildBuyerIntent('FUND_ESCROW', offer);
    expect(
      await gateway.fundEscrow({ intent: fund, signerAddress: FIXTURE_BUYER, network: 'testnet' }),
    ).toMatchObject({ kind: 'rejected', code: 'TERMS_NOT_ACCEPTED' });
    expect(gateway.depositCount()).toBe(0);
  });
});

describe('fixture gateway idempotency', () => {
  it('accepting twice is idempotent', async () => {
    const gateway = await acceptedGateway();
    const intent = await buildBuyerIntent('ACCEPT_TERMS', createFixtureOfferFrom(gateway));
    expect(
      await gateway.acceptTerms({ intent, signerAddress: FIXTURE_BUYER, network: 'testnet' }),
    ).toEqual({ ok: true });
  });

  it('concurrent and replayed funding with the same key deposits exactly once', async () => {
    const gateway = await acceptedGateway();
    const request = await fundRequest(gateway);
    const results = await Promise.all([
      gateway.fundEscrow(request),
      gateway.fundEscrow(request),
      gateway.fundEscrow(request),
    ]);
    expect(
      results.map((result) => (result.kind === 'rejected' ? result.code : result.kind)),
    ).toEqual(['submitted', 'FUNDING_IN_PROGRESS', 'FUNDING_IN_PROGRESS']);
    expect(gateway.depositCount()).toBe(1);
    const status = await gateway.getFundingStatus({
      pactId: FIXTURE_PACT_ID,
      idempotencyKey: request.intent.idempotencyKey,
    });
    expect(status.kind).toBe('confirmed');
    const replay = await gateway.fundEscrow(request);
    expect(replay).toEqual(status);
    expect(gateway.depositCount()).toBe(1);
    expect(gateway.current()).toMatchObject({ fundingState: 'funded' });
  });

  it('a lost response keeps the reservation; status recovery confirms without a second deposit', async () => {
    const gateway = await acceptedGateway('ambiguous_submission');
    const request = await fundRequest(gateway);
    await expect(gateway.fundEscrow(request)).rejects.toThrow();
    expect(gateway.depositCount()).toBe(1);
    expect(await gateway.fundEscrow(request)).toMatchObject({ kind: 'submitted' });
    const status = await gateway.getFundingStatus({
      pactId: FIXTURE_PACT_ID,
      idempotencyKey: request.intent.idempotencyKey,
    });
    expect(status).toMatchObject({ kind: 'confirmed', receipt: { amountMinor: 2_500_000_000n } });
    expect(gateway.depositCount()).toBe(1);
  });

  it('a different key while one is reserved is FUNDING_IN_PROGRESS', async () => {
    const gateway = await acceptedGateway();
    const request = await fundRequest(gateway);
    await gateway.fundEscrow(request);
    const other = { ...request, intent: { ...request.intent, idempotencyKey: 'fund_different' } };
    expect(await gateway.fundEscrow(other)).toMatchObject({
      kind: 'rejected',
      code: 'FUNDING_IN_PROGRESS',
    });
    expect(gateway.depositCount()).toBe(1);
  });

  it('insufficient funds rejects before any deposit and the same key can retry', async () => {
    const gateway = await acceptedGateway('insufficient_funds');
    const request = await fundRequest(gateway);
    expect(await gateway.fundEscrow(request)).toMatchObject({
      kind: 'rejected',
      code: 'INSUFFICIENT_FUNDS',
    });
    expect(gateway.depositCount()).toBe(0);
    expect(await gateway.fundEscrow(request)).toMatchObject({ kind: 'submitted' });
    expect(gateway.depositCount()).toBe(1);
  });

  it('a seller term change invalidates the reviewed intent', async () => {
    const gateway = createFixtureBuyerFundingGateway({ scenario: 'terms_change' });
    const request = await fundRequest(gateway); // fetch 1: original terms
    await gateway.fetchOffer(FIXTURE_PACT_ID); // fetch 2: seller changes the amount
    expect(await gateway.fundEscrow(request)).toMatchObject({
      kind: 'rejected',
      code: 'TERMS_CHANGED',
    });
    expect(gateway.depositCount()).toBe(0);
  });
});

function createFixtureOfferFrom(gateway: ReturnType<typeof createFixtureBuyerFundingGateway>) {
  return { ...gateway.current(), fetchedAtMs: FIXTURE_NOW_MS };
}
