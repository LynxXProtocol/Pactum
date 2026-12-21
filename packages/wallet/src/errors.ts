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

/** Safe, typed failures from the wallet signing boundary. */
export type WalletSigningErrorCode =
  | 'DUPLICATE_SIGNING' | 'INTENT_MISMATCH' | 'INVALID_REQUEST' | 'INVALID_SIGNATURE'
  | 'NETWORK_MISMATCH' | 'PROVIDER_UNAVAILABLE' | 'SIGNER_MISMATCH' | 'SIGNING_FAILED'
  | 'STALE_TRANSACTION' | 'UNSUPPORTED_METHOD' | 'UNSUPPORTED_PROVIDER' | 'USER_REJECTED';

export class WalletSigningError extends Error {
  readonly code: WalletSigningErrorCode;
  readonly provider?: string;
  readonly method?: string;
  readonly details: Readonly<Record<string, unknown>>;
  readonly actions: readonly string[];

  constructor(code: WalletSigningErrorCode, message: string, options: {
    provider?: string; method?: string; details?: Record<string, unknown>; actions?: readonly string[];
  } = {}) {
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
  return /reject|denied|declined|cancelled|canceled/i.test(message);
}
