import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PUBLIC_NETWORK_PASSPHRASE,
  TESTNET_NETWORK_PASSPHRASE,
  WalletSessionCoordinator,
  WalletSessionError,
} from '../../../packages/wallet/src/index.ts';

const ALICE = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const BOB = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

const mocks = vi.hoisted(() => ({
  signPayloadWithFreighter: vi.fn(),
  assertReadiness: vi.fn(),
  signTx: vi.fn(),
  sendTx: vi.fn(),
  getTx: vi.fn(),
  prepare: vi.fn(),
  authorizeProtectedAction: vi.fn(),
  freighterIsConnected: vi.fn(),
  freighterRequestAccess: vi.fn(),
  freighterGetAddress: vi.fn(),
  freighterGetNetwork: vi.fn(),
}));

vi.mock('@stellar/stellar-sdk', () => ({
  Networks: {
    TESTNET: 'Test SDF Network ; September 2015',
    STANDALONE: 'Standalone Network ; February 2017',
    PUBLIC: 'Public Global Stellar Network ; September 2015',
  },
  rpc: {
    Api: {
      GetTransactionStatus: {
        NOT_FOUND: 'NOT_FOUND',
        SUCCESS: 'SUCCESS',
        FAILED: 'FAILED',
      },
    },
  },
  Contract: class {
    call() {
      return {};
    }
  },
  TransactionBuilder: class {
    addOperation() {
      return this;
    }
    setTimeout() {
      return this;
    }
    build() {
      return {};
    }
    static fromXDR(xdr: string) {
      // A signed transaction knows its own hash before it is sent.
      return { xdr, hash: () => ({ toString: () => 'abc123def456' }), timeBounds: null };
    }
  },
}));

vi.mock('@stellar/freighter-api', () => ({
  isConnected: mocks.freighterIsConnected,
  requestAccess: mocks.freighterRequestAccess,
  getAddress: mocks.freighterGetAddress,
  getNetwork: mocks.freighterGetNetwork,
}));

vi.mock('./crypto', () => ({
  signPayloadWithFreighter: mocks.signPayloadWithFreighter,
}));

vi.mock('./walletReadiness', () => ({
  assertPaymentReadiness: mocks.assertReadiness,
}));

vi.mock('./wallet-adapters/capability-adapter', () => ({
  signTransactionWithWallet: mocks.signTx,
}));

vi.mock('./wallet-adapters/transaction-explanation', () => ({
  TransactionExplanationError: class extends Error { code = 'INTENT_MISMATCH'; },
  assertExplanationMatchesIntent: vi.fn(),
  explainTransactionEnvelope: vi.fn(() => ({
    txHash: 'deadbeef',
    feeStroops: '200',
    hasUnsupportedOperations: false,
    hasUnsupportedAssets: false,
    uncertaintyWarnings: [],
    operations: [{
      kind: 'contract_call',
      recipient: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      transfer: { assetId: 'native', assetCode: 'XLM', amountRaw: '10000000', decimals: 7, assetSupported: true },
      authorizedTransfers: [],
    }],
  })),
}));

vi.mock('./soroban', () => ({
  SorobanSimulationError: class extends Error {},
  extractDiagnosticEventBlobs: vi.fn(() => []),
  resolveSorobanRpcUrls: vi.fn(() => ['https://soroban-testnet.stellar.org']),
  DEFAULT_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  DEFAULT_CONTRACT_ID: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  getOrCreatePool: vi.fn(() => ({
    getAccount: vi.fn(async () => ({ accountId: () => ALICE })),
    prepareTransaction: mocks.prepare,
    sendTransaction: mocks.sendTx,
    getTransaction: mocks.getTx,
  })),
}));

vi.mock('./xdrDecode', () => ({ decodeSimulationError: vi.fn(() => ({})) }));
vi.mock('./walletAuthority', () => ({ authorizeProtectedAction: mocks.authorizeProtectedAction }));

import { signInWithFreighter } from './walletSession';
import { submitAuthorizedSorobanTx, submitGenericSorobanTx } from './sorobanTxHelpers';
import { WalletConnectionError, connectWithFreighter, watchWalletChanges } from './wallet';

