import { describe, expect, it } from 'vitest';
import {
  WalletReadinessError,
  assertPaymentReadiness,
  parseHorizonAccountSnapshot,
  parseStellarAmountToBaseUnits,
  preflightPaymentReadiness,
} from './walletReadiness';
import type { HorizonAccountRecord } from './walletReadiness';

const G_SOURCE = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
const G_RECIPIENT = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
const G_ISSUER = 'GBIK5TVK5VT3SR6QPV37RYVQWVP6HDALZXX3NHHR45V7HRTX7XUXJJAI';
const C_RECIPIENT = 'CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT';
const NOW = 1_800_000_000_000;

const SOURCE_ACCOUNT: HorizonAccountRecord = {
  account_id: G_SOURCE,
  balances: [
    { asset_type: 'native', balance: '100.0000000' },
    {
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: G_ISSUER,
      balance: '50.0000000',
      limit: '1000.0000000',
      is_authorized: true,
      is_frozen: false,
    },
  ],
  subentry_count: 1,
  num_sponsoring: 0,
  num_sponsored: 0,
};

const RECIPIENT_ACCOUNT: HorizonAccountRecord = {
  account_id: G_RECIPIENT,
  balances: [
    { asset_type: 'native', balance: '2.0000000' },
    {
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: G_ISSUER,
      balance: '0.0000000',
      limit: '1000.0000000',
      is_authorized: true,
      is_frozen: false,
    },
  ],
};

const POLICY = {
  supportedNetworks: ['testnet'],
  supportedAssets: ['native', `USDC:${G_ISSUER}`],
  canonicalIssuers: { USDC: G_ISSUER },
  baseReserveStroops: 5_000_000n,
  maxSnapshotAgeMs: 60_000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fakeHorizon(
  accounts: Record<string, HorizonAccountRecord | number>,
): typeof fetch {
  const impl = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    const address = decodeURIComponent(url.split('/accounts/')[1] ?? '');
    const entry = accounts[address];
    if (entry === undefined || entry === 404) return jsonResponse({}, 404);
    if (typeof entry === 'number') return jsonResponse({}, entry);
    return jsonResponse(entry);
  };
  return impl as unknown as typeof fetch;
}

describe('Stellar account snapshot parsing', () => {
  it('parses Stellar decimal strings into exact base units', () => {
    expect(parseStellarAmountToBaseUnits('10.0000000')).toBe(100_000_000n);
    expect(parseStellarAmountToBaseUnits('0.0000001')).toBe(1n);
    expect(parseStellarAmountToBaseUnits('1')).toBe(10_000_000n);
    expect(() => parseStellarAmountToBaseUnits('1.00000001')).toThrow(/decimal places/);
    expect(() => parseStellarAmountToBaseUnits('abc')).toThrow(/Invalid Stellar amount/);
  });

  it('maps native and credit balances including trustline flags', () => {
    const snapshot = parseHorizonAccountSnapshot(G_RECIPIENT, RECIPIENT_ACCOUNT, NOW);
    expect(snapshot.exists).toBe(true);
    expect(snapshot.kind).toBe('G');
    expect(snapshot.loadedAt).toBe(NOW);
    expect(snapshot.balances).toHaveLength(2);
    expect(snapshot.balances[0]).toMatchObject({
      asset: { kind: 'native', code: 'XLM', issuer: null },
      balance: 20_000_000n,
    });
    expect(snapshot.balances[1]).toMatchObject({
      asset: { kind: 'credit', code: 'USDC', issuer: G_ISSUER },
      balance: 0n,
      limit: 10_000_000_000n,
      authorized: true,
      frozen: false,
    });
  });

  it('fails closed for a missing authorization flag on a trustline', () => {
    const snapshot = parseHorizonAccountSnapshot(
      G_RECIPIENT,
      {
        account_id: G_RECIPIENT,
        balances: [
          {
            asset_type: 'credit_alphanum4',
            asset_code: 'USDC',
            asset_issuer: G_ISSUER,
            balance: '0.0000000',
            limit: '1000.0000000',
          },
        ],
      },
      NOW,
    );
    expect(snapshot.balances[0]?.authorized).toBe(false);
  });
});

