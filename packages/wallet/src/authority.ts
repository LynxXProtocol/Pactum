/**
 * `AuthorityStore` — the PACT-057 authority state machine and enforcement boundary.
 *
 * Design in one paragraph: every authority mutation is a two-phase protocol.
 * `prepare*` is read-only and mints a challenge bound to
 * (account, operation, operationId, nonce, authorityVersion, proof-role, payload).
 * `submit*`/`apply*` is the single enforcement boundary: it re-loads state,
 * rejects stale challenges, replays, and non-active signers, verifies the Ed25519
 * signatures, and only then mutates. Because every accepted operation must carry
 * a nonce strictly greater than the last applied one, and the challenge binds the
 * authority version, neither an old payload nor an old challenge can be reused.
 *
 * Invariants enforced here (see `docs/wallet-recovery.md`):
 *   I1  An enrolled account always retains >= 1 ACTIVE credential.
 *   I2  A credential with status `revoked` can never authorize anything.
 *   I3  `authorityVersion` increases by exactly 1 per applied change.
 *   I4  `lastOperationNonce` is strictly increasing; equal/lower nonces are replay.
 *   I5  Applying the same `operationId` twice is a no-op returning the first result.
 *   I6  The audit log is a gap-free, hash-chained sequence; edits are detectable.
 */
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';
import {
  buildChallengeBytes,
  canonicalize,
  fromBase64,
  genesisHash,
  sha256Hex,
  toBase64,
} from './crypto';
import { AuthorityError } from './errors';
import type { AuthorityChainAdapter } from './chain';
import type { AuthorityPersistence } from './persistence';
import type { PasskeyProvider } from './provider';
import type {
  AccountAuthority,
  AuditIntegrity,
  AuthorityChangeEvent,
  AuthorityOperation,
  AuthorityOperationResult,
  ChainSyncResult,
  Credential,
  CredentialIdentity,
  CredentialRole,
  OperationReceipt,
  RecoveryReadiness,
  SignedChallenge,
} from './types';

// ---------------------------------------------------------------------------
// Intent / challenge / proof shapes
// ---------------------------------------------------------------------------

export interface EnrollmentIntent {
  account: string;
  operationId: string;
  nonce: number;
  label: string;
  role?: CredentialRole;
  newCredential: CredentialIdentity;
}

export interface EnrollmentChallenge {
  kind: 'enroll';
  account: string;
  operationId: string;
  nonce: number;
  authorityVersion: number;
  label: string;
  role: CredentialRole;
  newCredential: CredentialIdentity;
  /** True when this enrolls the very first credential of an empty account. */
  bootstrap: boolean;
  /** base64 challenge the NEW credential must sign (proof of possession). */
  possessionChallenge: string;
  /** base64 challenge an existing ACTIVE credential must sign; null for bootstrap. */
  authorizationChallenge: string | null;
  intentHash: string;
}

export interface RevocationIntent {
  account: string;
  operationId: string;
  nonce: number;
  credentialId: string;
}

export interface RevocationChallenge {
  kind: 'revoke';
  account: string;
  operationId: string;
  nonce: number;
  authorityVersion: number;
  credentialId: string;
  /** Active credentials that remain if this revocation is applied. */
  activeCredentialsAfter: number;
  authorizationChallenge: string;
  intentHash: string;
}

export interface RecoveryIntent {
  account: string;
  operationId: string;
  nonce: number;
  /** Credentials presumed lost; they are revoked as part of the recovery. */
  lostCredentialIds: string[];
  /** Replacement credential enrolled on the recovering device. */
  newCredential: CredentialIdentity;
  label: string;
  role?: CredentialRole;
}

export interface RecoveryChallenge {
  kind: 'recover';
  account: string;
  operationId: string;
  nonce: number;
  authorityVersion: number;
  lostCredentialIds: string[];
  newCredential: CredentialIdentity;
  label: string;
  role: CredentialRole;
  possessionChallenge: string;
  authorizationChallenge: string;
  intentHash: string;
}

export interface ProtectedActionIntent {
  account: string;
  operationId: string;
  nonce: number;
  /** Logical action being authorized, e.g. `commitment.create`. */
  action: string;
  /** Payload the grant is bound to; canonicalized before hashing. */
  payload: unknown;
}

export interface ProtectedActionChallenge {
  kind: 'authorize';
  account: string;
  operationId: string;
  nonce: number;
  authorityVersion: number;
  action: string;
  payloadHash: string;
  /** base64 challenge an ACTIVE credential must sign. */
  challenge: string;
}

export interface ProtectedActionGrant {
  granted: true;
  account: string;
  action: string;
  payloadHash: string;
  operationId: string;
  credentialId: string;
  authorityVersion: number;
}

export interface EnrollmentProofs {
  possession: SignedChallenge;
  authorization?: SignedChallenge;
}

export interface RevocationProofs {
  authorization: SignedChallenge;
}

export interface RecoveryProofs {
  possession: SignedChallenge;
  authorization: SignedChallenge;
}

/** Orchestrated `enroll` request — the store drives the provider on your behalf. */
export interface EnrollRequest {
  account: string;
  operationId: string;
  nonce: number;
  label: string;
  role?: CredentialRole;
  /**
   * Credential that authorizes adding the new device. Required unless the account
   * has never been enrolled (bootstrap).
   */
  authorizerCredentialId?: string;
  /** Fixture-only deterministic seed (see `DeterministicPasskeyProvider`). */
  seed?: string;
}

export interface RevokeRequest {
  account: string;
  operationId: string;
  nonce: number;
  credentialId: string;
  /** An ACTIVE credential, other than `credentialId`, that signs the revocation. */
  authorizerCredentialId: string;
}

