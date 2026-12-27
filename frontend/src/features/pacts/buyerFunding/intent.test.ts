import { describe, expect, it } from 'vitest';
import { FIXTURE_NOW_MS, FIXTURE_TERMS_DIGEST_V2, createFixtureOffer } from './fixtureGateway';
import {
  buildBuyerIntent,
  buildIdempotencyKey,
  canonicalJson,
  intentMatchesOffer,
  verifyIntentDigest,
} from './intent';

const offer = createFixtureOffer(FIXTURE_NOW_MS, {
  agreementState: 'accepted',
  buyerAccepted: true,
  fundingState: 'awaiting_funding',
});

describe('canonicalJson', () => {
  it('is independent of key order and renders bigint as decimal', () => {
    expect(canonicalJson({ b: 1n, a: { y: [2, { d: 1, c: 2 }], x: undefined } })).toBe(
      '{"a":{"y":[2,{"c":2,"d":1}]},"b":"1"}',
    );
  });
});

describe('buildBuyerIntent', () => {
  it('binds the exact amounts, escrow, policy and terms digest', async () => {
    const intent = await buildBuyerIntent('FUND_ESCROW', offer);
    expect(intent).toMatchObject({
      version: 'pact-093.intent.v1',
      action: 'FUND_ESCROW',
      pactId: offer.pactId,
      network: 'testnet',
      termsDigest: offer.termsDigest,
      escrowAddress: offer.escrowAddress,
      assetKey: 'native',
      amountMinor: '2500000000',
      protocolFeeMinor: '12500000',
      buyerDebitMinor: '2512500000',
      networkFeeMaxStroops: '100000',
      policyId: 'policy-standard-services',
      policyVersion: 2,
    });
    expect(intent.intentDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyIntentDigest(intent)).toBe(true);
  });

  it('is deterministic, so retries reuse the same idempotency key and digest', async () => {
    const [a, b] = await Promise.all([
      buildBuyerIntent('FUND_ESCROW', offer),
      buildBuyerIntent('FUND_ESCROW', { ...offer, fetchedAtMs: 1 }),
    ]);
    expect(a).toEqual(b);
  });

  it('scopes the idempotency key to action, terms, revision and buyer', async () => {
    const base = await buildIdempotencyKey('FUND_ESCROW', offer);
    const variants = await Promise.all([
      buildIdempotencyKey('ACCEPT_TERMS', offer),
      buildIdempotencyKey('FUND_ESCROW', { ...offer, termsDigest: FIXTURE_TERMS_DIGEST_V2 }),
      buildIdempotencyKey('FUND_ESCROW', { ...offer, offerRevision: offer.offerRevision + 1 }),
      buildIdempotencyKey('FUND_ESCROW', { ...offer, network: 'mainnet' }),
    ]);
    expect(base).toMatch(/^fund_[0-9a-f]{32}$/);
    expect(new Set([base, ...variants]).size).toBe(5);
  });

  it('refuses to build a funding intent before the escrow is bound', async () => {
    await expect(
      buildBuyerIntent('FUND_ESCROW', { ...offer, escrowAddress: '' }),
    ).rejects.toMatchObject({ code: 'ESCROW_NOT_BOUND' });
  });
});

describe('intentMatchesOffer', () => {
  it('detects any change between review and signature', async () => {
    const intent = await buildBuyerIntent('FUND_ESCROW', offer);
    expect(await intentMatchesOffer(intent, offer)).toBe(true);
    expect(
      await intentMatchesOffer(intent, { ...offer, amountMinor: offer.amountMinor + 1n }),
    ).toBe(false);
    expect(
      await intentMatchesOffer(intent, { ...offer, fees: { ...offer.fees, protocolFeeMinor: 0n } }),
    ).toBe(false);
    expect(await intentMatchesOffer(intent, { ...offer, resolver: null })).toBe(false);
    expect(
      await intentMatchesOffer(intent, { ...offer, policy: { ...offer.policy, version: 3 } }),
    ).toBe(false);
    expect(await intentMatchesOffer(intent, { ...offer, escrowAddress: '' })).toBe(false);
  });

  it('rejects a tampered intent even if the offer matches the tampered field', async () => {
    const intent = await buildBuyerIntent('FUND_ESCROW', offer);
    const tampered = { ...intent, amountMinor: '1' };
    expect(await verifyIntentDigest(tampered)).toBe(false);
    expect(await intentMatchesOffer(tampered, offer)).toBe(false);
  });
});
