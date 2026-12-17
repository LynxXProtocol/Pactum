import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  WalletReadinessError,
  assertReadiness,
  evaluateReadiness,
  walletAssetKey,
  type AccountSnapshot,
  type CreditAsset,
  type NativeAsset,
  type ReadinessPolicy,
  type ReadinessRequest,
  type WalletAsset,
} from '../src/index.ts';

// Deterministic Stellar testnet fixtures. G addresses are real StrKey
// encodings from the settlement fixtures; C addresses are deployed-style
// contract ids used as fixed fixtures.
const G_SOURCE = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
const G_RECIPIENT = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
const G_ISSUER = 'GBIK5TVK5VT3SR6QPV37RYVQWVP6HDALZXX3NHHR45V7HRTX7XUXJJAI';
const G_OTHER = 'GAVPK5AYGCPM5CESQQUJJCNLUSGW3UZEYAZM4TRX6B6LTNA7CJY6BLGH';
const C_RECIPIENT = 'CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT';
const C_MISSING = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
const C_CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

const XLM: NativeAsset = { kind: 'native', code: 'XLM', issuer: null };
const USDC: CreditAsset = { kind: 'credit', code: 'USDC', issuer: G_ISSUER };
const CONTRACT_ASSET: WalletAsset = { kind: 'contract', contractId: C_CONTRACT };
const STROOPS = 10_000_000n;
const FEE = 100_000n;
const NOW = 1_800_000_000_000;

const POLICY: ReadinessPolicy = {
  supportedNetworks: ['testnet'],
  supportedAssets: ['native', 'USDC:' + G_ISSUER, `contract:${C_CONTRACT}`],
  canonicalIssuers: { USDC: G_ISSUER },
  baseReserveStroops: 5_000_000n,
  maxSnapshotAgeMs: 60_000,
};

function gAccount(overrides: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    address: G_SOURCE,
    kind: 'G',
    exists: true,
    balances: [{ asset: XLM, balance: 10n * STROOPS }],
    subentryCount: 0,
    loadedAt: NOW,
    ...overrides,
  };
}

function cAccount(overrides: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    address: C_RECIPIENT,
    kind: 'C',
    exists: true,
    balances: [],
    loadedAt: NOW,
    ...overrides,
  };
}

function request(overrides: Partial<ReadinessRequest> = {}): ReadinessRequest {
  return {
    network: 'testnet',
    asset: XLM,
    amount: 5_000_000n,
    source: gAccount(),
    recipient: gAccount({ address: G_RECIPIENT }),
    feeStroops: FEE,
    policy: POLICY,
    now: NOW,
    ...overrides,
  };
}

function creditRequest(overrides: Partial<ReadinessRequest> = {}): ReadinessRequest {
  return request({
    asset: USDC,
    amount: 25_000_000n,
    source: gAccount({
      balances: [
        { asset: XLM, balance: 10n * STROOPS },
        {
          asset: USDC,
          balance: 50_000_000n,
          limit: 100_000_000n,
          authorized: true,
        },
      ],
    }),
    recipient: gAccount({
      address: G_RECIPIENT,
      balances: [
        { asset: XLM, balance: 2n * STROOPS },
        { asset: USDC, balance: 0n, limit: 100_000_000n, authorized: true },
      ],
    }),
    ...overrides,
  });
}

function codes(result: { blockers: readonly { code: string }[] }): string[] {
  return result.blockers.map((entry) => entry.code);
}

