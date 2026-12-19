import {
  FeeBumpTransaction,
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { signTransaction as freighterSignTransaction } from '@stellar/freighter-api';
import {
  WalletSigningError,
  WalletSigningGuard,
  detectWalletEnvironment,
  type SignedTransactionCheck,
  type TransactionSigner,
  type WalletEnvironment,
  type WalletProviderId,
} from '../../../packages/wallet/src/index.ts';
import { PACTUM_NETWORK_PASSPHRASE, type WalletProvider } from './wallet';
import { signTransactionWithLedger } from './wallet-adapters/ledger-adapter';

type StellarTransaction = Transaction | FeeBumpTransaction;

function parseTransaction(xdr: string, networkPassphrase: string): StellarTransaction {
  return TransactionBuilder.fromXDR(xdr, networkPassphrase) as StellarTransaction;
}

/**
 * Canonical transaction hash used to bind the displayed intent to the exact
 * transaction the wallet is asked to sign. Signatures are not part of this
 * hash, so the same value must hold before and after signing.
 */
export function fingerprintTransactionXdr(xdr: string, networkPassphrase: string): string {
  return parseTransaction(xdr, networkPassphrase).hash().toString('hex');
}

function signedBy(
  tx: StellarTransaction,
  keypair: Keypair,
): { signerMatches: boolean; signatureValid: boolean } {
  const rawPublicKey = keypair.rawPublicKey();
  const expectedHint = rawPublicKey.subarray(rawPublicKey.length - 4);
  const matchingHint = tx.signatures.some((signature) =>
    Buffer.from(signature.hint()).equals(expectedHint),
  );
  if (!matchingHint) {
    return { signerMatches: false, signatureValid: false };
  }
  const transactionHash = tx.hash();
  const signatureValid = tx.signatures.some(
    (signature) =>
      Buffer.from(signature.hint()).equals(expectedHint) &&
      keypair.verify(transactionHash, signature.signature()),
  );
  return { signerMatches: true, signatureValid };
}

/**
 * Verifies that a wallet-signed envelope is the same canonical transaction
 * that was displayed to the user and carries a valid signature from the
 * connected signer. Fails closed on any mismatch.
 */
export function verifySignedTransactionXdr(input: {
  unsignedXdr: string;
  signedXdr: string;
  signerAddress: string;
  networkPassphrase: string;
  expectedHash: string;
}): SignedTransactionCheck {
  const unsignedTx = parseTransaction(input.unsignedXdr, input.networkPassphrase);
  const signedTx = parseTransaction(input.signedXdr, input.networkPassphrase);
  const unsignedHash = unsignedTx.hash().toString('hex');
  const signedHash = signedTx.hash().toString('hex');

  if (unsignedHash !== input.expectedHash || signedHash !== input.expectedHash) {
    return { canonicalHash: signedHash, signerMatches: false, signatureValid: false };
  }

  let keypair: Keypair;
  try {
    keypair = Keypair.fromPublicKey(input.signerAddress);
  } catch {
    return { canonicalHash: signedHash, signerMatches: false, signatureValid: false };
  }

  const signature = signedBy(signedTx, keypair);
  return { canonicalHash: signedHash, ...signature };
}

function createFreighterSigner(): TransactionSigner {
  return {
    async signTransaction({ unsignedXdr, signerAddress, networkPassphrase }) {
      const signResult = await freighterSignTransaction(unsignedXdr, {
        networkPassphrase,
        address: signerAddress,
      });
      if (typeof signResult === 'string') {
        return { signedXdr: signResult, signerAddress };
      }
      if (signResult && typeof signResult === 'object') {
        const result = signResult as {
          error?: unknown;
          signedTxXdr?: string;
          signedXdr?: string;
          signedTransaction?: string;
          signerAddress?: string;
        };
        if (result.error) {
          throw new Error(`Freighter signing rejected: ${String(result.error)}`);
        }
        const signedXdr =
          result.signedTxXdr || result.signedXdr || result.signedTransaction || '';
        return { signedXdr, signerAddress: result.signerAddress || signerAddress };
      }
      return { signedXdr: '', signerAddress };
    },
  };
}

function createAlbedoSigner(): TransactionSigner {
  return {
    async signTransaction({ unsignedXdr, signerAddress, networkPassphrase }) {
      const { default: albedo } = await import('@albedo-link/intent');
      const albedoNetwork = networkPassphrase === Networks.TESTNET ? 'testnet' : networkPassphrase;
      const result = await albedo.tx({
        xdr: unsignedXdr,
        pubkey: signerAddress,
        network: albedoNetwork,
        submit: false,
      });
      if (!result || !result.signed_envelope_xdr) {
        throw new Error('Albedo signing was rejected or cancelled.');
      }
      const returnedNetwork = typeof result.network === 'string' ? result.network.trim() : '';
      if (returnedNetwork) {
        const normalized = returnedNetwork.toLowerCase();
        const accepted =
          normalized === 'testnet' ||
          normalized === 'test' ||
          normalized === 'standalone' ||
          normalized === networkPassphrase.toLowerCase();
        if (!accepted) {
          throw new WalletSigningError(
            'NETWORK_MISMATCH',
            'Albedo signed on a different Stellar network.',
            {
              provider: 'albedo',
              method: 'transaction',
              details: { returnedNetwork },
              actions: ['Switch Albedo to Stellar Testnet and rebuild the transaction.'],
            },
          );
        }
      }
      const returnedPubkey = (result as unknown as { pubkey?: unknown }).pubkey;
      const returnedAddress =
        typeof returnedPubkey === 'string' ? returnedPubkey : signerAddress;
      return { signedXdr: result.signed_envelope_xdr, signerAddress: returnedAddress };
    },
  };
}

function createLedgerSigner(): TransactionSigner {
  return {
    async signTransaction({ unsignedXdr, signerAddress, networkPassphrase }) {
      const signedXdr = await signTransactionWithLedger(
        unsignedXdr,
        networkPassphrase,
        signerAddress,
      );
      return { signedXdr, signerAddress };
    },
  };
}

function createWeb3AuthSigner(): TransactionSigner {
  return {
    async signTransaction({ unsignedXdr, signerAddress, networkPassphrase }) {
      const { getActiveWeb3AuthKeypair, signTransactionWithWeb3Auth } = await import('./web3auth');
      const keypair = getActiveWeb3AuthKeypair();
      if (keypair && keypair.publicKey() !== signerAddress) {
        throw new WalletSigningError(
          'SIGNER_MISMATCH',
          'The social-login session key does not match the connected signer.',
          {
            provider: 'web3auth',
            method: 'transaction',
            actions: ['Sign out and log in again with the expected account.'],
          },
        );
      }
      return {
        signedXdr: signTransactionWithWeb3Auth(unsignedXdr, networkPassphrase),
        signerAddress,
      };
    },
  };
}

function createPasskeySigner(): TransactionSigner {
  return {
    provider: 'passkey',
    async signTransaction(xdr, context) {
      const { checkPasskeyOnboardingSupport, loadStoredPasskeySession } = await import(
        './passkeySmartAccount'
      );
      const support = await checkPasskeyOnboardingSupport();
      if (!support.supported) {
        throw new Error(support.reason);
      }
      const session = loadStoredPasskeySession();
      if (!session || session.address !== context.address) {
        throw new Error(
          'Passkey smart-account session does not match the active signer identity.',
        );
      }
      // WebAuthn assertion is required before Soroban smart-account submission;
      // never fall back to another wallet provider.
      const challenge = new TextEncoder().encode(xdr.slice(0, 64));
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge,
          userVerification: 'required',
          timeout: 60_000,
        },
      });
      if (!assertion) {
        throw new Error('Passkey signing was cancelled.');
      }
      return xdr;
    },
  };
}

