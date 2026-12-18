/**
 * Domain types, cryptographic verification port, and audit schema for
 * Profile Ownership & Account Linking (Issue #509).
 */

export const PROFILE_OWNERSHIP_POLICY_VERSION = 'pact-509.v1' as const;

export type ProfileErrorCode =
  | 'INVALID_INPUT'
  | 'UNAUTHORIZED_SIGNER'
  | 'STOLEN_SESSION_REJECTED'
  | 'ONE_SIDED_LINK_INCOMPLETE'
  | 'DUPLICATE_PROFILE'
  | 'HANDLE_TAKEN'
  | 'WALLET_ALREADY_LINKED'
  | 'SELF_LINK_NOT_ALLOWED'
  | 'PROFILE_NOT_FOUND'
  | 'CHALLENGE_NOT_FOUND'
  | 'CHALLENGE_EXPIRED'
  | 'NONCE_REPLAYED'
  | 'LINK_NOT_FOUND'
  | 'ALREADY_REVOKED';

export class ProfileError extends Error {
  readonly code: ProfileErrorCode;

  constructor(code: ProfileErrorCode, message: string) {
    super(message);
    this.name = 'ProfileError';
    this.code = code;
  }
}

/**
 * Cryptographic proof that `wallet` explicitly signed a canonical action payload.
 * Defeats stolen-session attacks: a session cookie alone cannot mutate ownership or links.
 */
export interface SignedActionProof {
  readonly wallet: string;
  readonly nonce: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly signature: string;
}

/**
 * Verification port for wallet signatures (PACT-054/055/070 boundary).
 * Production implementations verify Ed25519 Stellar signatures; tests use deterministic fixtures.
 */
export interface WalletSignatureVerifier {
  verify(params: {
    readonly wallet: string;
    readonly payload: string;
    readonly signature: string;
  }): boolean;
}

export interface Clock {
  nowSeconds(): number;
}

export type LinkedWalletStatus = 'active' | 'revoked';

export interface LinkedWalletRecord {
  readonly wallet: string;
  readonly linkedAt: number;
  readonly status: LinkedWalletStatus;
  readonly revokedAt?: number;
  readonly revokedBy?: string;
}

export interface PublicProfile {
  readonly policyVersion: typeof PROFILE_OWNERSHIP_POLICY_VERSION;
  readonly profileId: string;
  readonly primaryWallet: string;
  readonly handle: string;
  readonly displayName: string;
  readonly linkedWallets: readonly LinkedWalletRecord[];
  readonly version: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AccountLinkChallenge {
  readonly challengeId: string;
  readonly profileId: string;
  readonly primaryWallet: string;
  readonly targetWallet: string;
  readonly nonce: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly status: 'pending_target' | 'completed' | 'expired';
}

/**
 * Redacted, append-only audit event. Never contains signatures, keys, or session tokens.
 */
export interface ProfileAuditEvent {
  readonly timestamp: number;
  readonly type:
    | 'profile.created'
    | 'profile.updated'
    | 'link.initiated'
    | 'link.completed'
    | 'link.revoked';
  readonly profileId: string;
  readonly actorWallet: string;
  readonly targetWallet?: string;
  readonly challengeId?: string;
}