describe('asset readiness: supported paths', () => {
  it('accepts a native XLM payment that covers amount, fee, and reserve', () => {
    const result = evaluateReadiness(request());
    assert.equal(result.ready, true);
    assert.deepEqual(result.blockers, []);
    assert.equal(result.assetKey, 'native');
    assert.equal(result.sourceReserveStroops, '10000000'); // (2 + 0) * 0.5 XLM
    assert.equal(result.sourceAvailableStroops, '90000000');
    assert.match(result.summary, /Ready to send/);
  });

  it('accepts the exact remaining-balance boundary', () => {
    const source = gAccount({ balances: [{ asset: XLM, balance: 10n * STROOPS }] });
    const result = evaluateReadiness(
      request({
        source,
        amount: 90_000_000n - FEE, // available after 10_000_000 reserve is 90_000_000
      }),
    );
    assert.equal(result.ready, true);
  });

  it('accepts a credit asset with authorized source and recipient trustlines', () => {
    const result = evaluateReadiness(creditRequest());
    assert.equal(result.ready, true);
    assert.equal(result.assetKey, `USDC:${G_ISSUER}`);
  });

  it('accepts an issuer sending its own asset without a source trustline', () => {
    const result = evaluateReadiness(
      creditRequest({
        source: gAccount({ address: G_ISSUER, balances: [{ asset: XLM, balance: 10n * STROOPS }] }),
      }),
    );
    assert.equal(result.ready, true);
  });

  it('accepts a C recipient without trustlines when the contract exists', () => {
    const result = evaluateReadiness(creditRequest({ recipient: cAccount() }));
    assert.equal(result.ready, true);
  });

  it('accepts native payment to a C recipient', () => {
    const result = evaluateReadiness(request({ recipient: cAccount() }));
    assert.equal(result.ready, true);
  });

  it('warns that contract asset balances need simulation confirmation', () => {
    const result = evaluateReadiness(
      request({
        asset: CONTRACT_ASSET,
        recipient: cAccount(),
        policy: { ...POLICY, supportedAssets: [`contract:${C_CONTRACT}`] },
      }),
    );
    assert.equal(result.ready, true);
    assert.deepEqual(result.blockers, []);
    assert.equal(result.warnings[0]?.code, 'CONTRACT_ASSET_BALANCE_UNCHECKED');
  });
});

