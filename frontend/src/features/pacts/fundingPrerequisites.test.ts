import { describe, expect, it, vi } from 'vitest';
import {
  FIAT_CASH_OUT_NOTICE,
  NATIVE_XLM,
  TESTNET_LAUNCH_SUPPORTED_ASSETS,
  assessFundingPrerequisites,
  assetKey,
  checkRecipientReadiness,
  explorerAccountUrl,
  friendbotUrl,
  isSecretKey,
  type FundingPrerequisiteInput,
} from './fundingPrerequisites';

const BUYER = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
const SELLER = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
// Test-only value. Not a funded account and not used anywhere else.
const SECRET_LIKE = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function baseInput(overrides: Partial<FundingPrerequisiteInput> = {}): FundingPrerequisiteInput {
  return {
    walletAddress: BUYER,
    network: 'testnet',
    asset: NATIVE_XLM,
    allowedAssets: TESTNET_LAUNCH_SUPPORTED_ASSETS,
    recipientAddress: SELLER,
    recipientAccount: {
      status: 'ready',
      checkedAddress: SELLER,
      detail: 'Recipient account is active on Stellar Testnet and can receive XLM.',
    },
    ...overrides,
  };
}

describe('funding prerequisite guidance', () => {
  it('reports ready when wallet, network, asset and recipient are all valid', () => {
    const report = assessFundingPrerequisites(baseInput());
    expect(report.ready).toBe(true);
    expect(report.blockingReasons).toEqual([]);
    expect(report.checks.map((c) => `${c.id}:${c.status}`)).toEqual([
      'network:pass',
      'asset:pass',
      'wallet:pass',
      'recipient:pass',
    ]);
  });

  it('shows an action-required guide state when the wallet is disconnected', () => {
    const report = assessFundingPrerequisites(
      baseInput({ walletAddress: null, network: null, recipientAccount: null }),
    );
    expect(report.ready).toBe(false);
    expect(report.checks.find((c) => c.id === 'wallet')).toMatchObject({
      status: 'action_required',
    });
    expect(report.checks.find((c) => c.id === 'network')).toMatchObject({
      status: 'action_required',
    });
    expect(report.checks.find((c) => c.id === 'recipient')).toMatchObject({
      status: 'action_required',
    });
  });

  it('rejects a secret key in the recipient field and never echoes it', () => {
    expect(isSecretKey(SECRET_LIKE)).toBe(true);
    const report = assessFundingPrerequisites(baseInput({ recipientAddress: SECRET_LIKE }));
    expect(report.ready).toBe(false);
    const recipient = report.checks.find((c) => c.id === 'recipient');
    expect(recipient?.status).toBe('blocked');
    expect(recipient?.detail).toMatch(/secret key/i);
    expect(recipient?.detail).not.toContain(SECRET_LIKE);
    expect(friendbotUrl(SECRET_LIKE)).toBeNull();
    expect(explorerAccountUrl(SECRET_LIKE)).toBeNull();
  });

  it('blocks invalid, self-recipient and non-testnet inputs', () => {
    expect(
      assessFundingPrerequisites(baseInput({ network: 'mainnet' })).checks.find(
        (c) => c.id === 'network',
      )?.status,
    ).toBe('blocked');
    expect(
      assessFundingPrerequisites(baseInput({ recipientAddress: 'not-an-address' })).checks.find(
        (c) => c.id === 'recipient',
      )?.status,
    ).toBe('blocked');
    expect(
      assessFundingPrerequisites(baseInput({ recipientAddress: BUYER })).checks.find(
        (c) => c.id === 'recipient',
      )?.status,
    ).toBe('blocked');
  });

  it('explains the supported asset and blocks assets outside the accepted policy', () => {
    expect(assetKey(NATIVE_XLM)).toBe('native');
    const issued = {
      code: 'USDC',
      issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    };
    const blocked = assessFundingPrerequisites(baseInput({ asset: issued, recipientAccount: null }));
    expect(blocked.ready).toBe(false);
    const asset = blocked.checks.find((c) => c.id === 'asset');
    expect(asset?.status).toBe('blocked');
    expect(asset?.detail).toMatch(/not allow-listed/i);
    expect(asset?.detail).toMatch(/trustline/i);

    const allowed = assessFundingPrerequisites(
      baseInput({
        asset: issued,
        allowedAssets: [`USDC:${issued.issuer}`],
        recipientAccount: null,
      }),
    );
    expect(allowed.checks.find((c) => c.id === 'asset')?.status).toBe('pass');
  });

  it('keeps fiat cash-out explicitly unsupported', () => {
    expect(FIAT_CASH_OUT_NOTICE).toMatch(/fiat cash-out is not supported/i);
    expect(FIAT_CASH_OUT_NOTICE).toMatch(/no fiat off-ramp/i);
  });

  it('builds public-only Friendbot and explorer links', () => {
    expect(friendbotUrl(BUYER)).toBe(`https://friendbot.stellar.org/?addr=${BUYER}`);
    expect(explorerAccountUrl(SELLER)).toContain(`/account/${SELLER}`);
  });
});

describe('checkRecipientReadiness', () => {
  it('reports a missing account on 404 with recovery guidance', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 404, statusText: 'Not Found' }));
    const result = await checkRecipientReadiness(SELLER, NATIVE_XLM, {
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(result.status).toBe('missing');
    expect(result.checkedAddress).toBe(SELLER);
    expect(result.detail).toMatch(/Friendbot/);
  });

  it('reports an active account as ready for XLM', async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ balances: [{ asset_type: 'native', balance: '10.0' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const result = await checkRecipientReadiness(SELLER, NATIVE_XLM, {
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(result.status).toBe('ready');
  });

  it('requires a trustline for an allow-listed issued asset', async () => {
    const issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ balances: [{ asset_type: 'native', balance: '10.0' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const result = await checkRecipientReadiness(
      SELLER,
      { code: 'USDC', issuer },
      { fetcher: fetcher as unknown as typeof fetch },
    );
    expect(result.status).toBe('missing_trustline');
    expect(result.detail).toMatch(/trustline/i);
  });

  it('throws on a Horizon error so the UI can show an error state', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 503, statusText: 'Unavailable' }));
    await expect(
      checkRecipientReadiness(SELLER, NATIVE_XLM, {
        fetcher: fetcher as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/503/);
  });

  it('refuses a secret key before any network call', async () => {
    const fetcher = vi.fn();
    await expect(
      checkRecipientReadiness(SECRET_LIKE, NATIVE_XLM, {
        fetcher: fetcher as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/secret key/i);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
