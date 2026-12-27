import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';

import { PACTUM_NETWORK_PASSPHRASE, type WalletProvider } from '../wallet';

// The Wallets Kit, its modules and the two non-kit signing paths are all stubbed so the tests
// exercise the capability boundary in isolation against deterministic fixtures — no browser
// extension, hardware device, or network is involved.
const mocks = vi.hoisted(() => ({
  init: vi.fn(),
  setWallet: vi.fn(),
  signTransaction: vi.fn(),
  signAuthEntry: vi.fn(),
  signMessage: vi.fn(),
  albedoSignMessage: vi.fn(),
  ledgerSign: vi.fn(),
  web3authSign: vi.fn(),
}));

vi.mock('@albedo-link/intent', () => ({ default: { signMessage: mocks.albedoSignMessage } }));

vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: {
    init: mocks.init,
    setWallet: mocks.setWallet,
    signTransaction: mocks.signTransaction,
    signAuthEntry: mocks.signAuthEntry,
    signMessage: mocks.signMessage,
  },
}));

vi.mock('@creit.tech/stellar-wallets-kit/modules/varial', () => ({
  VARIAL_ID: 'varial',
  VarialModule: class VarialModule {},
}));

vi.mock('@creit.tech/stellar-wallets-kit/modules/albedo', () => ({
  ALBEDO_ID: 'albedo',
  AlbedoModule: class AlbedoModule {},
}));

vi.mock('./ledger-adapter', () => ({
  signTransactionWithLedger: mocks.ledgerSign,
}));

vi.mock('../web3auth', () => ({
  signTransactionWithWeb3Auth: mocks.web3authSign,
}));

import {
  WALLET_CAPABILITIES,
  UnsupportedWalletCapabilityError,
  WalletNetworkError,
  __resetCapabilityAdapterForTests,
  assertWalletCapability,
  getWalletCapabilities,
  signAuthEntryWithWallet,
  signMessageWithWallet,
  signTransactionWithWallet,
  supportsWalletCapability,
} from './capability-adapter';

// Deterministic fixtures.
const ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF5';
const UNSIGNED_XDR = 'AAAAAgAAAAB-fixture-unsigned-envelope-xdr';
const SIGNED_FREIGHTER_XDR = 'AAAAAgAAAAB-fixture-signed-by-freighter';
const SIGNED_ALBEDO_XDR = 'AAAAAgAAAAB-fixture-signed-by-albedo';
const SIGNED_LEDGER_XDR = 'AAAAAgAAAAB-fixture-signed-by-ledger';
const SIGNED_WEB3AUTH_XDR = 'AAAAAgAAAAB-fixture-signed-by-web3auth';
const FOREIGN_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

const NO_CAPABILITIES = { transaction: false, authEntry: false, message: false };

beforeEach(() => {
  vi.resetAllMocks();
  __resetCapabilityAdapterForTests();

  mocks.signTransaction.mockResolvedValue({
    signedTxXdr: SIGNED_FREIGHTER_XDR,
    signerAddress: ADDRESS,
  });
  mocks.signAuthEntry.mockResolvedValue({
    signedAuthEntry: 'fixture-signed-auth-entry',
    signerAddress: ADDRESS,
  });
  mocks.signMessage.mockResolvedValue({
    signedMessage: 'fixture-signed-message-b64',
    signerAddress: ADDRESS,
  });
  mocks.ledgerSign.mockResolvedValue(SIGNED_LEDGER_XDR);
  mocks.web3authSign.mockReturnValue(SIGNED_WEB3AUTH_XDR);
});

