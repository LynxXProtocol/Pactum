import type { WalletMethod, WalletProviderId } from './capabilities.ts';

export type WalletSigningErrorCode =
  | 'INVALID_REQUEST'
  | 'UNSUPPORTED_PROVIDER'
  | 'UNSUPPORTED_METHOD'
  | 'PROVIDER_UNAVAILABLE'
  | 'NETWORK_MISMATCH'
  | 'USER_REJECTED'
  | 'SIGNING_FAILED'
  | 'SIGNER_MISMATCH'
  | 'INTENT_MISMATCH'
  | 'INVALID_SIGNATURE'
  | 'STALE_TRANSACTION'
  | 'DUPLICATE_SIGNING';

export type WalletErrorDetails = Readonly<Record<string, string | number | boolean | null>>;

/**
 * Fail-closed wallet error. Details contain only public identifiers, hashes,
 * counts and booleans. They never contain private keys, seed phrases, wallet
 * secrets, or agreement contents.
 */
export class WalletSigningError extends Error {
  readonly code: WalletSigningErrorCode;
  readonly provider: WalletProviderId | null;
  readonly method: WalletMethod | null;
  readonly details: WalletErrorDetails;
  readonly actions: readonly string[];

  constructor(
    code: WalletSigningErrorCode,
    message: string,
    options: {
      provider?: WalletProviderId | null;
      method?: WalletMethod | null;
      details?: WalletErrorDetails;
      actions?: readonly string[];
    } = {},
  ) {
    super(message);
    this.name = 'WalletSigningError';
    this.code = code;
    this.provider = options.provider ?? null;
    this.method = options.method ?? null;
    this.details = Object.freeze({ ...(options.details ?? {}) });
    this.actions = Object.freeze([...(options.actions ?? [])]);
    Object.setPrototypeOf(this, WalletSigningError.prototype);
  }

  /** Wire-safe representation for logs and UI diagnostics. */
  toJSON(): {
    code: WalletSigningErrorCode;
    message: string;
    provider: WalletProviderId | null;
    method: WalletMethod | null;
    details: WalletErrorDetails;
    actions: readonly string[];
  } {
    return {
      code: this.code,
      message: this.message,
      provider: this.provider,
      method: this.method,
      details: this.details,
      actions: this.actions,
    };
  }
}

export function isWalletSigningError(error: unknown): error is WalletSigningError {
  return error instanceof WalletSigningError;
}

export function isUserRejectionMessage(message: string): boolean {
  return /reject|denied|declined|cancel|dismiss|closed by user|user abort/i.test(message);
}
