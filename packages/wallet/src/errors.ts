import type { WalletMethod, WalletProviderId } from './capabilities';
/**
 * Typed failure surface for the authority state machine.
 *
 * Every rejection is a machine-readable `code` plus a human message that is safe
 * to log and to show in the UI (no private data, no signing material).
 */
export type AuthorityErrorCode =
  /** The account is not a valid Stellar Ed25519 public key. */
  | 'INVALID_ACCOUNT'
  /** The credential id/public key pair is malformed. */
  | 'INVALID_CREDENTIAL'
  /** No credential could authorize the request (nothing active, or none supplied). */
  | 'UNAUTHORIZED'
  /** The authorizing credential exists but has been revoked. */
  | 'REVOKED_CREDENTIAL'
  /** The referenced credential is not part of this account's authority set. */
  | 'UNKNOWN_CREDENTIAL'
  /** The operation nonce was already consumed (replay of an old payload). */
  | 'REPLAY_DETECTED'
  /** A concurrent authority change landed after the challenge was issued. */
  | 'STALE_CHALLENGE'
  /** Not enough active credentials to satisfy the recovery threshold. */
  | 'INSUFFICIENT_AUTHORITY'
  /** Refused because it would leave the account with zero active credentials. */
  | 'LAST_CREDENTIAL'
  /** The credential is already part of the authority set. */
  | 'ALREADY_ENROLLED'
  /** The authenticator/provider could not produce or verify an assertion. */
  | 'PROVIDER_UNAVAILABLE'
  /** The signature did not verify against the claimed credential/public key. */
  | 'ASSERTION_INVALID'
  /** The supplied proof does not match the issued challenge. */
  | 'CHALLENGE_MISMATCH'
  /** The on-chain authority registry could not be reached or rejected the anchor. */
  | 'CHAIN_UNAVAILABLE'
  /** The persisted authority log failed its hash-chain verification. */
  | 'AUDIT_INTEGRITY';

export class AuthorityError extends Error {
  readonly code: AuthorityErrorCode;
  /** Extra, non-sensitive context for diagnostics. */
  readonly details: Record<string, unknown>;

  constructor(code: AuthorityErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'AuthorityError';
    this.code = code;
    this.details = details;
  }
}

export function isAuthorityError(value: unknown): value is AuthorityError {
  return value instanceof AuthorityError;
}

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
