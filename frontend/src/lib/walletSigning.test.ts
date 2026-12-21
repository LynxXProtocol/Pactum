import { describe, expect, it } from 'vitest';
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  WalletSigningError,
  WalletSigningGuard,
  type TransactionSigner,
} from '../../../packages/wallet/src/index.ts';
import {
  createProviderSigners,
  fingerprintTransactionXdr,
  verifySignedTransactionXdr,
} from './walletSigning';

// Deterministic test-only keypair. No real account or secret is involved.
const SIGNER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
const OTHER_SIGNER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8));

function makeUnsignedTx(amount = '1.0000000'): string {
  const account = new Account(SIGNER.publicKey(), '100');
  return new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: OTHER_SIGNER.publicKey(),
        asset: Asset.native(),
        amount,
      }),
    )
    .setTimeout(60)
    .build()
    .toXDR();
}

function signWith(xdr: string, keypair: Keypair): string {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
  tx.sign(keypair);
  return tx.toXDR();
}

describe('wallet transaction verification', () => {
  it('fails closed when passkey transaction signing is unavailable', async () => {
    await expect(createProviderSigners().passkey.signTransaction({
      unsignedXdr: makeUnsignedTx(),
      signerAddress: SIGNER.publicKey(),
      networkPassphrase: Networks.TESTNET,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_PROVIDER' });
  });

  it('produces a stable canonical hash before and after signing', () => {
    const unsigned = makeUnsignedTx();
    const signed = signWith(unsigned, SIGNER);
    const unsignedHash = fingerprintTransactionXdr(unsigned, Networks.TESTNET);
    const signedHash = fingerprintTransactionXdr(signed, Networks.TESTNET);
    expect(signedHash).toBe(unsignedHash);
    expect(unsignedHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('accepts a valid signature from the connected signer', () => {
    const unsigned = makeUnsignedTx();
    const signed = signWith(unsigned, SIGNER);
    const expectedHash = fingerprintTransactionXdr(unsigned, Networks.TESTNET);
    const check = verifySignedTransactionXdr({
      unsignedXdr: unsigned,
      signedXdr: signed,
      signerAddress: SIGNER.publicKey(),
      networkPassphrase: Networks.TESTNET,
      expectedHash,
    });
    expect(check).toEqual({
      canonicalHash: expectedHash,
      signerMatches: true,
      signatureValid: true,
    });
  });

  it('rejects a signature from a different account', () => {
    const unsigned = makeUnsignedTx();
    const signed = signWith(unsigned, OTHER_SIGNER);
    const expectedHash = fingerprintTransactionXdr(unsigned, Networks.TESTNET);
    const check = verifySignedTransactionXdr({
      unsignedXdr: unsigned,
      signedXdr: signed,
      signerAddress: SIGNER.publicKey(),
      networkPassphrase: Networks.TESTNET,
      expectedHash,
    });
    expect(check.signerMatches).toBe(false);
    expect(check.signatureValid).toBe(false);
  });

  it('rejects a signed transaction whose economic intent changed', () => {
    const unsigned = makeUnsignedTx('1.0000000');
    const tampered = signWith(makeUnsignedTx('2.0000000'), SIGNER);
    const expectedHash = fingerprintTransactionXdr(unsigned, Networks.TESTNET);
    const check = verifySignedTransactionXdr({
      unsignedXdr: unsigned,
      signedXdr: tampered,
      signerAddress: SIGNER.publicKey(),
      networkPassphrase: Networks.TESTNET,
      expectedHash,
    });
    expect(check.canonicalHash).not.toBe(expectedHash);
  });
});

describe('WalletSigningGuard with real Stellar XDR', () => {
  function makeGuard(signTransaction: TransactionSigner['signTransaction']) {
    return new WalletSigningGuard(
      {
        expectedNetworkPassphrase: Networks.TESTNET,
        signers: { albedo: { signTransaction } },
        fingerprintTransaction: ({ xdr, networkPassphrase }) =>
          fingerprintTransactionXdr(xdr, networkPassphrase),
        verifySignedTransaction: verifySignedTransactionXdr,
      },
      {
        isMobile: true,
        hasWebUSB: false,
        hasWebBluetooth: false,
        hasFreighterExtension: false,
        socialLoginConfigured: true,
      },
    );
  }

  it('blocks an Albedo-style signed response that changed the payment amount', async () => {
    const unsigned = makeUnsignedTx('1.0000000');
    const canonicalHash = fingerprintTransactionXdr(unsigned, Networks.TESTNET);
    const guard = makeGuard(async () => ({
      signedXdr: signWith(makeUnsignedTx('2.0000000'), SIGNER),
      signerAddress: SIGNER.publicKey(),
    }));

    await expect(
      guard.sign({
        intentId: 'intent-tampered',
        provider: 'albedo',
        signerAddress: SIGNER.publicKey(),
        networkPassphrase: Networks.TESTNET,
        unsignedXdr: unsigned,
        canonicalHash,
      }),
    ).rejects.toMatchObject({ code: 'INTENT_MISMATCH' });
  });

  it('accepts a correctly signed Albedo-style response on a mobile environment', async () => {
    const unsigned = makeUnsignedTx();
    const canonicalHash = fingerprintTransactionXdr(unsigned, Networks.TESTNET);
    const guard = makeGuard(async () => ({
      signedXdr: signWith(unsigned, SIGNER),
      signerAddress: SIGNER.publicKey(),
    }));

    const outcome = await guard.sign({
      intentId: 'intent-valid',
      provider: 'albedo',
      signerAddress: SIGNER.publicKey(),
      networkPassphrase: Networks.TESTNET,
      unsignedXdr: unsigned,
      canonicalHash,
    });
    expect(outcome.reused).toBe(false);
    expect(outcome.signedXdr).toBe(signWith(unsigned, SIGNER));
  });

  it('exposes safe structured errors for unsupported providers', async () => {
    const unsigned = makeUnsignedTx();
    const guard = makeGuard(async () => {
      throw new Error('should not sign');
    });
    await expect(
      guard.sign({
        intentId: 'intent-unsupported',
        provider: 'unknown' as 'albedo',
        signerAddress: SIGNER.publicKey(),
        networkPassphrase: Networks.TESTNET,
        unsignedXdr: unsigned,
        canonicalHash: fingerprintTransactionXdr(unsigned, Networks.TESTNET),
      }),
    ).rejects.toBeInstanceOf(WalletSigningError);
  });
});