export interface RecoverRequest {
  account: string;
  operationId: string;
  nonce: number;
  lostCredentialIds: string[];
  label: string;
  role?: CredentialRole;
  /** An ACTIVE credential that is NOT among `lostCredentialIds`. */
  survivorCredentialId: string;
  seed?: string;
}

export interface AuthorityStoreOptions {
  provider: PasskeyProvider;
  persistence: AuthorityPersistence;
  /** Optional on-chain anchoring; when absent, changes stay local-only. */
  chain?: AuthorityChainAdapter;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** Active credentials required to authorize a recovery. Defaults to 1. */
  defaultRecoveryThreshold?: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Canonical payload of an event minus its own hash — the audited commitment. */
export function eventHashPayload(event: AuthorityChangeEvent): Record<string, unknown> {
  const { hash: _omitted, ...rest } = event;
  return rest as unknown as Record<string, unknown>;
}

export function activeCredentials(authority: AccountAuthority): Credential[] {
  return authority.credentials.filter((c) => c.status === 'active');
}

function assertStellarAccount(account: string): void {
  if (typeof account !== 'string' || !StrKey.isValidEd25519PublicKey(account)) {
    throw new AuthorityError(
      'INVALID_ACCOUNT',
      'Account must be a valid Stellar Ed25519 public key (56 chars, leading G).',
      { account },
    );
  }
}

function assertCredentialIdentity(identity: CredentialIdentity): void {
  if (
    !identity ||
    typeof identity.credentialId !== 'string' ||
    identity.credentialId.length === 0 ||
    typeof identity.publicKey !== 'string' ||
    !StrKey.isValidEd25519PublicKey(identity.publicKey)
  ) {
    throw new AuthorityError(
      'INVALID_CREDENTIAL',
      'Credential identity must carry a non-empty id and a valid Stellar public key.',
      { credentialId: identity?.credentialId, publicKey: identity?.publicKey },
    );
  }
}

function verifySignature(
  publicKey: string,
  challenge: string,
  signature: string,
): boolean {
  try {
    const keypair = Keypair.fromPublicKey(publicKey);
    return keypair.verify(Buffer.from(fromBase64(challenge)), Buffer.from(fromBase64(signature)));
  } catch {
    return false;
  }
}

function emptyAuthority(account: string, recoveryThreshold: number): AccountAuthority {
  return {
    account,
    credentials: [],
    authorityVersion: 0,
    lastOperationNonce: 0,
    recoveryThreshold,
    appliedOperations: {},
    auditLog: [],
  };
}

function assertNonEmptyString(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AuthorityError('INVALID_CREDENTIAL', `\`${field}\` must be a non-empty string.`, {
      field,
    });
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export class AuthorityStore {
  private readonly provider: PasskeyProvider;
  private readonly persistence: AuthorityPersistence;
  private readonly chain: AuthorityChainAdapter | undefined;
  private readonly now: () => number;
  private readonly defaultRecoveryThreshold: number;
  /** Serialises mutations so concurrent submits have deterministic outcomes. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: AuthorityStoreOptions) {
    this.provider = options.provider;
    this.persistence = options.persistence;
    this.chain = options.chain;
    this.now = options.now ?? (() => Date.now());
    this.defaultRecoveryThreshold = options.defaultRecoveryThreshold ?? 1;
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  // -- reads ---------------------------------------------------------------

  async getAuthority(account: string): Promise<AccountAuthority> {
    assertStellarAccount(account);
    const loaded = await this.persistence.load(account);
    return loaded ?? emptyAuthority(account, this.defaultRecoveryThreshold);
  }

  async getRecoveryReadiness(account: string): Promise<RecoveryReadiness> {
    const authority = await this.getAuthority(account);
    const active = activeCredentials(authority).length;
    const total = authority.credentials.length;
    return {
      account,
      activeCredentials: active,
      totalCredentials: total,
      recoveryThreshold: authority.recoveryThreshold,
      status:
        total === 0
          ? 'uninitialized'
          : active > authority.recoveryThreshold
            ? 'protected'
            : 'at-risk',
    };
  }

  async verifyAuditChain(account: string): Promise<AuditIntegrity> {
    const authority = await this.getAuthority(account);
    let previous = await genesisHash(account);
    for (let index = 0; index < authority.auditLog.length; index += 1) {
      const event = authority.auditLog[index] as AuthorityChangeEvent;
      if (event.seq !== index || event.prevHash !== previous) {
        return { intact: false, length: authority.auditLog.length, firstBrokenSeq: event.seq };
      }
      const expected = await sha256Hex(canonicalize(eventHashPayload(event)));
      if (expected !== event.hash) {
        return { intact: false, length: authority.auditLog.length, firstBrokenSeq: event.seq };
      }
      previous = event.hash;
    }
    return { intact: true, length: authority.auditLog.length, firstBrokenSeq: null };
  }

  // -- phase 1: challenge issuance (read-only) -----------------------------

  prepareEnrollment(intent: EnrollmentIntent): Promise<EnrollmentChallenge> {
    return this.runExclusive(() => this.prepareEnrollmentUnlocked(intent));
  }

  prepareRevocation(intent: RevocationIntent): Promise<RevocationChallenge> {
    return this.runExclusive(() => this.prepareRevocationUnlocked(intent));
  }

  prepareRecovery(intent: RecoveryIntent): Promise<RecoveryChallenge> {
    return this.runExclusive(() => this.prepareRecoveryUnlocked(intent));
  }

  prepareProtectedAction(intent: ProtectedActionIntent): Promise<ProtectedActionChallenge> {
    return this.runExclusive(() => this.prepareProtectedActionUnlocked(intent));
  }

  // -- phase 2: verification + application (the enforcement boundary) ------

  submitEnrollment(
    challenge: EnrollmentChallenge,
    proofs: EnrollmentProofs,
  ): Promise<AuthorityOperationResult> {
    return this.runExclusive(() => this.applyEnrollmentUnlocked(challenge, proofs));
  }

  submitRevocation(
    challenge: RevocationChallenge,
    proofs: RevocationProofs,
  ): Promise<AuthorityOperationResult> {
    return this.runExclusive(() => this.applyRevocationUnlocked(challenge, proofs));
  }

  submitRecovery(
    challenge: RecoveryChallenge,
    proofs: RecoveryProofs,
  ): Promise<AuthorityOperationResult> {
    return this.runExclusive(() => this.applyRecoveryUnlocked(challenge, proofs));
  }

  submitProtectedAction(
    challenge: ProtectedActionChallenge,
    proof: SignedChallenge,
  ): Promise<ProtectedActionGrant> {
    return this.runExclusive(() => this.applyProtectedActionUnlocked(challenge, proof));
  }

  // -- orchestrators (provider + two-phase, in one call) -------------------

  /** Enroll the first credential (bootstrap) or an additional/second device. */
  enroll(request: EnrollRequest): Promise<AuthorityOperationResult> {
    return this.runExclusive(async () => {
      const authority = await this.loadAuthority(request.account);
      const replay = this.replayIfApplied(authority, request.operationId);
      if (replay) return replay;
      const bootstrap = authority.credentials.length === 0;
      const role: CredentialRole = request.role ?? (bootstrap ? 'primary' : 'backup');

      const enrolled = await this.provider.enroll({
        account: request.account,
        label: request.label,
        role,
        seed: request.seed,
      });

      const challenge = await this.prepareEnrollmentUnlocked({
        account: request.account,
        operationId: request.operationId,
        nonce: request.nonce,
        label: request.label,
        role,
        newCredential: { credentialId: enrolled.credentialId, publicKey: enrolled.publicKey },
      });

      const possession = await this.provider.assert({
        credentialId: enrolled.credentialId,
        challenge: fromBase64(challenge.possessionChallenge),
      });

      let authorization: SignedChallenge | undefined;
      if (challenge.authorizationChallenge) {
        const authorizer = request.authorizerCredentialId;
        if (typeof authorizer !== 'string' || authorizer.length === 0) {
          throw new AuthorityError(
            'UNAUTHORIZED',
            'Enrolling an additional device requires an authorizing credential from an existing device.',
          );
        }
        authorization = await this.provider.assert({
          credentialId: authorizer,
          challenge: fromBase64(challenge.authorizationChallenge),
        });
      }

      return this.applyEnrollmentUnlocked(challenge, { possession, authorization });
    });
  }

  revoke(request: RevokeRequest): Promise<AuthorityOperationResult> {
    return this.runExclusive(async () => {
      const authority = await this.loadAuthority(request.account);
      const replay = this.replayIfApplied(authority, request.operationId);
      if (replay) return replay;
      const challenge = await this.prepareRevocationUnlocked({
        account: request.account,
        operationId: request.operationId,
        nonce: request.nonce,
        credentialId: request.credentialId,
      });
      const authorization = await this.provider.assert({
        credentialId: request.authorizerCredentialId,
        challenge: fromBase64(challenge.authorizationChallenge),
      });
      return this.applyRevocationUnlocked(challenge, { authorization });
    });
  }

  recover(request: RecoverRequest): Promise<AuthorityOperationResult> {
    return this.runExclusive(async () => {
      const authority = await this.loadAuthority(request.account);
      const replay = this.replayIfApplied(authority, request.operationId);
      if (replay) return replay;
      const role: CredentialRole = request.role ?? 'primary';
      const enrolled = await this.provider.enroll({
        account: request.account,
        label: request.label,
        role,
        seed: request.seed,
      });
      const challenge = await this.prepareRecoveryUnlocked({
        account: request.account,
        operationId: request.operationId,
        nonce: request.nonce,
        lostCredentialIds: request.lostCredentialIds,
        newCredential: { credentialId: enrolled.credentialId, publicKey: enrolled.publicKey },
        label: request.label,
        role,
      });
      const possession = await this.provider.assert({
        credentialId: enrolled.credentialId,
        challenge: fromBase64(challenge.possessionChallenge),
      });
      const authorization = await this.provider.assert({
        credentialId: request.survivorCredentialId,
        challenge: fromBase64(challenge.authorizationChallenge),
      });
      return this.applyRecoveryUnlocked(challenge, { possession, authorization });
    });
  }

  /** Prepare + sign + verify a protected-action grant in one call. */
  authorizeProtectedAction(
    intent: ProtectedActionIntent,
    credentialId: string,
  ): Promise<ProtectedActionGrant> {
    return this.runExclusive(async () => {
      const challenge = await this.prepareProtectedActionUnlocked(intent);
      const proof = await this.provider.assert({
        credentialId,
        challenge: fromBase64(challenge.challenge),
      });
      return this.applyProtectedActionUnlocked(challenge, proof);
    });
  }

  // -- recovery for partial failures ---------------------------------------

  /**
   * Re-attempt anchoring for every applied change whose anchor is still pending.
   * Idempotent: anchors already produced are remembered by the chain adapter, so
   * a retry after a transient outage converges instead of double-anchoring.
   */
  syncPendingChanges(account: string): Promise<ChainSyncResult> {
    return this.runExclusive(async () => {
      const authority = await this.loadAuthority(account);
      if (!this.chain) {
        return { account, attempted: 0, anchored: 0, stillPending: 0, errors: [] };
      }
      const pending = Object.values(authority.appliedOperations).filter(
        (receipt) => receipt.chainTxHash === null,
      );
      const errors: string[] = [];
      let anchored = 0;
      for (const receipt of pending) {
        const change = authority.auditLog[receipt.changeSeq];
        if (!change) continue;
        try {
          const result = await this.chain.submitAuthorityChange(change);
          receipt.chainTxHash = result.txHash;
          anchored += 1;
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
      if (anchored > 0) {
        await this.persistence.save(account, authority);
      }
      return {
        account,
        attempted: pending.length,
        anchored,
        stillPending: pending.length - anchored,
        errors,
      };
    });
  }

  // -----------------------------------------------------------------------
  // internals
  // -----------------------------------------------------------------------

  private async loadAuthority(account: string): Promise<AccountAuthority> {
    assertStellarAccount(account);
    const loaded = await this.persistence.load(account);
    return loaded ?? emptyAuthority(account, this.defaultRecoveryThreshold);
  }

  private async prepareEnrollmentUnlocked(
    intent: EnrollmentIntent,
  ): Promise<EnrollmentChallenge> {
    const authority = await this.loadAuthority(intent.account);
    assertCredentialIdentity(intent.newCredential);
    assertNonEmptyString(intent.label, 'label');

    if (authority.credentials.some((c) => c.id === intent.newCredential.credentialId)) {
      throw new AuthorityError('ALREADY_ENROLLED', 'This credential is already enrolled.', {
        credentialId: intent.newCredential.credentialId,
      });
    }
    if (authority.credentials.some((c) => c.publicKey === intent.newCredential.publicKey)) {
      throw new AuthorityError(
        'ALREADY_ENROLLED',
        'A credential with this public key is already enrolled.',
      );
    }

    const bootstrap = authority.credentials.length === 0;
    if (!bootstrap && activeCredentials(authority).length === 0) {
      throw new AuthorityError(
        'INSUFFICIENT_AUTHORITY',
        'No active credential remains to authorize a new enrollment.',
      );
    }

    const role: CredentialRole = intent.role ?? (bootstrap ? 'primary' : 'backup');
    const payloadHash = await sha256Hex(
      canonicalize({
        kind: 'enroll',
        account: intent.account,
        credentialId: intent.newCredential.credentialId,
        publicKey: intent.newCredential.publicKey,
        role,
        label: intent.label,
      }),
    );
    const base = {
      account: intent.account,
      operation: 'enroll' as const,
      operationId: intent.operationId,
      nonce: intent.nonce,
      authorityVersion: authority.authorityVersion,
      payloadHash,
    };
    const possessionChallenge = toBase64(
      buildChallengeBytes({ ...base, proof: 'possession' }),
    );
    const authorizationChallenge = bootstrap
      ? null
      : toBase64(buildChallengeBytes({ ...base, proof: 'authorization' }));

    return {
      kind: 'enroll',
      account: intent.account,
      operationId: intent.operationId,
      nonce: intent.nonce,
      authorityVersion: authority.authorityVersion,
      label: intent.label,
      role,
      newCredential: intent.newCredential,
      bootstrap,
      possessionChallenge,
      authorizationChallenge,
      intentHash: await sha256Hex(
        canonicalize({
          ...base,
          label: intent.label,
          role,
          newCredential: intent.newCredential,
          bootstrap,
        }),
      ),
    };
  }

  private async prepareRevocationUnlocked(
    intent: RevocationIntent,
  ): Promise<RevocationChallenge> {
    const authority = await this.loadAuthority(intent.account);
    assertNonEmptyString(intent.credentialId, 'credentialId');

    const target = authority.credentials.find((c) => c.id === intent.credentialId);
    if (!target) {
      throw new AuthorityError('UNKNOWN_CREDENTIAL', 'Credential is not part of this account.', {
        credentialId: intent.credentialId,
      });
    }
    if (target.status === 'revoked') {
      throw new AuthorityError('REVOKED_CREDENTIAL', 'Credential is already revoked.', {
        credentialId: intent.credentialId,
      });
    }

    // Anti-stranding (invariant I1) is an *effect-dependent* rule: whether removing
    // this credential strands the account can only be judged once the authorizer is
    // known to be a legitimate active member. It is therefore bound into the
    // challenge here but enforced in `applyRevocationUnlocked`, so a revoked or
    // unknown authorizer fails as REVOKED_CREDENTIAL/UNKNOWN_CREDENTIAL first.
    const activeAfter = activeCredentials(authority).filter(
      (c) => c.id !== intent.credentialId,
    ).length;

    const payloadHash = await sha256Hex(
      canonicalize({
        kind: 'revoke',
        account: intent.account,
        credentialId: intent.credentialId,
        activeCredentialsAfter: activeAfter,
      }),
    );
    const authorizationChallenge = toBase64(
      buildChallengeBytes({
        account: intent.account,
        operation: 'revoke',
        operationId: intent.operationId,
        nonce: intent.nonce,
        authorityVersion: authority.authorityVersion,
        payloadHash,
        proof: 'authorization',
      }),
    );

    return {
      kind: 'revoke',
      account: intent.account,
      operationId: intent.operationId,
      nonce: intent.nonce,
      authorityVersion: authority.authorityVersion,
      credentialId: intent.credentialId,
      activeCredentialsAfter: activeAfter,
      authorizationChallenge,
      intentHash: await sha256Hex(canonicalize({ payloadHash, activeAfter })),
    };
  }

  private async prepareRecoveryUnlocked(intent: RecoveryIntent): Promise<RecoveryChallenge> {
    const authority = await this.loadAuthority(intent.account);
    assertCredentialIdentity(intent.newCredential);
    assertNonEmptyString(intent.label, 'label');
    if (!Array.isArray(intent.lostCredentialIds) || intent.lostCredentialIds.length === 0) {
      throw new AuthorityError(
        'UNKNOWN_CREDENTIAL',
        'Recovery must name at least one lost credential.',
      );
    }

    for (const lostId of intent.lostCredentialIds) {
      const found = authority.credentials.find((c) => c.id === lostId);
      if (!found) {
        throw new AuthorityError('UNKNOWN_CREDENTIAL', 'Lost credential is not on this account.', {
          credentialId: lostId,
        });
      }
    }
    if (authority.credentials.some((c) => c.id === intent.newCredential.credentialId)) {
      throw new AuthorityError('ALREADY_ENROLLED', 'Replacement credential is already enrolled.');
    }

    const active = activeCredentials(authority);
    if (active.length < authority.recoveryThreshold) {
      throw new AuthorityError(
        'INSUFFICIENT_AUTHORITY',
        `Recovery requires ${authority.recoveryThreshold} active credential(s); found ${active.length}.`,
        { recoveryThreshold: authority.recoveryThreshold, activeCredentials: active.length },
      );
    }
    // The surviving-threshold rule is effect-dependent: it depends on which
    // credentials the caller is claiming lost and on who ends up authorizing. It is
    // enforced in `applyRecoveryUnlocked`, after the authorizer has been checked, so
    // that a revoked survivor is reported as REVOKED_CREDENTIAL and not masked by an
    // INSUFFICIENT_AUTHORITY error.

    const role: CredentialRole = intent.role ?? 'primary';
    const payloadHash = await sha256Hex(
      canonicalize({
        kind: 'recover',
        account: intent.account,
        lostCredentialIds: [...intent.lostCredentialIds].sort(),
        credentialId: intent.newCredential.credentialId,
        publicKey: intent.newCredential.publicKey,
        role,
        label: intent.label,
      }),
    );
    const base = {
      account: intent.account,
      operation: 'recover' as const,
      operationId: intent.operationId,
      nonce: intent.nonce,
      authorityVersion: authority.authorityVersion,
      payloadHash,
    };

    return {
      kind: 'recover',
      account: intent.account,
      operationId: intent.operationId,
      nonce: intent.nonce,
      authorityVersion: authority.authorityVersion,
      lostCredentialIds: [...intent.lostCredentialIds],
      newCredential: intent.newCredential,
      label: intent.label,
      role,
      possessionChallenge: toBase64(buildChallengeBytes({ ...base, proof: 'possession' })),
      authorizationChallenge: toBase64(buildChallengeBytes({ ...base, proof: 'authorization' })),
      intentHash: await sha256Hex(canonicalize({ ...base, role, label: intent.label })),
    };
  }

  private async prepareProtectedActionUnlocked(
    intent: ProtectedActionIntent,
  ): Promise<ProtectedActionChallenge> {
    const authority = await this.loadAuthority(intent.account);
    assertNonEmptyString(intent.action, 'action');
    const active = activeCredentials(authority);
    if (active.length === 0) {
      throw new AuthorityError(
        'INSUFFICIENT_AUTHORITY',
        'No active credential can authorize this action.',
      );
    }
    const payloadHash = await sha256Hex(
      canonicalize({ action: intent.action, payload: intent.payload }),
    );
    return {
      kind: 'authorize',
      account: intent.account,
      operationId: intent.operationId,
      nonce: intent.nonce,
      authorityVersion: authority.authorityVersion,
      action: intent.action,
      payloadHash,
      challenge: toBase64(
        buildChallengeBytes({
          account: intent.account,
          operation: 'authorize',
          operationId: intent.operationId,
          nonce: intent.nonce,
          authorityVersion: authority.authorityVersion,
          payloadHash,
          proof: 'action',
        }),
      ),
    };
  }

  // -- phase 2 internals ---------------------------------------------------

  /**
   * Shared pre-flight for every mutation: idempotency, staleness, replay, and
   * challenge re-derivation. Returns the authority with its pending-receipt
   * short-circuit if the operation was already applied.
   */
  private async guardMutation(
    authority: AccountAuthority,
    challenge: {
      account: string;
      operationId: string;
      nonce: number;
      authorityVersion: number;
    },
    operation: AuthorityOperation,
  ): Promise<{ authority: AccountAuthority; replayReceipt: OperationReceipt | null }> {
    const receipt = authority.appliedOperations[challenge.operationId];
    if (receipt) {
      return { authority, replayReceipt: receipt };
    }
    if (authority.authorityVersion !== challenge.authorityVersion) {
      throw new AuthorityError(
        'STALE_CHALLENGE',
        'Authority changed after this challenge was issued; re-run the flow.',
        { expected: challenge.authorityVersion, actual: authority.authorityVersion },
      );
    }
    if (challenge.nonce <= authority.lastOperationNonce) {
      throw new AuthorityError(
        'REPLAY_DETECTED',
        'Operation nonce was already consumed; refusing to replay.',
        { nonce: challenge.nonce, lastOperationNonce: authority.lastOperationNonce, operation },
      );
    }
    return { authority, replayReceipt: null };
  }

  /**
   * Idempotency short-circuit for the orchestrators: if the operation id was
   * already applied, return its receipt without touching the provider or chain.
   * This makes a duplicate submission (e.g. a retried network call) a no-op.
   */
  private replayIfApplied(
    authority: AccountAuthority,
    operationId: string,
  ): AuthorityOperationResult | null {
    const receipt = authority.appliedOperations[operationId];
    return receipt ? this.replayResult(authority, receipt) : null;
  }

  private replayResult(
    authority: AccountAuthority,
    receipt: OperationReceipt,
  ): AuthorityOperationResult {
    const change = authority.auditLog[receipt.changeSeq] as AuthorityChangeEvent;
    return {
      ok: true,
      operation: receipt.operation,
      account: authority.account,
      operationId: receipt.operationId,
      authorityVersion: receipt.authorityVersion,
      change,
      idempotentReplay: true,
      chainTxHash: receipt.chainTxHash,
      chainError: null,
      authority,
    };
  }

  private async applyEnrollmentUnlocked(
    challenge: EnrollmentChallenge,
    proofs: EnrollmentProofs,
  ): Promise<AuthorityOperationResult> {
    if (!challenge || challenge.kind !== 'enroll') {
      throw new AuthorityError('CHALLENGE_MISMATCH', 'Expected an enrollment challenge.');
    }
    const { authority, replayReceipt } = await this.guardMutation(
      await this.loadAuthority(challenge.account),
      challenge,
      'enroll',
    );
    if (replayReceipt) return this.replayResult(authority, replayReceipt);

    const bootstrap = authority.credentials.length === 0;
    if (bootstrap !== challenge.bootstrap) {
      throw new AuthorityError('STALE_CHALLENGE', 'Bootstrap state changed; re-run the flow.');
    }
    assertCredentialIdentity(challenge.newCredential);
    if (authority.credentials.some((c) => c.id === challenge.newCredential.credentialId)) {
      throw new AuthorityError('ALREADY_ENROLLED', 'This credential is already enrolled.');
    }

    const expected = await this.rebuildEnrollmentChallenges(challenge, authority);
    this.assertChallengeMatches(proofs.possession, expected.possession, 'possession');
    if (!verifySignature(challenge.newCredential.publicKey, expected.possession, proofs.possession.signature)) {
      throw new AuthorityError(
        'ASSERTION_INVALID',
        'The new device could not prove possession of its credential.',
        { credentialId: challenge.newCredential.credentialId },
      );
    }

    let actorCredentialId: string | null = null;
    if (!bootstrap) {
      const authorization = proofs.authorization;
      if (!authorization) {
        throw new AuthorityError('UNAUTHORIZED', 'Enrollment requires authorization.');
      }
      if (expected.authorization === null) {
        throw new AuthorityError('CHALLENGE_MISMATCH', 'Unexpected authorization proof.');
      }
      this.assertChallengeMatches(authorization, expected.authorization, 'authorization');
      this.assertActiveAuthorizer(authority, authorization);
      actorCredentialId = authorization.credentialId;
    }

    return this.commitChange(authority, {
      type: 'enroll',
      operationId: challenge.operationId,
      nonce: challenge.nonce,
      credentialId: challenge.newCredential.credentialId,
      actorCredentialId,
      detail: bootstrap
        ? `Bootstrap credential "${challenge.label}" enrolled.`
        : `Credential "${challenge.label}" enrolled (second device).`,
      mutate: (draft) => {
        draft.credentials.push({
          id: challenge.newCredential.credentialId,
          account: draft.account,
          publicKey: challenge.newCredential.publicKey,
          role: challenge.role,
          label: challenge.label,
          status: 'active',
          enrolledAtVersion: draft.authorityVersion + 1,
          revokedAtVersion: null,
        });
      },
    });
  }

  private async applyRevocationUnlocked(
    challenge: RevocationChallenge,
    proofs: RevocationProofs,
  ): Promise<AuthorityOperationResult> {
    if (!challenge || challenge.kind !== 'revoke') {
      throw new AuthorityError('CHALLENGE_MISMATCH', 'Expected a revocation challenge.');
    }
    const { authority, replayReceipt } = await this.guardMutation(
      await this.loadAuthority(challenge.account),
      challenge,
      'revoke',
    );
    if (replayReceipt) return this.replayResult(authority, replayReceipt);

    const target = authority.credentials.find((c) => c.id === challenge.credentialId);
    if (!target) {
      throw new AuthorityError('UNKNOWN_CREDENTIAL', 'Credential is not part of this account.');
    }
    if (target.status === 'revoked') {
      throw new AuthorityError('REVOKED_CREDENTIAL', 'Credential is already revoked.');
    }

    const authorization = proofs.authorization;
    if (!authorization) {
      throw new AuthorityError('UNAUTHORIZED', 'Revocation requires authorization.');
    }
    const activeAfter = activeCredentials(authority).filter(
      (c) => c.id !== challenge.credentialId,
    ).length;
    const expected = await this.rebuildRevocationChallenge(challenge, authority, activeAfter);
    this.assertChallengeMatches(authorization, expected, 'authorization');
    // Enforcement boundary: the authorizer's membership, status, and signature are
    // checked before the effect-dependent anti-stranding rule, so a revoked authorizer
    // is always reported as REVOKED_CREDENTIAL rather than LAST_CREDENTIAL.
    this.assertActiveAuthorizer(authority, authorization);
    if (activeAfter < 1) {
      throw new AuthorityError(
        'LAST_CREDENTIAL',
        'Refusing to revoke the last active credential: it would strand the account. ' +
          'Enroll a backup device first, or use the recovery flow.',
      );
    }
    if (authorization.credentialId === challenge.credentialId) {
      throw new AuthorityError(
        'UNAUTHORIZED',
        'A credential cannot authorize its own revocation; use another active device.',
      );
    }

    return this.commitChange(authority, {
      type: 'revoke',
      operationId: challenge.operationId,
      nonce: challenge.nonce,
      credentialId: challenge.credentialId,
      actorCredentialId: authorization.credentialId,
      detail: `Credential "${target.label}" revoked.`,
      mutate: (draft) => {
        const record = draft.credentials.find((c) => c.id === challenge.credentialId);
        if (record) {
          record.status = 'revoked';
          record.revokedAtVersion = draft.authorityVersion + 1;
        }
      },
    });
  }

  private async applyRecoveryUnlocked(
    challenge: RecoveryChallenge,
    proofs: RecoveryProofs,
  ): Promise<AuthorityOperationResult> {
    if (!challenge || challenge.kind !== 'recover') {
      throw new AuthorityError('CHALLENGE_MISMATCH', 'Expected a recovery challenge.');
    }
    const { authority, replayReceipt } = await this.guardMutation(
      await this.loadAuthority(challenge.account),
      challenge,
      'recover',
    );
    if (replayReceipt) return this.replayResult(authority, replayReceipt);

    assertCredentialIdentity(challenge.newCredential);
    const active = activeCredentials(authority);
    if (active.length < authority.recoveryThreshold) {
      throw new AuthorityError('INSUFFICIENT_AUTHORITY', 'Not enough active credentials.');
    }
    for (const lostId of challenge.lostCredentialIds) {
      if (!authority.credentials.some((c) => c.id === lostId)) {
        throw new AuthorityError('UNKNOWN_CREDENTIAL', 'Lost credential is not on this account.', {
          credentialId: lostId,
        });
      }
    }
    if (authority.credentials.some((c) => c.id === challenge.newCredential.credentialId)) {
      throw new AuthorityError('ALREADY_ENROLLED', 'Replacement credential is already enrolled.');
    }

    const expected = await this.rebuildRecoveryChallenges(challenge, authority);
    this.assertChallengeMatches(proofs.possession, expected.possession, 'possession');
    if (
      !verifySignature(challenge.newCredential.publicKey, expected.possession, proofs.possession.signature)
    ) {
      throw new AuthorityError(
        'ASSERTION_INVALID',
        'The recovery device could not prove possession of its credential.',
      );
    }

    const authorization = proofs.authorization;
    if (!authorization) {
      throw new AuthorityError('UNAUTHORIZED', 'Recovery requires a surviving credential.');
    }
    this.assertChallengeMatches(authorization, expected.authorization, 'authorization');
    if (challenge.lostCredentialIds.includes(authorization.credentialId)) {
      throw new AuthorityError(
        'UNAUTHORIZED',
        'A credential marked as lost cannot authorize the recovery.',
        { credentialId: authorization.credentialId },
      );
    }
    this.assertActiveAuthorizer(authority, authorization);

    const survivors = active.filter(
      (c) => !challenge.lostCredentialIds.includes(c.id),
    ).length;
    if (survivors < authority.recoveryThreshold) {
      throw new AuthorityError('INSUFFICIENT_AUTHORITY', 'Not enough surviving credentials.');
    }

    return this.commitChange(authority, {
      type: 'recover',
      operationId: challenge.operationId,
      nonce: challenge.nonce,
      credentialId: challenge.newCredential.credentialId,
      actorCredentialId: authorization.credentialId,
      detail: `Recovered account; revoked ${challenge.lostCredentialIds.length} lost credential(s) and enrolled "${challenge.label}".`,
      mutate: (draft) => {
        for (const lostId of challenge.lostCredentialIds) {
          const record = draft.credentials.find((c) => c.id === lostId);
          if (record && record.status === 'active') {
            record.status = 'revoked';
            record.revokedAtVersion = draft.authorityVersion + 1;
          }
        }
        draft.credentials.push({
          id: challenge.newCredential.credentialId,
          account: draft.account,
          publicKey: challenge.newCredential.publicKey,
          role: challenge.role,
          label: challenge.label,
          status: 'active',
          enrolledAtVersion: draft.authorityVersion + 1,
          revokedAtVersion: null,
        });
      },
    });
  }

  private async applyProtectedActionUnlocked(
    challenge: ProtectedActionChallenge,
    proof: SignedChallenge,
  ): Promise<ProtectedActionGrant> {
    if (!challenge || challenge.kind !== 'authorize') {
      throw new AuthorityError('CHALLENGE_MISMATCH', 'Expected a protected-action challenge.');
    }
    const authority = await this.loadAuthority(challenge.account);
    if (authority.authorityVersion !== challenge.authorityVersion) {
      throw new AuthorityError(
        'STALE_CHALLENGE',
        'Authority changed since this action was prepared; re-prepare the action.',
        { expected: challenge.authorityVersion, actual: authority.authorityVersion },
      );
    }
    const expected = await this.rebuildProtectedActionChallenge(challenge);
    this.assertChallengeMatches(proof, expected, 'action');
    this.assertActiveAuthorizer(authority, proof);

    return {
      granted: true,
      account: challenge.account,
      action: challenge.action,
      payloadHash: challenge.payloadHash,
      operationId: challenge.operationId,
      credentialId: proof.credentialId,
      authorityVersion: authority.authorityVersion,
    };
  }

  // -- shared verification helpers ----------------------------------------

  private assertChallengeMatches(
    proof: SignedChallenge,
    expected: string,
    role: string,
  ): void {
    if (!proof || typeof proof.challenge !== 'string' || proof.challenge !== expected) {
      throw new AuthorityError(
        'CHALLENGE_MISMATCH',
        `The ${role} proof was not produced over the issued challenge.`,
        { role },
      );
    }
  }

  /**
   * The authorization boundary. A credential may only authorize when it is a
   * member of this account's authority set AND its status is `active`. This is
   * the single place revocation is enforced, for every operation.
   */
  private assertActiveAuthorizer(authority: AccountAuthority, proof: SignedChallenge): void {
    const credential = authority.credentials.find((c) => c.id === proof.credentialId);
    if (!credential) {
      throw new AuthorityError('UNKNOWN_CREDENTIAL', 'Authorizing credential is unknown.', {
        credentialId: proof.credentialId,
      });
    }
    if (credential.status !== 'active') {
      throw new AuthorityError(
        'REVOKED_CREDENTIAL',
        'This credential has been revoked and can no longer authorize operations.',
        { credentialId: proof.credentialId },
      );
    }
    if (!verifySignature(credential.publicKey, proof.challenge, proof.signature)) {
      throw new AuthorityError(
        'ASSERTION_INVALID',
        'Signature does not match the authorizing credential.',
        { credentialId: proof.credentialId },
      );
    }
  }

  /** Re-derive the enrollment challenges from the (untrusted) challenge object. */
  private async rebuildEnrollmentChallenges(
    challenge: EnrollmentChallenge,
    authority: AccountAuthority,
  ): Promise<{ possession: string; authorization: string | null }> {
    const payloadHash = await sha256Hex(
      canonicalize({
        kind: 'enroll',
        account: challenge.account,
        credentialId: challenge.newCredential.credentialId,
        publicKey: challenge.newCredential.publicKey,
        role: challenge.role,
        label: challenge.label,
      }),
    );
    const base = {
      account: challenge.account,
      operation: 'enroll' as const,
      operationId: challenge.operationId,
      nonce: challenge.nonce,
      authorityVersion: authority.authorityVersion,
      payloadHash,
    };
    return {
      possession: toBase64(buildChallengeBytes({ ...base, proof: 'possession' })),
      authorization: challenge.bootstrap
        ? null
        : toBase64(buildChallengeBytes({ ...base, proof: 'authorization' })),
    };
  }

  private async rebuildRevocationChallenge(
    challenge: RevocationChallenge,
    authority: AccountAuthority,
    activeAfter: number,
  ): Promise<string> {
    const payloadHash = await sha256Hex(
      canonicalize({
        kind: 'revoke',
        account: challenge.account,
        credentialId: challenge.credentialId,
        activeCredentialsAfter: activeAfter,
      }),
    );
    return toBase64(
      buildChallengeBytes({
        account: challenge.account,
        operation: 'revoke',
        operationId: challenge.operationId,
        nonce: challenge.nonce,
        authorityVersion: authority.authorityVersion,
        payloadHash,
        proof: 'authorization',
      }),
    );
  }

  private async rebuildRecoveryChallenges(
    challenge: RecoveryChallenge,
    authority: AccountAuthority,
  ): Promise<{ possession: string; authorization: string }> {
    const payloadHash = await sha256Hex(
      canonicalize({
        kind: 'recover',
        account: challenge.account,
        lostCredentialIds: [...challenge.lostCredentialIds].sort(),
        credentialId: challenge.newCredential.credentialId,
        publicKey: challenge.newCredential.publicKey,
        role: challenge.role,
        label: challenge.label,
      }),
    );
    const base = {
      account: challenge.account,
      operation: 'recover' as const,
      operationId: challenge.operationId,
      nonce: challenge.nonce,
      authorityVersion: authority.authorityVersion,
      payloadHash,
    };
    return {
      possession: toBase64(buildChallengeBytes({ ...base, proof: 'possession' })),
      authorization: toBase64(buildChallengeBytes({ ...base, proof: 'authorization' })),
    };
  }

  private async rebuildProtectedActionChallenge(
    challenge: ProtectedActionChallenge,
  ): Promise<string> {
    return toBase64(
      buildChallengeBytes({
        account: challenge.account,
        operation: 'authorize',
        operationId: challenge.operationId,
        nonce: challenge.nonce,
        authorityVersion: challenge.authorityVersion,
        payloadHash: challenge.payloadHash,
        proof: 'action',
      }),
    );
  }

  // -- commit --------------------------------------------------------------

  /**
   * Apply a mutation, append the audited event, persist, then anchor.
   *
   * Ordering is deliberate: state is persisted *before* any chain call, so a
   * provider outage can never leave a locally-applied change unrecorded. If the
   * anchor fails, the change stays locally applied with `chainTxHash: null` and
   * `syncPendingChanges` can converge it later.
   */
  private async commitChange(
    authority: AccountAuthority,
    change: {
      type: AuthorityOperation;
      operationId: string;
      nonce: number;
      credentialId: string;
      actorCredentialId: string | null;
      detail: string;
      mutate: (draft: AccountAuthority) => void;
    },
  ): Promise<AuthorityOperationResult> {
    const draft = structuredClone(authority) as AccountAuthority;
    change.mutate(draft);

    const activeCount = activeCredentials(draft).length;
    if (activeCount < 1) {
      // Invariant I1 — belt-and-braces; the per-operation guards already block this.
      throw new AuthorityError(
        'LAST_CREDENTIAL',
        'Refusing a change that would leave the account with zero active credentials.',
      );
    }

    draft.authorityVersion = authority.authorityVersion + 1;
    draft.lastOperationNonce = change.nonce;

    const previous = draft.auditLog[draft.auditLog.length - 1];
    const base = {
      seq: draft.auditLog.length,
      account: draft.account,
      type: change.type,
      credentialId: change.credentialId,
      actorCredentialId: change.actorCredentialId,
      authorityVersion: draft.authorityVersion,
      activeCredentials: activeCount,
      detail: change.detail,
      operationId: change.operationId,
      timestamp: this.now(),
      prevHash: previous ? previous.hash : await genesisHash(draft.account),
    };
    const hash = await sha256Hex(canonicalize(base));
    const event: AuthorityChangeEvent = { ...base, hash };
    draft.auditLog.push(event);

    const receipt: OperationReceipt = {
      operationId: change.operationId,
      operation: change.type,
      nonce: change.nonce,
      authorityVersion: draft.authorityVersion,
      changeSeq: event.seq,
      chainTxHash: null,
      appliedAt: event.timestamp,
    };
    draft.appliedOperations[change.operationId] = receipt;

    // Persist the authoritative local state before touching the chain.
    await this.persistence.save(draft.account, draft);

    let chainTxHash: string | null = null;
    let chainError: string | null = null;
    if (this.chain) {
      try {
        const anchored = await this.chain.submitAuthorityChange(event);
        chainTxHash = anchored.txHash;
        receipt.chainTxHash = chainTxHash;
        await this.persistence.save(draft.account, draft);
      } catch (error) {
        chainError = error instanceof Error ? error.message : String(error);
      }
    }

    return {
      ok: true,
      operation: change.type,
      account: draft.account,
      operationId: change.operationId,
      authorityVersion: draft.authorityVersion,
      change: event,
      idempotentReplay: false,
      chainTxHash,
      chainError,
      authority: draft,
    };
  }
}