describe('capability table', () => {
  it('declares freighter as the only fully-capable provider', () => {
    expect(WALLET_CAPABILITIES.freighter).toEqual({
      transaction: true,
      authEntry: true,
      message: true,
    });
    expect(WALLET_CAPABILITIES.albedo.message).toBe(true);
    for (const provider of ['ledger', 'web3auth'] as const) {
      expect(WALLET_CAPABILITIES[provider]).toEqual({
        transaction: true,
        authEntry: false,
        message: false,
      });
    }
  });

  it('fails closed for a disconnected or unrecognised provider', () => {
    expect(getWalletCapabilities(null)).toEqual(NO_CAPABILITIES);
    expect(getWalletCapabilities(undefined)).toEqual(NO_CAPABILITIES);
    const unknown = 'mystery-wallet' as WalletProvider;
    expect(getWalletCapabilities(unknown)).toEqual(NO_CAPABILITIES);
    expect(supportsWalletCapability(unknown, 'transaction')).toBe(false);
  });

  it('throws a typed error carrying the provider and capability', () => {
    expect(() => assertWalletCapability('ledger', 'message')).toThrow(
      UnsupportedWalletCapabilityError,
    );
    try {
      assertWalletCapability('ledger', 'authEntry');
      throw new Error('expected assertWalletCapability to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(UnsupportedWalletCapabilityError);
      const typed = err as UnsupportedWalletCapabilityError;
      expect(typed.provider).toBe('ledger');
      expect(typed.capability).toBe('authEntry');
      expect(typed.code).toBe('UNSUPPORTED_CAPABILITY');
    }
  });
});

describe('transaction signing boundary', () => {
  it('uses the pinned canonical network passphrase (deterministic fixture)', () => {
    expect(PACTUM_NETWORK_PASSPHRASE).toBe(Networks.TESTNET);
    expect(PACTUM_NETWORK_PASSPHRASE).not.toBe(FOREIGN_PASSPHRASE);
  });

  it('signs freighter transactions through the kit and selects the varial module', async () => {
    const signed = await signTransactionWithWallet('freighter', UNSIGNED_XDR, {
      address: ADDRESS,
    });

    expect(signed).toBe(SIGNED_FREIGHTER_XDR);
    expect(mocks.setWallet).toHaveBeenCalledWith('varial');
    expect(mocks.signTransaction).toHaveBeenCalledWith(UNSIGNED_XDR, {
      networkPassphrase: PACTUM_NETWORK_PASSPHRASE,
      address: ADDRESS,
    });
    expect(mocks.init).toHaveBeenCalledTimes(1);
  });

  it('signs albedo transactions with the albedo module, never the freighter signer', async () => {
    mocks.signTransaction.mockResolvedValueOnce({
      signedTxXdr: SIGNED_ALBEDO_XDR,
      signerAddress: ADDRESS,
    });

    const signed = await signTransactionWithWallet('albedo', UNSIGNED_XDR, {
      address: ADDRESS,
    });

    expect(signed).toBe(SIGNED_ALBEDO_XDR);
    expect(mocks.setWallet).toHaveBeenCalledWith('albedo');
  });

  it('preserves the ledger provider on its existing adapter, bypassing the kit', async () => {
    const signed = await signTransactionWithWallet('ledger', UNSIGNED_XDR, {
      address: ADDRESS,
    });

    expect(signed).toBe(SIGNED_LEDGER_XDR);
    expect(mocks.ledgerSign).toHaveBeenCalledWith(UNSIGNED_XDR, PACTUM_NETWORK_PASSPHRASE);
    expect(mocks.setWallet).not.toHaveBeenCalled();
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it('preserves the web3auth provider on its local keypair signer, bypassing the kit', async () => {
    const signed = await signTransactionWithWallet('web3auth', UNSIGNED_XDR, {
      address: ADDRESS,
    });

    expect(signed).toBe(SIGNED_WEB3AUTH_XDR);
    expect(mocks.web3authSign).toHaveBeenCalledWith(UNSIGNED_XDR, PACTUM_NETWORK_PASSPHRASE);
    expect(mocks.setWallet).not.toHaveBeenCalled();
  });

  it('re-selects the module on every call so no stale provider is reused', async () => {
    await signTransactionWithWallet('freighter', UNSIGNED_XDR, { address: ADDRESS });
    await signTransactionWithWallet('albedo', UNSIGNED_XDR, { address: ADDRESS });

    expect(mocks.setWallet.mock.calls.map((call) => call[0])).toEqual(['varial', 'albedo']);
  });

  it('propagates a provider rejection and still signs on retry (no cached failure)', async () => {
    mocks.signTransaction.mockRejectedValueOnce(new Error('user rejected in wallet'));

    await expect(
      signTransactionWithWallet('freighter', UNSIGNED_XDR, { address: ADDRESS }),
    ).rejects.toThrow('user rejected in wallet');

    await expect(
      signTransactionWithWallet('freighter', UNSIGNED_XDR, { address: ADDRESS }),
    ).resolves.toBe(SIGNED_FREIGHTER_XDR);
  });

  it('does not deduplicate: each call independently requests a signature', async () => {
    await signTransactionWithWallet('freighter', UNSIGNED_XDR, { address: ADDRESS });
    await signTransactionWithWallet('freighter', UNSIGNED_XDR, { address: ADDRESS });

    expect(mocks.signTransaction).toHaveBeenCalledTimes(2);
  });

  it('fails closed for a non-canonical network without touching the wallet', async () => {
    await expect(
      signTransactionWithWallet('freighter', UNSIGNED_XDR, {
        address: ADDRESS,
        networkPassphrase: FOREIGN_PASSPHRASE,
      }),
    ).rejects.toBeInstanceOf(WalletNetworkError);

    expect(mocks.signTransaction).not.toHaveBeenCalled();
    expect(mocks.setWallet).not.toHaveBeenCalled();
  });

  it('normalises a kit -3 rejection into a typed unsupported error', async () => {
    mocks.signTransaction.mockRejectedValueOnce({
      code: -3,
      message: 'Varial does not support the "signTransaction" function',
    });

    await expect(
      signTransactionWithWallet('freighter', UNSIGNED_XDR, { address: ADDRESS }),
    ).rejects.toBeInstanceOf(UnsupportedWalletCapabilityError);
  });

  it('treats an empty signed envelope as a failure', async () => {
    mocks.signTransaction.mockResolvedValueOnce({ signedTxXdr: '', signerAddress: ADDRESS });

    await expect(
      signTransactionWithWallet('freighter', UNSIGNED_XDR, { address: ADDRESS }),
    ).rejects.toThrow(/empty signed transaction/);
  });
});

describe('auth entry and message boundaries', () => {
  it('signs Albedo messages for the requested account', async () => {
    const hex = 'ab'.repeat(64);
    mocks.albedoSignMessage.mockResolvedValueOnce({ pubkey: ADDRESS, message_signature: hex });
    const result = await signMessageWithWallet('albedo', 'fixture-message', { address: ADDRESS });
    expect(result.signedMessage).toBe(Buffer.from(hex, 'hex').toString('base64'));
    expect(mocks.albedoSignMessage).toHaveBeenCalledWith({ message: 'fixture-message', pubkey: ADDRESS });
    mocks.albedoSignMessage.mockResolvedValueOnce({ pubkey: 'other', message_signature: hex });
    await expect(signMessageWithWallet('albedo', 'fixture-message', { address: ADDRESS })).rejects.toThrow();
  });

  it('signs an auth entry for a provider that supports it', async () => {
    const signed = await signAuthEntryWithWallet('freighter', 'fixture-auth-entry-xdr', {
      address: ADDRESS,
    });

    expect(signed).toBe('fixture-signed-auth-entry');
    expect(mocks.signAuthEntry).toHaveBeenCalledWith('fixture-auth-entry-xdr', {
      networkPassphrase: PACTUM_NETWORK_PASSPHRASE,
      address: ADDRESS,
    });
  });

  it('signs a message for a provider that supports it', async () => {
    const result = await signMessageWithWallet('freighter', 'fixture-message', {
      address: ADDRESS,
    });

    expect(result).toEqual({
      signedMessage: 'fixture-signed-message-b64',
      signerAddress: ADDRESS,
    });
  });

  it('fails closed for an unsupported capability before touching the wallet', async () => {
    await expect(
      signMessageWithWallet('ledger', 'fixture-message', { address: ADDRESS }),
    ).rejects.toBeInstanceOf(UnsupportedWalletCapabilityError);

    await expect(
      signAuthEntryWithWallet('ledger', 'fixture-auth-entry-xdr', { address: ADDRESS }),
    ).rejects.toBeInstanceOf(UnsupportedWalletCapabilityError);

    expect(mocks.setWallet).not.toHaveBeenCalled();
    expect(mocks.signMessage).not.toHaveBeenCalled();
    expect(mocks.signAuthEntry).not.toHaveBeenCalled();
  });
});
