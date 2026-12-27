import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertReadiness: vi.fn(),
  sign: vi.fn(),
  prepare: vi.fn(async () => ({ fee: '200', toXDR: () => 'unsigned' })),
}));

vi.mock('@stellar/stellar-sdk', () => ({
  Networks: {
    TESTNET: 'Test SDF Network ; September 2015',
    STANDALONE: 'Standalone Network ; February 2017',
    PUBLIC: 'Public Global Stellar Network ; September 2015',
  },
  Contract: class { call() { return {}; } },
  TransactionBuilder: class {
    addOperation() { return this; }
    setTimeout() { return this; }
    build() { return {}; }
  },
}));
vi.mock('./walletReadiness', () => ({ assertPaymentReadiness: mocks.assertReadiness }));
vi.mock('./wallet-adapters/capability-adapter', () => ({ signTransactionWithWallet: mocks.sign }));
vi.mock('./wallet-adapters/transaction-explanation', () => ({
  assertExplanationMatchesIntent: vi.fn(),
  explainTransactionEnvelope: vi.fn(() => ({ txHash: 'hash' })),
}));
vi.mock('./soroban', () => ({
  SorobanSimulationError: class extends Error {},
  extractDiagnosticEventBlobs: vi.fn(),
  resolveSorobanRpcUrls: vi.fn(() => []),
  DEFAULT_NETWORK_PASSPHRASE: 'test-network',
  DEFAULT_CONTRACT_ID: 'test-contract',
  getOrCreatePool: vi.fn(() => ({ getAccount: vi.fn(async () => ({})), prepareTransaction: mocks.prepare })),
}));
vi.mock('./xdrDecode', () => ({ decodeSimulationError: vi.fn() }));
vi.mock('./walletAuthority', () => ({ authorizeProtectedAction: vi.fn() }));

import { submitGenericSorobanTx } from './sorobanTxHelpers';

describe('Soroban payment readiness', () => {
  it('uses the prepared transaction fee and refuses to sign when readiness fails', async () => {
    const failure = new Error('insufficient funds');
    mocks.assertReadiness.mockRejectedValueOnce(failure);
    const readiness = { network: 'testnet', amount: 1n } as never;
    await expect(submitGenericSorobanTx({
      methodName: 'fund', args: [], signerAddress: 'GSIGNER', readiness,
      contractId: 'test-contract', networkPassphrase: 'test-network', onPreview: async () => true,
    })).rejects.toBe(failure);
    expect(mocks.assertReadiness).toHaveBeenCalledWith({
      network: 'testnet', amount: 1n, sourceAddress: 'GSIGNER', feeStroops: 200n,
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});