describe('frontend wallet session synchronization (PACT-064)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prepare.mockResolvedValue({ fee: '200', toXDR: () => 'unsigned-xdr' });
    mocks.signTx.mockResolvedValue('signed-xdr');
    mocks.sendTx.mockResolvedValue({ status: 'PENDING', hash: 'abc123def456' });
    mocks.getTx.mockResolvedValue({ status: 'SUCCESS' });
    mocks.authorizeProtectedAction.mockResolvedValue({
      authorityVersion: 1,
      credentialId: 'cred-12345678',
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('connectWithFreighter returns network metadata and fails closed on mainnet passphrase', async () => {
    vi.stubGlobal('window', { freighter: {} });
    mocks.freighterRequestAccess.mockResolvedValueOnce({ address: ALICE });
    mocks.freighterGetNetwork.mockResolvedValueOnce({
      network: 'TESTNET',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });

    const ok = await connectWithFreighter();
    expect(ok).toEqual({
      address: ALICE,
      provider: 'freighter',
      network: 'TESTNET',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });

    // Spoofed network name with mainnet passphrase must still fail closed.
    mocks.freighterRequestAccess.mockResolvedValueOnce({ address: ALICE });
    mocks.freighterGetNetwork.mockResolvedValueOnce({
      network: 'TESTNET',
      networkPassphrase: PUBLIC_NETWORK_PASSPHRASE,
    });

    await expect(connectWithFreighter()).rejects.toMatchObject({
      name: WalletConnectionError.name,
      code: 'NETWORK_MISMATCH',
    });
  });

  it('watchWalletChanges delivers live state updates and stops after unsubscribe', async () => {
    vi.useFakeTimers();
    try {
      const seen: Array<string | null> = [];
      let current: string | null = ALICE;
      const stop = watchWalletChanges({
        intervalMs: 100,
        readState: async () => ({
          address: current,
          network: 'TESTNET',
          networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        }),
        onState: (state) => seen.push(state.address),
      });

      await vi.advanceTimersByTimeAsync(110);
      current = BOB;
      await vi.advanceTimersByTimeAsync(110);
      stop();
      current = null;
      await vi.advanceTimersByTimeAsync(300);

      expect(seen).toEqual([ALICE, BOB]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('signInWithFreighter rejects stale completion if account changes before verify returns', async () => {
    const session = new WalletSessionCoordinator();
    session.syncWallet({
      address: ALICE,
      provider: 'freighter',
      network: 'TESTNET',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });
    const aliceEpoch = session.getSnapshot().epoch;

    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).endsWith('/auth/challenge')) {
        return {
          ok: true,
          json: async () => ({ challengeId: 'ch-1', message: 'sign-me' }),
        };
      }
      // Simulate user switching to Bob before /auth/verify resolves.
      session.syncWallet({
        address: BOB,
        provider: 'freighter',
        network: 'TESTNET',
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      });
      return {
        ok: true,
        json: async () => ({ token: 'alice-token', subject: { linkedAddresses: [] } }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    mocks.signPayloadWithFreighter.mockResolvedValueOnce({
      signatureBytes: new Uint8Array([1, 2, 3]),
      signerAddress: ALICE,
    });

    await expect(
      signInWithFreighter(ALICE, {
        expectedEpoch: aliceEpoch,
        expectedNetworkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        session,
      }),
    ).rejects.toMatchObject({
      name: WalletSessionError.name,
      code: 'STALE_SESSION',
    });
  });

  it('submitGenericSorobanTx aborts before signing when wallet switches during simulation', async () => {
    const session = new WalletSessionCoordinator();
    session.syncWallet({
      address: ALICE,
      provider: 'freighter',
      network: 'TESTNET',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });
    const epoch = session.getSnapshot().epoch;

    mocks.prepare.mockImplementationOnce(async () => {
      session.syncWallet({
        address: BOB,
        provider: 'freighter',
        network: 'TESTNET',
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      });
      return { fee: '200', toXDR: () => 'unsigned-xdr' };
    });

    await expect(
      submitGenericSorobanTx({
        methodName: 'fund',
        args: [],
        signerAddress: ALICE,
        walletProvider: 'freighter',
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        session,
        expectedSessionEpoch: epoch,
        onPreview: async () => true,
        previewIntent: {
          token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
          amounts: [{ label: 'Amount', amountRaw: '10000000' }],
          destination: BOB,
        },
      }),
    ).rejects.toMatchObject({ code: 'STALE_SESSION' });

    expect(mocks.signTx).not.toHaveBeenCalled();
    expect(mocks.sendTx).not.toHaveBeenCalled();
  });

  it('submitGenericSorobanTx aborts before submission when wallet switches during signing popup', async () => {
    const session = new WalletSessionCoordinator();
    session.syncWallet({
      address: ALICE,
      provider: 'freighter',
      network: 'TESTNET',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });
    const epoch = session.getSnapshot().epoch;

    mocks.signTx.mockImplementationOnce(async () => {
      session.syncWallet({
        address: ALICE,
        provider: 'freighter',
        network: 'PUBLIC',
        networkPassphrase: PUBLIC_NETWORK_PASSPHRASE,
      });
      return 'signed-xdr';
    });

    await expect(
      submitGenericSorobanTx({
        methodName: 'fund',
        args: [],
        signerAddress: ALICE,
        walletProvider: 'freighter',
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        session,
        expectedSessionEpoch: epoch,
        onPreview: async () => true,
        previewIntent: {
          token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
          amounts: [{ label: 'Amount', amountRaw: '10000000' }],
          destination: BOB,
        },
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_NETWORK' });

    expect(mocks.sendTx).not.toHaveBeenCalled();
  });

  it('submitGenericSorobanTx blocks duplicate submission and unsupported asset, then succeeds on retry', async () => {
    const session = new WalletSessionCoordinator();
    session.syncWallet({
      address: ALICE,
      provider: 'freighter',
      network: 'TESTNET',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });
    const epoch = session.getSnapshot().epoch;

    await expect(
      submitGenericSorobanTx({
        methodName: 'fund',
        args: [],
        signerAddress: ALICE,
        walletProvider: 'freighter',
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        session,
        expectedSessionEpoch: epoch,
        onPreview: async () => true,
        previewIntent: {
          token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
          amounts: [{ label: 'Amount', amountRaw: '10000000' }],
          destination: BOB,
        },
        assetId: 'CUNSUPPORTED',
        allowedAssets: ['native'],
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_ASSET' });
    expect(mocks.signTx).not.toHaveBeenCalled();

    let releaseSign!: () => void;
    mocks.signTx.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseSign = () => resolve('signed-xdr');
        }),
    );

    const first = submitGenericSorobanTx({
      methodName: 'fund',
      args: [],
      signerAddress: ALICE,
      walletProvider: 'freighter',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      session,
      expectedSessionEpoch: epoch,
      onPreview: async () => true,
      previewIntent: {
        token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
        amounts: [{ label: 'Amount', amountRaw: '10000000' }],
        destination: BOB,
      },
      operationKey: 'fund-pact-42',
    });

    await vi.waitFor(() => expect(mocks.signTx).toHaveBeenCalledTimes(1));

    await expect(
      submitGenericSorobanTx({
        methodName: 'fund',
        args: [],
        signerAddress: ALICE,
        walletProvider: 'freighter',
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        session,
        expectedSessionEpoch: epoch,
        onPreview: async () => true,
        previewIntent: {
          token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
          amounts: [{ label: 'Amount', amountRaw: '10000000' }],
          destination: BOB,
        },
        operationKey: 'fund-pact-42',
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_SUBMISSION' });

    releaseSign();
    const res = await first;
    expect(res).toEqual({ hash: 'abc123def456', status: 'SUCCESS' });
  });

  it('submitAuthorizedSorobanTx aborts if session changes during authority grant', async () => {
    const session = new WalletSessionCoordinator();
    session.syncWallet({
      address: ALICE,
      provider: 'freighter',
      network: 'TESTNET',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });
    const epoch = session.getSnapshot().epoch;

    mocks.authorizeProtectedAction.mockImplementationOnce(async () => {
      session.syncWallet({
        address: BOB,
        provider: 'freighter',
        network: 'TESTNET',
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      });
      return { authorityVersion: 1, credentialId: 'cred-12345678' };
    });

    await expect(
      submitAuthorizedSorobanTx({
        action: 'commitment.create',
        payload: { pactId: '42' },
        methodName: 'create_commitment',
        args: [],
        signerAddress: ALICE,
        walletProvider: 'freighter',
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        session,
        expectedSessionEpoch: epoch,
        onPreview: async () => true,
        previewIntent: {
          token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
          amounts: [{ label: 'Amount', amountRaw: '10000000' }],
          destination: BOB,
        },
      }),
    ).rejects.toMatchObject({ code: 'STALE_SESSION' });

    expect(mocks.signTx).not.toHaveBeenCalled();
    expect(mocks.sendTx).not.toHaveBeenCalled();
  });
});
