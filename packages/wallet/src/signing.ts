import {
  WALLET_PROVIDERS,
  explainWalletMethod,
  getWalletCapabilities,
  type WalletEnvironment,
  type WalletMethod,
  type WalletProviderId,
} from './capabilities';
import { WalletSigningError, isUserRejectionMessage, isWalletSigningError } from './signingErrors';

export interface SigningRequest {
  /** Stable id for this user-visible intent. Reused on retry/resume. */
  readonly intentId: string;
  readonly provider: WalletProviderId;
  readonly signerAddress: string;
  readonly networkPassphrase: string;
  readonly unsignedXdr: string;
  /**
   * Canonical transaction hash shown to the user before signing. The guard
   * compares this with the actual unsigned transaction before prompting the
   * provider and with the signed transaction afterwards.
   */
  readonly canonicalHash: string;
}

export interface SignedTransactionResult {
  readonly signedXdr: string;
  readonly signerAddress: string;
}

export interface TransactionSigner {
  signTransaction(input: {
    readonly unsignedXdr: string;
    readonly signerAddress: string;
    readonly networkPassphrase: string;
    readonly onStatusUpdate?: (message: string) => void;
  }): Promise<SignedTransactionResult>;
}

export interface SignedTransactionCheck {
  readonly canonicalHash: string;
  readonly signerMatches: boolean;
  readonly signatureValid: boolean;
}

export interface SigningDependencies {
  readonly expectedNetworkPassphrase: string;
  readonly signers: Partial<Record<WalletProviderId, TransactionSigner>>;
  readonly fingerprintTransaction: (input: {
    readonly xdr: string;
    readonly networkPassphrase: string;
  }) => string | Promise<string>;
  readonly verifySignedTransaction: (input: {
    readonly unsignedXdr: string;
    readonly signedXdr: string;
    readonly signerAddress: string;
    readonly networkPassphrase: string;
    readonly expectedHash: string;
  }) => SignedTransactionCheck | Promise<SignedTransactionCheck>;
}

export type SigningAttemptStatus = 'awaiting-signature' | 'signed' | 'failed';

export interface SigningAttemptSnapshot {
  readonly intentId: string;
  readonly provider: WalletProviderId;
  readonly signerAddress: string;
  readonly canonicalHash: string;
  readonly status: SigningAttemptStatus;
  readonly attempts: number;
  readonly lastErrorCode: string | null;
  readonly poisoned: boolean;
}

export interface SigningOutcome {
  readonly intentId: string;
  readonly provider: WalletProviderId;
  readonly signerAddress: string;
  readonly canonicalHash: string;
  readonly signedXdr: string;
  readonly attempts: number;
  /** True when an already-verified signature for this intent is reused. */
  readonly reused: boolean;
}

interface AttemptRecord {
  readonly intentId: string;
  readonly provider: WalletProviderId;
  readonly signerAddress: string;
  readonly canonicalHash: string;
  status: SigningAttemptStatus;
  attempts: number;
  signedXdr: string | null;
  lastErrorCode: string | null;
  poisoned: boolean;
}

const STELLAR_G_ADDRESS = /^G[A-Z2-7]{55}$/;

function assertRequestShape(request: SigningRequest): void {
  if (!request.intentId || !request.intentId.trim()) {
    throw new WalletSigningError('INVALID_REQUEST', 'A signing intent id is required.', {
      provider: request.provider,
      method: 'transaction',
    });
  }
  if (!STELLAR_G_ADDRESS.test(request.signerAddress)) {
    throw new WalletSigningError(
      'INVALID_REQUEST',
      'The signer must be a valid Stellar G account address.',
      { provider: request.provider, method: 'transaction' },
    );
  }
  if (!request.networkPassphrase) {
    throw new WalletSigningError('INVALID_REQUEST', 'A network passphrase is required.', {
      provider: request.provider,
      method: 'transaction',
    });
  }
  if (!request.unsignedXdr) {
    throw new WalletSigningError('INVALID_REQUEST', 'An unsigned transaction XDR is required.', {
      provider: request.provider,
      method: 'transaction',
    });
  }
  if (!request.canonicalHash) {
    throw new WalletSigningError(
      'INVALID_REQUEST',
      'The displayed canonical transaction hash is required.',
      { provider: request.provider, method: 'transaction' },
    );
  }
}

function unsupportedMethodError(
  provider: WalletProviderId,
  method: WalletMethod,
  environment: WalletEnvironment,
): WalletSigningError {
  const explanation = explainWalletMethod(provider, method, environment);
  return new WalletSigningError(
    explanation.code === 'UNSUPPORTED_PROVIDER' ? 'UNSUPPORTED_PROVIDER' : 'UNSUPPORTED_METHOD',
    explanation.message,
    {
      provider,
      method,
      details: { fallbackCount: explanation.fallbacks.length },
      actions: explanation.actions,
    },
  );
}

