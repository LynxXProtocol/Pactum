/**
 * PACT-057 — account authority, credential enrollment, and recovery domain types.
 *
 * An "account" is a Stellar account address (the human's identity). The authority
 * over that account is a *set of credentials*. Each credential is an Ed25519 key
 * controlled by a passkey/authenticator the user holds. Losing one device must
 * never be fatal, so the model intentionally supports:
 *
 *   - enrolling a second device while a first one still authorizes (backup),
 *   - revoking a single lost/tampered device without stranding the account,
 *   - recovering after a loss by re-anchoring a replacement credential,
 *   - proving that a *revoked* credential can no longer authorize anything.
 *
 * Invariant (enforced by `AuthorityStore`): once an account has been enrolled it
 * always keeps at least one ACTIVE credential. No transition may drop it to zero.
 */

/** Role of a credential within the account authority set. */
export type CredentialRole = 'primary' | 'backup';

/** Lifecycle status of a credential. Only `active` may authorize. */
export type CredentialStatus = 'active' | 'revoked';

/** Authority-mutating operation kinds. */
export type AuthorityOperation = 'enroll' | 'revoke' | 'recover';

export interface Credential {
  /** Opaque, stable identifier for the authenticator credential (base64url/hex). */
  id: string;
  /** Account (Stellar `G...` address) this credential authorizes. */
  account: string;
  /** Stellar `G...` public key the credential proves control of. Never a secret. */
  publicKey: string;
  role: CredentialRole;
  /** Human-visible device label, e.g. "MacBook Pro (this device)". */
  label: string;
  status: CredentialStatus;
  /** Authority version at which this credential became active. */
  enrolledAtVersion: number;
  /** Authority version at which this credential was revoked, or null when active. */
  revokedAtVersion: number | null;
}

/**
 * A single entry in the append-only authority change log. The log is hash-chained:
 * each event commits to the previous event's hash, so silent edits are detectable
 * via `AuthorityStore.verifyAuditChain`.
 *
 * Events never carry private keys or signing material — only public identifiers
 * and human-readable details.
 */
export interface AuthorityChangeEvent {
  /** Monotonic, gap-free sequence number within the account's log (0-based). */
  seq: number;
  account: string;
  type: AuthorityOperation;
  /** Credential the change is about (the enrolled/revoked/replaced credential). */
  credentialId: string;
  /**
   * Credential whose signature authorized this change. `null` only for the
   * bootstrap enrollment of the very first credential.
   */
  actorCredentialId: string | null;
  /** Authority version produced by this change. */
  authorityVersion: number;
  /** Number of ACTIVE credentials after this change was applied. */
  activeCredentials: number;
  /** Human-readable summary (no secrets). */
  detail: string;
  operationId: string;
  timestamp: number;
  /** sha256 hex of the previous event (or the account's genesis marker). */
  prevHash: string;
  /** sha256 hex over the canonical encoding of this event without `hash`. */
  hash: string;
}

/** Stored proof that an operation with a given `operationId` was already applied. */
export interface OperationReceipt {
  operationId: string;
  operation: AuthorityOperation;
  nonce: number;
  authorityVersion: number;
  changeSeq: number;
  /** On-chain anchor transaction hash, or null while the anchor is still pending. */
  chainTxHash: string | null;
  appliedAt: number;
}

/** The full, persistable authority state for one account. */
export interface AccountAuthority {
  account: string;
  credentials: Credential[];
  /**
   * Monotonically increasing counter. Bumped by exactly one for every applied
   * authority change; used as the optimistic-concurrency token in challenges.
   */
  authorityVersion: number;
  /**
   * Highest operation nonce applied. Every accepted operation must carry a
   * strictly greater nonce, which makes replays of an old payload a hard error.
   */
  lastOperationNonce: number;
  /** Number of ACTIVE credentials required to authorize a recovery. */
  recoveryThreshold: number;
  /** operationId -> receipt, for idempotent re-submission. */
  appliedOperations: Record<string, OperationReceipt>;
  /** Append-only, hash-chained authority log. */
  auditLog: AuthorityChangeEvent[];
}

/** A signature over a specific challenge produced by an authenticator. */
export interface SignedChallenge {
  credentialId: string;
  /** base64 of the exact challenge bytes that were signed. */
  challenge: string;
  /** base64 Ed25519 signature over those bytes. */
  signature: string;
}

/** Public identity of a credential, as reported by a passkey provider. */
export interface CredentialIdentity {
  credentialId: string;
  /** Stellar `G...` public key. */
  publicKey: string;
}

/** Outcome of an annotated authority mutation. */
export interface AuthorityOperationResult {
  ok: true;
  operation: AuthorityOperation;
  account: string;
  operationId: string;
  authorityVersion: number;
  change: AuthorityChangeEvent;
  /** True when the result was served from the idempotency cache (no new mutation). */
  idempotentReplay: boolean;
  /** On-chain anchor hash, or null when anchoring is pending/failed. */
  chainTxHash: string | null;
  /** Populated when the local change applied but the chain anchor did not. */
  chainError: string | null;
  authority: AccountAuthority;
}

export interface RecoveryReadiness {
  account: string;
  activeCredentials: number;
  totalCredentials: number;
  recoveryThreshold: number;
  /**
   * `protected` — losing any single device still leaves enough active credentials
   * to recover. `at-risk` — a single lost device would strand the account.
   */
  status: 'protected' | 'at-risk' | 'uninitialized';
}

export interface AuditIntegrity {
  intact: boolean;
  length: number;
  /** Sequence number of the first event whose hash chain link is broken. */
  firstBrokenSeq: number | null;
}

export interface ChainSyncResult {
  account: string;
  attempted: number;
  anchored: number;
  stillPending: number;
  errors: string[];
}