describe('source balance, reserve, and account checks', () => {
  it('rejects a native payment that would consume the reserve', () => {
    const result = evaluateReadiness(
      request({
        source: gAccount({ balances: [{ asset: XLM, balance: 15_000_000n }] }),
        amount: 5_000_000n,
        feeStroops: FEE,
      }),
    );
    assert.equal(result.ready, false);
    assert.deepEqual(codes(result), ['INSUFFICIENT_BALANCE']);
    assert.equal(result.blockers[0]?.action, 'TOP_UP_SOURCE');
    assert.equal(result.blockers[0]?.details.deficit, '100000');
  });

  it('rejects when every stroop is needed by the reserve and fee', () => {
    const result = evaluateReadiness(
      request({
        source: gAccount({ balances: [{ asset: XLM, balance: 10_000_000n }] }),
        amount: 1n,
        feeStroops: FEE,
      }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('INSUFFICIENT_BALANCE'));
  });

  it('accounts for subentries and sponsorship in the reserve', () => {
    const result = evaluateReadiness(
      request({
        source: gAccount({
          // (2 + 2 + 1 - 0) * 0.5 XLM = 2.5 XLM reserve
          subentryCount: 2,
          numSponsoring: 1,
          numSponsored: 0,
          balances: [{ asset: XLM, balance: 7_500_000n }], // 5_000_000 available
        }),
        amount: 5_000_000n,
        feeStroops: FEE,
      }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('INSUFFICIENT_BALANCE'));
    assert.equal(result.sourceReserveStroops, '25000000');
  });

  it('rejects a credit payment when XLM cannot cover the fee after reserve', () => {
    const result = evaluateReadiness(
      creditRequest({
        source: gAccount({
          balances: [
            { asset: XLM, balance: 10_000_000n }, // all reserved
            { asset: USDC, balance: 50_000_000n, limit: 100_000_000n, authorized: true },
          ],
        }),
      }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('INSUFFICIENT_FEE_RESERVE'));
  });

  it('rejects a missing source account', () => {
    const result = evaluateReadiness(request({ source: gAccount({ exists: false }) }));
    assert.equal(result.ready, false);
    assert.deepEqual(codes(result), ['SOURCE_ACCOUNT_MISSING']);
    assert.equal(result.blockers[0]?.action, 'FUND_SOURCE');
  });

  it('rejects a C account as the transaction source with explicit guidance', () => {
    const result = evaluateReadiness(
      request({ source: cAccount({ address: C_RECIPIENT }) }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('SOURCE_ACCOUNT_KIND_UNSUPPORTED'));
    const blocker = result.blockers.find((entry) => entry.code === 'SOURCE_ACCOUNT_KIND_UNSUPPORTED');
    assert.equal(blocker?.action, 'USE_G_SOURCE');
    assert.match(blocker?.guidance ?? '', /G fee-sponsoring account/);
  });

  it('rejects an insufficient credit asset balance', () => {
    const result = evaluateReadiness(
      creditRequest({
        amount: 60_000_000n,
      }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('INSUFFICIENT_BALANCE'));
  });

  it('rejects missing, unauthorized, and frozen source trustlines', () => {
    const base = gAccount({ balances: [{ asset: XLM, balance: 10n * STROOPS }] });
    const missing = evaluateReadiness(creditRequest({ source: base }));
    assert.ok(codes(missing).includes('SOURCE_TRUSTLINE_MISSING'));

    const unauthorized = evaluateReadiness(
      creditRequest({
        source: gAccount({
          balances: [
            { asset: XLM, balance: 10n * STROOPS },
            { asset: USDC, balance: 50_000_000n, limit: 100_000_000n, authorized: false },
          ],
        }),
      }),
    );
    assert.ok(codes(unauthorized).includes('SOURCE_TRUSTLINE_UNAUTHORIZED'));

    const frozen = evaluateReadiness(
      creditRequest({
        source: gAccount({
          balances: [
            { asset: XLM, balance: 10n * STROOPS },
            {
              asset: USDC,
              balance: 50_000_000n,
              limit: 100_000_000n,
              authorized: true,
              frozen: true,
            },
          ],
        }),
      }),
    );
    assert.ok(codes(frozen).includes('SOURCE_TRUSTLINE_UNAUTHORIZED'));
  });
});

describe('recipient readiness for G and C accounts', () => {
  it('rejects a missing G recipient with a funding action', () => {
    const result = evaluateReadiness(
      request({ recipient: gAccount({ address: G_RECIPIENT, exists: false, balances: [] }) }),
    );
    assert.equal(result.ready, false);
    assert.deepEqual(codes(result), ['RECIPIENT_ACCOUNT_MISSING']);
    assert.equal(result.blockers[0]?.action, 'FUND_RECIPIENT');
  });

  it('rejects a missing credit trustline on the recipient', () => {
    const result = evaluateReadiness(
      creditRequest({
        recipient: gAccount({
          address: G_RECIPIENT,
          balances: [{ asset: XLM, balance: 2n * STROOPS }],
        }),
      }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('RECIPIENT_TRUSTLINE_MISSING'));
    const blocker = result.blockers.find((entry) => entry.code === 'RECIPIENT_TRUSTLINE_MISSING');
    assert.equal(blocker?.action, 'ASK_RECIPIENT_TRUSTLINE');
  });

  it('rejects unauthorized or frozen recipient trustlines', () => {
    const unauthorized = evaluateReadiness(
      creditRequest({
        recipient: gAccount({
          address: G_RECIPIENT,
          balances: [
            { asset: XLM, balance: 2n * STROOPS },
            { asset: USDC, balance: 0n, limit: 100_000_000n, authorized: false },
          ],
        }),
      }),
    );
    assert.ok(codes(unauthorized).includes('RECIPIENT_TRUSTLINE_UNAUTHORIZED'));

    const frozen = evaluateReadiness(
      creditRequest({
        recipient: gAccount({
          address: G_RECIPIENT,
          balances: [
            { asset: XLM, balance: 2n * STROOPS },
            {
              asset: USDC,
              balance: 0n,
              limit: 100_000_000n,
              authorized: true,
              frozen: true,
            },
          ],
        }),
      }),
    );
    assert.ok(codes(frozen).includes('RECIPIENT_TRUSTLINE_UNAUTHORIZED'));
  });

  it('rejects a recipient trustline limit that is too low', () => {
    const result = evaluateReadiness(
      creditRequest({
        recipient: gAccount({
          address: G_RECIPIENT,
          balances: [
            { asset: XLM, balance: 2n * STROOPS },
            { asset: USDC, balance: 90_000_000n, limit: 100_000_000n, authorized: true },
          ],
        }),
      }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('RECIPIENT_TRUSTLINE_LIMIT'));
    const blocker = result.blockers.find((entry) => entry.code === 'RECIPIENT_TRUSTLINE_LIMIT');
    assert.equal(blocker?.action, 'RAISE_TRUSTLINE_LIMIT');
  });

  it('rejects a missing C recipient contract without asking for a trustline', () => {
    const result = evaluateReadiness(
      creditRequest({ recipient: cAccount({ address: C_MISSING, exists: false }) }),
    );
    assert.equal(result.ready, false);
    assert.deepEqual(codes(result), ['RECIPIENT_CONTRACT_MISSING']);
    assert.equal(result.blockers[0]?.action, 'DEPLOY_RECIPIENT_CONTRACT');
  });
});

describe('network, asset, amount, and stale-state rejection', () => {
  it('rejects an unsupported network', () => {
    const result = evaluateReadiness(request({ network: 'public' }));
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('UNSUPPORTED_NETWORK'));
    const blocker = result.blockers.find((entry) => entry.code === 'UNSUPPORTED_NETWORK');
    assert.equal(blocker?.action, 'SWITCH_NETWORK');
  });

  it('rejects an asset outside the accepted policy', () => {
    const result = evaluateReadiness(
      request({
        asset: USDC,
        policy: { supportedNetworks: ['testnet'], supportedAssets: ['native'] },
      }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('UNSUPPORTED_ASSET'));
    const blocker = result.blockers.find((entry) => entry.code === 'UNSUPPORTED_ASSET');
    assert.equal(blocker?.action, 'SELECT_CANONICAL_ASSET');
  });

  it('rejects a credit issuer that does not match the canonical manifest', () => {
    const wrongIssuer: CreditAsset = { kind: 'credit', code: 'USDC', issuer: G_OTHER };
    const result = evaluateReadiness(
      request({
        asset: wrongIssuer,
        policy: {
          ...POLICY,
          supportedAssets: ['native', `USDC:${G_OTHER}`],
        },
      }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('UNSUPPORTED_ASSET'));
    const blocker = result.blockers.find((entry) => entry.code === 'UNSUPPORTED_ASSET');
    assert.match(blocker?.message ?? '', /canonical manifest/);
  });

  it('rejects a canonical contract mismatch', () => {
    const mismatched: WalletAsset = {
      kind: 'native',
      code: 'XLM',
      issuer: null,
      contractId: C_MISSING,
    };
    const result = evaluateReadiness(
      request({
        asset: mismatched,
        policy: { ...POLICY, canonicalContracts: { native: C_CONTRACT } },
      }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('UNSUPPORTED_ASSET'));
  });

  it('rejects malformed assets and non-positive amounts', () => {
    const invalidIssuer = { kind: 'credit', code: 'USDC', issuer: 'G-INVALID' } as WalletAsset;
    const invalidAsset = evaluateReadiness(request({ asset: invalidIssuer }));
    assert.ok(codes(invalidAsset).includes('INVALID_ASSET'));

    const zero = evaluateReadiness(request({ amount: 0n }));
    assert.equal(zero.ready, false);
    assert.ok(codes(zero).includes('INVALID_AMOUNT'));
    assert.equal(zero.blockers.find((entry) => entry.code === 'INVALID_AMOUNT')?.action, 'SET_VALID_AMOUNT');
  });

  it('rejects a stale account snapshot', () => {
    const result = evaluateReadiness(
      request({ source: gAccount({ loadedAt: NOW - 60_001 }) }),
    );
    assert.equal(result.ready, false);
    assert.deepEqual(codes(result), ['STALE_ACCOUNT_SNAPSHOT']);
    assert.equal(result.blockers[0]?.action, 'REFRESH_ACCOUNT');
  });

  it('rejects a snapshot whose address kind does not match its kind field', () => {
    const result = evaluateReadiness(
      request({ recipient: { ...cAccount(), address: G_RECIPIENT } }),
    );
    assert.equal(result.ready, false);
    assert.ok(codes(result).includes('SNAPSHOT_MISMATCH'));
  });
});

describe('assertReadiness and diagnostics', () => {
  it('returns the result for a ready request', () => {
    const result = assertReadiness(request());
    assert.equal(result.ready, true);
  });

  it('throws a structured, redacted error listing every blocker', () => {
    assert.throws(
      () =>
        assertReadiness(
          creditRequest({
            recipient: gAccount({
              address: G_RECIPIENT,
              balances: [{ asset: XLM, balance: 2n * STROOPS }],
            }),
            source: gAccount({ exists: false }),
          }),
        ),
      (error: unknown) => {
        assert.equal(error instanceof WalletReadinessError, true);
        const readinessError = error as WalletReadinessError;
        assert.equal(readinessError.code, 'SOURCE_ACCOUNT_MISSING');
        assert.ok(readinessError.issues.length >= 2);
        const serialized = JSON.stringify(readinessError.toJSON());
        assert.doesNotMatch(serialized, /secret|seed|private/i);
        assert.match(serialized, /SOURCE_ACCOUNT_MISSING/);
        assert.match(serialized, /RECIPIENT_TRUSTLINE_MISSING/);
        return true;
      },
    );
  });

  it('exposes stable asset keys for native, credit, and contract assets', () => {
    assert.equal(walletAssetKey(XLM), 'native');
    assert.equal(walletAssetKey(USDC), `USDC:${G_ISSUER}`);
    assert.equal(walletAssetKey(CONTRACT_ASSET), `contract:${C_CONTRACT}`);
  });
});