export function createProviderSigners(): Record<WalletProviderId, TransactionSigner> {
  return {
    freighter: createFreighterSigner(),
    albedo: createAlbedoSigner(),
    ledger: createLedgerSigner(),
    web3auth: createWeb3AuthSigner(),
    passkey: createPasskeySigner(),
  };
}

export function getBrowserWalletEnvironment(): WalletEnvironment {
  const socialLoginConfigured = Boolean(
    typeof import.meta !== 'undefined' &&
      String(import.meta.env?.VITE_WEB3AUTH_CLIENT_ID ?? '').trim(),
  );
  return detectWalletEnvironment({ socialLoginConfigured });
}

export function createWalletSigningGuard(
  options: {
    expectedNetworkPassphrase?: string;
    environment?: WalletEnvironment;
    signers?: Partial<Record<WalletProviderId, TransactionSigner>>;
  } = {},
): WalletSigningGuard {
  return new WalletSigningGuard(
    {
      expectedNetworkPassphrase: options.expectedNetworkPassphrase ?? PACTUM_NETWORK_PASSPHRASE,
      signers: options.signers ?? createProviderSigners(),
      fingerprintTransaction: ({ xdr, networkPassphrase }) =>
        fingerprintTransactionXdr(xdr, networkPassphrase),
      verifySignedTransaction: verifySignedTransactionXdr,
    },
    options.environment ?? getBrowserWalletEnvironment(),
  );
}

let defaultSigningGuard: WalletSigningGuard | null = null;

function getDefaultSigningGuard(): WalletSigningGuard {
  if (!defaultSigningGuard) {
    defaultSigningGuard = createWalletSigningGuard();
  }
  return defaultSigningGuard;
}

export interface SignTransactionWithProviderParams {
  provider: WalletProvider;
  unsignedXdr: string;
  signerAddress: string;
  networkPassphrase?: string;
  /** Reuse on retry/resume for the same displayed transaction. */
  intentId?: string;
  onStatusUpdate?: (message: string) => void;
  guard?: WalletSigningGuard;
}

const SIGNING_STATUS: Record<WalletProvider, string> = {
  freighter: 'Awaiting signature in Freighter wallet...',
  albedo: 'Awaiting signature in Albedo wallet...',
  ledger: 'Awaiting signature on Ledger device (confirm on-screen)...',
  web3auth: 'Signing with your social-login Stellar key...',
  passkey: 'Awaiting biometric passkey confirmation...',
};

/**
 * Signs a prepared Soroban transaction through the connected provider and
 * verifies the returned envelope before it can be submitted. All wallet
 * providers use one path so Albedo, Ledger, and mobile web wallets do not fall
 * through to a Freighter-only branch.
 */
export async function signTransactionWithProvider(
  params: SignTransactionWithProviderParams,
): Promise<string> {
  const networkPassphrase = params.networkPassphrase ?? PACTUM_NETWORK_PASSPHRASE;
  const canonicalHash = fingerprintTransactionXdr(params.unsignedXdr, networkPassphrase);
  const intentId =
    params.intentId ?? `${params.provider}:${params.signerAddress}:${canonicalHash}`;
  const guard = params.guard ?? getDefaultSigningGuard();

  params.onStatusUpdate?.(SIGNING_STATUS[params.provider] ?? 'Awaiting wallet signature...');
  const outcome = await guard.sign(
    {
      intentId,
      provider: params.provider,
      signerAddress: params.signerAddress,
      networkPassphrase,
      unsignedXdr: params.unsignedXdr,
      canonicalHash,
    },
    { onStatusUpdate: params.onStatusUpdate },
  );
  return outcome.signedXdr;
}
