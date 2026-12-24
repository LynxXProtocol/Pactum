import type { WalletMethod, WalletProviderId } from './capabilities';

export type WalletSigningErrorCode =
  | 'INVALID_REQUEST'
  | 'UNSUPPORTED_PROVIDER'
  | 'UNSUPPORTED_METHOD'
  | 'PROVIDER_UNAVAILABLE'
  | 'NETWORK_MISMATCH'
  | 'STALE_TRANSACTION'
  | 'DUPLICATE_SIGNING'
  | 'INTENT_MISMATCH'
  | 'SIGNER_MISMATCH'
  | 'INVALID_SIGNATURE'
  | 'USER_REJECTED'
  | 'SIGNING_FAILED';

export interface WalletSigningErrorOptions {
  provider?: WalletProviderId;
  method?: WalletMethod;
  details?: Record<string, unknown>;
  actions?: readonly string[];
}

export class WalletSigningError extends Error {
  readonly code: WalletSigningErrorCode;
  readonly provider?: WalletProviderId;
  readonly method?: WalletMethod;
  readonly details: Record<string, unknown>;
  readonly actions: readonly string[];

  constructor(
    code: WalletSigningErrorCode,
    message: string,
    options: WalletSigningErrorOptions = {},
  ) {
    super(message);
    this.name = 'WalletSigningError';
    this.code = code;
    this.provider = options.provider;
    this.method = options.method;
    this.details = options.details ?? {};
    this.actions = options.actions ?? [];
  }
}

export function isWalletSigningError(value: unknown): value is WalletSigningError {
  return value instanceof WalletSigningError;
}

export function isUserRejectionMessage(message: string): boolean {
  return /\b(rejected|denied|declined|cancelled|canceled|refused)\b/i.test(message);
}