describe('preflight payment readiness', () => {
  it('is ready for an authorized credit asset transfer loaded from Horizon', async () => {
    const result = await preflightPaymentReadiness({
      network: 'testnet',
      asset: { kind: 'credit', code: 'USDC', issuer: G_ISSUER },
      amount: 25_000_000n,
      sourceAddress: G_SOURCE,
      recipientAddress: G_RECIPIENT,
      feeStroops: 100_000n,
      policy: POLICY,
      now: NOW,
      fetchImpl: fakeHorizon({
        [G_SOURCE]: SOURCE_ACCOUNT,
        [G_RECIPIENT]: RECIPIENT_ACCOUNT,
      }),
    });
    expect(result.ready).toBe(true);
    expect(result.blockers).toEqual([]);
    expect(result.assetKey).toBe(`USDC:${G_ISSUER}`);
  });

  it('reports a missing recipient trustline with a corrective action', async () => {
    const result = await preflightPaymentReadiness({
      network: 'testnet',
      asset: { kind: 'credit', code: 'USDC', issuer: G_ISSUER },
      amount: 25_000_000n,
      sourceAddress: G_SOURCE,
      recipientAddress: G_RECIPIENT,
      feeStroops: 100_000n,
      policy: POLICY,
      now: NOW,
      fetchImpl: fakeHorizon({
        [G_SOURCE]: SOURCE_ACCOUNT,
        [G_RECIPIENT]: {
          account_id: G_RECIPIENT,
          balances: [{ asset_type: 'native', balance: '2.0000000' }],
        },
      }),
    });
    expect(result.ready).toBe(false);
    expect(result.blockers.map((blocker) => blocker.code)).toContain(
      'RECIPIENT_TRUSTLINE_MISSING',
    );
    expect(
      result.blockers.find((blocker) => blocker.code === 'RECIPIENT_TRUSTLINE_MISSING')?.action,
    ).toBe('ASK_RECIPIENT_TRUSTLINE');
  });

  it('treats a 404 recipient as unfunded and blocks before signing', async () => {
    const result = await preflightPaymentReadiness({
      network: 'testnet',
      asset: { kind: 'native', code: 'XLM', issuer: null },
      amount: 10_000_000n,
      sourceAddress: G_SOURCE,
      recipientAddress: G_RECIPIENT,
      feeStroops: 100_000n,
      policy: POLICY,
      now: NOW,
      fetchImpl: fakeHorizon({ [G_SOURCE]: SOURCE_ACCOUNT }),
    });
    expect(result.ready).toBe(false);
    expect(result.blockers.map((blocker) => blocker.code)).toContain('RECIPIENT_ACCOUNT_MISSING');
  });

  it('checks C recipients without calling Horizon for a trustline', async () => {
    const fetchImpl = (async () => {
      throw new Error('Horizon should not be called for C recipients');
    }) as unknown as typeof fetch;

    const ready = await preflightPaymentReadiness({
      network: 'testnet',
      asset: { kind: 'credit', code: 'USDC', issuer: G_ISSUER },
      amount: 25_000_000n,
      sourceAddress: G_SOURCE,
      recipientAddress: C_RECIPIENT,
      feeStroops: 100_000n,
      policy: POLICY,
      now: NOW,
      fetchImpl,
      sourceSnapshot: parseHorizonAccountSnapshot(G_SOURCE, SOURCE_ACCOUNT, NOW),
      contractExists: async () => true,
    });
    expect(ready.ready).toBe(true);

    const missing = await preflightPaymentReadiness({
      network: 'testnet',
      asset: { kind: 'native', code: 'XLM', issuer: null },
      amount: 10_000_000n,
      sourceAddress: G_SOURCE,
      recipientAddress: C_RECIPIENT,
      feeStroops: 100_000n,
      policy: POLICY,
      now: NOW,
      fetchImpl,
      sourceSnapshot: parseHorizonAccountSnapshot(G_SOURCE, SOURCE_ACCOUNT, NOW),
      contractExists: async () => false,
    });
    expect(missing.ready).toBe(false);
    expect(missing.blockers.map((blocker) => blocker.code)).toContain(
      'RECIPIENT_CONTRACT_MISSING',
    );
  });

  it('fails closed when Horizon cannot be read', async () => {
    await expect(
      assertPaymentReadiness({
        network: 'testnet',
        asset: { kind: 'native', code: 'XLM', issuer: null },
        amount: 10_000_000n,
        sourceAddress: G_SOURCE,
        recipientAddress: G_RECIPIENT,
        policy: POLICY,
        now: NOW,
        fetchImpl: fakeHorizon({ [G_SOURCE]: 503, [G_RECIPIENT]: RECIPIENT_ACCOUNT }),
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_LOOKUP_FAILED' });
  });

  it('rejects unsupported networks and assets with explicit codes', async () => {
    const network = await preflightPaymentReadiness({
      network: 'public',
      asset: { kind: 'native', code: 'XLM', issuer: null },
      amount: 10_000_000n,
      sourceAddress: G_SOURCE,
      recipientAddress: G_RECIPIENT,
      feeStroops: 100_000n,
      policy: POLICY,
      now: NOW,
      fetchImpl: fakeHorizon({
        [G_SOURCE]: SOURCE_ACCOUNT,
        [G_RECIPIENT]: RECIPIENT_ACCOUNT,
      }),
    });
    expect(network.ready).toBe(false);
    expect(network.blockers.find((blocker) => blocker.code === 'UNSUPPORTED_NETWORK')?.action).toBe(
      'SWITCH_NETWORK',
    );

    await expect(
      assertPaymentReadiness({
        network: 'testnet',
        asset: { kind: 'credit', code: 'USDC', issuer: G_ISSUER },
        amount: 25_000_000n,
        sourceAddress: G_SOURCE,
        recipientAddress: G_RECIPIENT,
        feeStroops: 100_000n,
        policy: { supportedNetworks: ['testnet'], supportedAssets: ['native'] },
        now: NOW,
        fetchImpl: fakeHorizon({
          [G_SOURCE]: SOURCE_ACCOUNT,
          [G_RECIPIENT]: RECIPIENT_ACCOUNT,
        }),
      }),
    ).rejects.toBeInstanceOf(WalletReadinessError);
  });

  it('uses injected snapshots without touching the network', async () => {
    const fetchImpl = (async () => {
      throw new Error('network should not be called with snapshots');
    }) as unknown as typeof fetch;
    const result = await preflightPaymentReadiness({
      network: 'testnet',
      asset: { kind: 'native', code: 'XLM', issuer: null },
      amount: 10_000_000n,
      sourceAddress: G_SOURCE,
      recipientAddress: G_RECIPIENT,
      feeStroops: 100_000n,
      policy: POLICY,
      now: NOW,
      fetchImpl,
      sourceSnapshot: {
        address: G_SOURCE,
        kind: 'G',
        exists: true,
        balances: [{ asset: { kind: 'native', code: 'XLM', issuer: null }, balance: 100_000_000n }],
        loadedAt: NOW,
      },
      recipientSnapshot: {
        address: G_RECIPIENT,
        kind: 'G',
        exists: true,
        balances: [],
        loadedAt: NOW,
      },
    });
    expect(result.ready).toBe(true);
  });
});
