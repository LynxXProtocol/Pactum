import { describe, expect, it } from 'vitest';
import {
  FIXTURE_NOW_MS,
  FIXTURE_PACT_ID,
  FIXTURE_TERMS_DIGEST,
  createFixtureOffer,
} from './fixtureGateway';
import {
  buildShareLink,
  deriveCostBreakdown,
  parseShareLink,
  parseSharedOffer,
  serializeOffer,
} from './offer';
import { BuyerFundingError } from './types';

const wire = () => serializeOffer(createFixtureOffer(FIXTURE_NOW_MS));

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(BuyerFundingError);
    return (error as BuyerFundingError).code;
  }
  throw new Error('expected a BuyerFundingError');
}

describe('parseSharedOffer', () => {
  it('round-trips the wire format with exact bigint amounts', () => {
    const offer = parseSharedOffer(wire(), FIXTURE_NOW_MS);
    expect(offer).toEqual(createFixtureOffer(FIXTURE_NOW_MS));
    expect(offer.amountMinor).toBe(2_500_000_000n);
  });

  it('refuses private terms or key material anywhere in the payload, without echoing the value', () => {
    for (const leak of [
      { privateTerms: 'synthetic secret terms' },
      { policy: { ...(wire().policy as object), seedPhrase: 'synthetic words' } },
      { meta: { nested: { PrivateKey: 'Ssynthetic' } } },
    ]) {
      let message = '';
      const code = codeOf(() => {
        try {
          parseSharedOffer({ ...wire(), ...leak }, FIXTURE_NOW_MS);
        } catch (error) {
          message = (error as Error).message;
          throw error;
        }
      });
      expect(code).toBe('PRIVATE_DATA_REJECTED');
      expect(message).not.toMatch(/synthetic/);
    }
  });

  it.each([
    ['unknown schema', { schemaVersion: 'pact-093.offer.v0' }],
    ['malformed buyer', { buyer: 'GNOTANADDRESS' }],
    ['buyer equals seller', { seller: wire().buyer }],
    ['resolver equals seller', { resolver: wire().seller }],
    ['zero amount', { amountMinor: '0' }],
    ['decimal amount', { amountMinor: '25.5' }],
    ['float amount', { amountMinor: 2500 }],
    ['uppercase digest', { termsDigest: FIXTURE_TERMS_DIGEST.toUpperCase() }],
    ['account as escrow', { escrowAddress: wire().buyer }],
    ['XLM with issuer', { asset: { code: 'XLM', issuer: wire().seller, decimals: 7 } }],
    ['token without issuer', { asset: { code: 'USDC', issuer: null, decimals: 7 } }],
    ['deadlines out of order', { fundBy: (wire().acceptBy as number) - 1 }],
    ['funded without receipt', { fundingState: 'funded' }],
    ['unknown remedy', { policy: { ...(wire().policy as object), remedies: ['release'] } }],
    [
      'seller fee exceeding amount',
      {
        fees: {
          protocolFeeMinor: '2500000000',
          protocolFeePayer: 'seller',
          networkFeeMaxStroops: '100',
        },
      },
    ],
  ])('rejects %s', (_name, override) => {
    expect(codeOf(() => parseSharedOffer({ ...wire(), ...override }, FIXTURE_NOW_MS))).toBe(
      'INVALID_OFFER',
    );
  });
});

describe('share links', () => {
  it('pins the terms digest in the fragment and parses back', () => {
    const url = buildShareLink('https://app.pactum.test/', FIXTURE_PACT_ID, FIXTURE_TERMS_DIGEST);
    expect(url).toBe(
      `https://app.pactum.test/pay/${FIXTURE_PACT_ID}#terms=${FIXTURE_TERMS_DIGEST}`,
    );
    const parsed = new URL(url);
    expect(parseShareLink({ pathname: parsed.pathname, hash: parsed.hash })).toEqual({
      pactId: FIXTURE_PACT_ID,
      pinnedTermsDigest: FIXTURE_TERMS_DIGEST,
    });
  });

  it('refuses links that do not pin the terms', () => {
    expect(codeOf(() => parseShareLink({ pathname: `/pay/${FIXTURE_PACT_ID}`, hash: '' }))).toBe(
      'LINK_INVALID',
    );
    expect(
      codeOf(() => parseShareLink({ pathname: `/pay/${FIXTURE_PACT_ID}`, hash: '#terms=abc' })),
    ).toBe('LINK_INVALID');
    expect(
      codeOf(() =>
        parseShareLink({ pathname: '/pay/../admin', hash: `#terms=${FIXTURE_TERMS_DIGEST}` }),
      ),
    ).toBe('LINK_INVALID');
    expect(codeOf(() => parseShareLink({ pathname: '/other/x', hash: '' }))).toBe('LINK_INVALID');
  });
});

describe('deriveCostBreakdown', () => {
  it('adds a buyer-paid fee to the debit and keeps the escrow deposit exact', () => {
    const cost = deriveCostBreakdown(createFixtureOffer(FIXTURE_NOW_MS));
    expect(cost).toEqual({
      escrowDepositMinor: 2_500_000_000n,
      protocolFeeMinor: 12_500_000n,
      protocolFeePayer: 'buyer',
      buyerDebitMinor: 2_512_500_000n,
      sellerReceivesMinor: 2_500_000_000n,
      networkFeeMaxStroops: 100_000n,
    });
  });

  it('deducts a seller-paid fee from the payout, not from the deposit', () => {
    const offer = createFixtureOffer(FIXTURE_NOW_MS, {
      fees: { protocolFeeMinor: 1n, protocolFeePayer: 'seller', networkFeeMaxStroops: 0n },
      amountMinor: 170_141_183_460_469_231_731_687_303_715_884_105_727n, // i128 max: no float drift
    });
    const cost = deriveCostBreakdown(offer);
    expect(cost.buyerDebitMinor).toBe(offer.amountMinor);
    expect(cost.escrowDepositMinor).toBe(offer.amountMinor);
    expect(cost.sellerReceivesMinor).toBe(offer.amountMinor - 1n);
  });
});