/**
 * Stateful, fail-closed signing guard.
 *
 * - Rejects a transaction whose current canonical hash differs from the hash
 *   displayed to the user before the provider is prompted.
 * - Rejects a provider response whose signer or canonical hash differs from
 *   the request, or whose signature does not verify.
 * - Allows retry after a user rejection with the same intent and hash.
 * - Reuses an already verified signature for duplicate calls instead of
 *   prompting the provider again.
 * - Rejects reuse of an intent id for a different transaction or signer.
 */
export class WalletSigningGuard {
  private readonly deps: SigningDependencies;
  private readonly environment: WalletEnvironment;
  private readonly attempts = new Map<string, AttemptRecord>();

  constructor(deps: SigningDependencies, environment: WalletEnvironment) {
    this.deps = deps;
    this.environment = environment;
  }

  getAttempt(intentId: string): SigningAttemptSnapshot | undefined {
    const record = this.attempts.get(intentId);
    if (!record) return undefined;
    return {
      intentId: record.intentId,
      provider: record.provider,
      signerAddress: record.signerAddress,
      canonicalHash: record.canonicalHash,
      status: record.status,
      attempts: record.attempts,
      lastErrorCode: record.lastErrorCode,
      poisoned: record.poisoned,
    };
  }

  async sign(
    request: SigningRequest,
    options: { onStatusUpdate?: (message: string) => void } = {},
  ): Promise<SigningOutcome> {
    assertRequestShape(request);

    if (request.networkPassphrase !== this.deps.expectedNetworkPassphrase) {
      throw new WalletSigningError(
        'NETWORK_MISMATCH',
        'The transaction network does not match the network Pactum is configured for.',
        {
          provider: request.provider,
          method: 'transaction',
          details: { expectedNetwork: this.deps.expectedNetworkPassphrase },
          actions: ['Switch the wallet to the supported network and rebuild the transaction.'],
        },
      );
    }

    const providerInfo = WALLET_PROVIDERS[request.provider];
    if (!providerInfo) {
      throw new WalletSigningError(
        'UNSUPPORTED_PROVIDER',
        `Wallet provider "${String(request.provider)}" is not supported.`,
        {
          provider: request.provider,
          method: 'transaction',
          actions: ['Reconnect with Freighter, Albedo, Ledger, or social login.'],
        },
      );
    }
    if (!getWalletCapabilities(request.provider).transaction) {
      throw unsupportedMethodError(request.provider, 'transaction', this.environment);
    }

    const existing = this.attempts.get(request.intentId);
    if (existing) {
      const sameIntent =
        existing.canonicalHash === request.canonicalHash &&
        existing.signerAddress === request.signerAddress &&
        existing.provider === request.provider;
      if (!sameIntent || existing.poisoned) {
        throw new WalletSigningError(
          'STALE_TRANSACTION',
          existing.poisoned
            ? 'This signing intent is blocked after a failed transaction verification. Build a new intent.'
            : 'This signing intent id is already bound to a different transaction, signer, or provider.',
          {
            provider: request.provider,
            method: 'transaction',
            details: {
              intentId: request.intentId,
              expectedHash: existing.canonicalHash,
              actualHash: request.canonicalHash,
            },
            actions: [
              'Rebuild the transaction and show the new intent to the user before signing.',
            ],
          },
        );
      }
      if (existing.status === 'signed' && existing.signedXdr) {
        return {
          intentId: existing.intentId,
          provider: existing.provider,
          signerAddress: existing.signerAddress,
          canonicalHash: existing.canonicalHash,
          signedXdr: existing.signedXdr,
          attempts: existing.attempts,
          reused: true,
        };
      }
      if (existing.status === 'awaiting-signature') {
        throw new WalletSigningError(
          'DUPLICATE_SIGNING',
          'A signature request for this intent is already in progress.',
          {
            provider: request.provider,
            method: 'transaction',
            details: { intentId: request.intentId },
            actions: ['Wait for the open wallet prompt to finish before retrying.'],
          },
        );
      }
    }

    const record: AttemptRecord = existing ?? {
      intentId: request.intentId,
      provider: request.provider,
      signerAddress: request.signerAddress,
      canonicalHash: request.canonicalHash,
      status: 'awaiting-signature',
      attempts: 0,
      signedXdr: null,
      lastErrorCode: null,
      poisoned: false,
    };
    this.attempts.set(request.intentId, record);

    const fail = (error: WalletSigningError, poison = false): never => {
      record.status = 'failed';
      record.lastErrorCode = error.code;
      record.poisoned = record.poisoned || poison;
      throw error;
    };

    let currentHash: string;
    try {
      currentHash = await this.deps.fingerprintTransaction({
        xdr: request.unsignedXdr,
        networkPassphrase: request.networkPassphrase,
      });
    } catch {
      return fail(
        new WalletSigningError(
          'SIGNING_FAILED',
          'The unsigned transaction could not be decoded for verification.',
          {
            provider: request.provider,
            method: 'transaction',
            details: { intentId: request.intentId },
            actions: ['Rebuild the transaction from the current account sequence and retry.'],
          },
        ),
      );
    }

    if (currentHash !== request.canonicalHash) {
      return fail(
        new WalletSigningError(
          'INTENT_MISMATCH',
          'The transaction changed after its intent was displayed. Signing was blocked.',
          {
            provider: request.provider,
            method: 'transaction',
            details: {
              intentId: request.intentId,
              expectedHash: request.canonicalHash,
              actualHash: currentHash,
            },
            actions: ['Review the rebuilt transaction and approve the new intent before signing.'],
          },
        ),
        true,
      );
    }

    const signer = this.deps.signers[request.provider];
    if (!signer) {
      return fail(
        new WalletSigningError(
          'PROVIDER_UNAVAILABLE',
          `${providerInfo.label} is not connected for transaction signing.`,
          {
            provider: request.provider,
            method: 'transaction',
            actions: [
              `Reconnect ${providerInfo.label} and try again.`,
              'Pactum never switches signer identity automatically.',
            ],
          },
        ),
      );
    }

    record.status = 'awaiting-signature';
    record.attempts += 1;

    let signed: SignedTransactionResult;
    try {
      signed = await signer.signTransaction({
        unsignedXdr: request.unsignedXdr,
        signerAddress: request.signerAddress,
        networkPassphrase: request.networkPassphrase,
        onStatusUpdate: options.onStatusUpdate,
      });
    } catch (error) {
      if (isWalletSigningError(error)) {
        return fail(error);
      }
      const message = error instanceof Error ? error.message : String(error);
      const rejected = isUserRejectionMessage(message);
      return fail(
        new WalletSigningError(
          rejected ? 'USER_REJECTED' : 'SIGNING_FAILED',
          rejected
            ? `${providerInfo.label} signing was rejected or cancelled.`
            : `${providerInfo.label} signing failed.`,
          {
            provider: request.provider,
            method: 'transaction',
            details: { intentId: request.intentId, attempt: record.attempts },
            actions: [
              rejected
                ? 'Retry signing the same transaction, or reconnect a different wallet explicitly.'
                : 'Check the wallet connection and device, then retry the same transaction.',
            ],
          },
        ),
      );
    }

    if (!signed || !signed.signedXdr) {
      return fail(
        new WalletSigningError(
          'SIGNING_FAILED',
          `${providerInfo.label} returned no signed transaction.`,
          {
            provider: request.provider,
            method: 'transaction',
            details: { intentId: request.intentId, attempt: record.attempts },
            actions: ['Retry signing, or reconnect the wallet explicitly.'],
          },
        ),
      );
    }

    if (signed.signerAddress !== request.signerAddress) {
      return fail(
        new WalletSigningError(
          'SIGNER_MISMATCH',
          'The wallet signed with a different account than the connected signer.',
          {
            provider: request.provider,
            method: 'transaction',
            details: { intentId: request.intentId },
            actions: [
              'Reconnect the expected account in the wallet, then rebuild the transaction.',
            ],
          },
        ),
        true,
      );
    }

    let check: SignedTransactionCheck;
    try {
      check = await this.deps.verifySignedTransaction({
        unsignedXdr: request.unsignedXdr,
        signedXdr: signed.signedXdr,
        signerAddress: request.signerAddress,
        networkPassphrase: request.networkPassphrase,
        expectedHash: request.canonicalHash,
      });
    } catch {
      return fail(
        new WalletSigningError(
          'INVALID_SIGNATURE',
          'The signed transaction could not be verified. Submission was blocked.',
          {
            provider: request.provider,
            method: 'transaction',
            details: { intentId: request.intentId },
            actions: ['Reconnect the wallet and rebuild the transaction before trying again.'],
          },
        ),
        true,
      );
    }

    if (check.canonicalHash !== request.canonicalHash) {
      return fail(
        new WalletSigningError(
          'INTENT_MISMATCH',
          'The signed transaction does not match the intent shown to the user. Submission was blocked.',
          {
            provider: request.provider,
            method: 'transaction',
            details: {
              intentId: request.intentId,
              expectedHash: request.canonicalHash,
              actualHash: check.canonicalHash,
            },
            actions: ['Reconnect the wallet and rebuild the transaction before trying again.'],
          },
        ),
        true,
      );
    }

    if (!check.signerMatches) {
      return fail(
        new WalletSigningError(
          'SIGNER_MISMATCH',
          'The signed transaction does not contain a signature from the connected signer.',
          {
            provider: request.provider,
            method: 'transaction',
            details: { intentId: request.intentId },
            actions: ['Reconnect the expected account and rebuild the transaction.'],
          },
        ),
        true,
      );
    }

    if (!check.signatureValid) {
      return fail(
        new WalletSigningError(
          'INVALID_SIGNATURE',
          'The wallet returned an invalid signature. Submission was blocked.',
          {
            provider: request.provider,
            method: 'transaction',
            details: { intentId: request.intentId },
            actions: ['Reconnect the wallet and rebuild the transaction before trying again.'],
          },
        ),
        true,
      );
    }

    record.status = 'signed';
    record.signedXdr = signed.signedXdr;
    record.lastErrorCode = null;

    return {
      intentId: record.intentId,
      provider: record.provider,
      signerAddress: record.signerAddress,
      canonicalHash: record.canonicalHash,
      signedXdr: signed.signedXdr,
      attempts: record.attempts,
      reused: false,
    };
  }
}
