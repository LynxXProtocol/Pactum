/**
 * Profile Ownership & Dual-Control Account Linking Service (Issue #509).
 *
 * Security & Complexity:
 * - O(1) ownership, handle, and nonce lookups via Map/Set indices.
 * - Every mutating operation requires a valid, non-expired, non-replayed `SignedActionProof`.
 * - Account linking requires cryptographic control proofs from BOTH the primary wallet
 *   AND the target wallet bound to the same canonical challenge payload.
 * - Revocation is explicit, auditable, idempotent, and may be triggered by either
 *   the primary wallet or the linked wallet itself.
 */
import {
  PROFILE_OWNERSHIP_POLICY_VERSION,
  ProfileError,
  type AccountLinkChallenge,
  type Clock,
  type LinkedWalletRecord,
  type ProfileAuditEvent,
  type PublicProfile,
  type SignedActionProof,
  type WalletSignatureVerifier,
} from './types';

export const DEFAULT_CHALLENGE_TTL_SECONDS = 300;

export function normalizeWallet(address: string): string {
  const trimmed = address.trim().toUpperCase();
  if (!trimmed || trimmed.length < 10) {
    throw new ProfileError('INVALID_INPUT', 'Wallet address must be a valid non-empty address.');
  }
  return trimmed;
}

export function normalizeHandle(handle: string): string {
  const normalized = handle.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(normalized)) {
    throw new ProfileError(
      'INVALID_INPUT',
      'Handle must be 3-32 characters of lowercase letters, digits, underscores, or hyphens.',
    );
  }
  return normalized;
}

/** Canonical payload builders bound to action type, actor, target, and nonce. */
export function buildCreateProfilePayload(wallet: string, handle: string, nonce: string): string {
  return `pactum:profile:create:v1:${normalizeWallet(wallet)}:${normalizeHandle(handle)}:${nonce}`;
}

export function buildUpdateProfilePayload(
  profileId: string,
  primaryWallet: string,
  displayName: string,
  nonce: string,
): string {
  return `pactum:profile:update:v1:${profileId}:${normalizeWallet(primaryWallet)}:${displayName.trim()}:${nonce}`;
}

export function buildLinkChallengePayload(
  profileId: string,
  primaryWallet: string,
  targetWallet: string,
  nonce: string,
  expiresAt: number,
): string {
  return `pactum:profile:link:v1:${profileId}:${normalizeWallet(primaryWallet)}:${normalizeWallet(targetWallet)}:${nonce}:${expiresAt}`;
}

export function buildRevokeLinkPayload(
  profileId: string,
  actorWallet: string,
  targetWallet: string,
  nonce: string,
): string {
  return `pactum:profile:revoke:v1:${profileId}:${normalizeWallet(actorWallet)}:${normalizeWallet(targetWallet)}:${nonce}`;
}

export interface ProfileOwnershipDeps {
  readonly verifier: WalletSignatureVerifier;
  readonly clock: Clock;
  readonly onAudit?: (event: ProfileAuditEvent) => void;
}

interface MutableProfile {
  readonly profileId: string;
  readonly primaryWallet: string;
  handle: string;
  displayName: string;
  readonly linkedWallets: Map<string, LinkedWalletRecord>;
  version: number;
  readonly createdAt: number;
  updatedAt: number;
}

export class ProfileOwnershipService {
  private readonly profilesById = new Map<string, MutableProfile>();
  /** Maps every currently active wallet (primary or linked) -> profileId in O(1). */
  private readonly walletToProfileId = new Map<string, string>();
  /** Maps normalized handle -> profileId in O(1). */
  private readonly handleToProfileId = new Map<string, string>();
  private readonly challenges = new Map<string, AccountLinkChallenge>();
  /** Single-use nonce set scoped by `wallet:nonce` to prevent replay in O(1). */
  private readonly usedNonces = new Set<string>();
  private readonly auditLog: ProfileAuditEvent[] = [];
  private seq = 0;

  private readonly deps: ProfileOwnershipDeps;

  constructor(deps: ProfileOwnershipDeps) {
    this.deps = deps;
  }

  getProfile(profileId: string): PublicProfile | null {
    const p = this.profilesById.get(profileId);
    return p ? this.toPublicProfile(p) : null;
  }

  getProfileByWallet(wallet: string): PublicProfile | null {
    const id = this.walletToProfileId.get(normalizeWallet(wallet));
    return id ? this.getProfile(id) : null;
  }

  getActiveWallets(profileId: string): readonly string[] {
    const p = this.profilesById.get(profileId);
    if (!p) return [];
    const active = [p.primaryWallet];
    for (const rec of p.linkedWallets.values()) {
      if (rec.status === 'active') active.push(rec.wallet);
    }
    return active;
  }

  getAuditLog(): readonly ProfileAuditEvent[] {
    return [...this.auditLog];
  }

  /**
   * Creates a canonical public profile owned by `primaryWallet`.
   * Rejects duplicate profiles for the same wallet, taken handles, and missing/invalid signatures.
   */
  createProfile(input: {
    readonly primaryWallet: string;
    readonly handle: string;
    readonly displayName: string;
    readonly proof: SignedActionProof | null | undefined;
  }): PublicProfile {
    const primaryWallet = normalizeWallet(input.primaryWallet);
    const handle = normalizeHandle(input.handle);
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw new ProfileError('INVALID_INPUT', 'Display name is required.');
    }

    if (this.walletToProfileId.has(primaryWallet)) {
      throw new ProfileError('DUPLICATE_PROFILE', 'Wallet already belongs to an active profile.');
    }
    if (this.handleToProfileId.has(handle)) {
      throw new ProfileError('HANDLE_TAKEN', `Handle "${handle}" is already registered.`);
    }

    const payload = buildCreateProfilePayload(primaryWallet, handle, input.proof?.nonce ?? '');
    this.verifyProofOrThrow(input.proof, primaryWallet, payload);

    const now = this.deps.clock.nowSeconds();
    const profileId = `prof_${++this.seq}`;
    const profile: MutableProfile = {
      profileId,
      primaryWallet,
      handle,
      displayName,
      linkedWallets: new Map(),
      version: 1,
      createdAt: now,
      updatedAt: now,
    };

    this.profilesById.set(profileId, profile);
    this.walletToProfileId.set(primaryWallet, profileId);
    this.handleToProfileId.set(handle, profileId);
    this.recordAudit({
      timestamp: now,
      type: 'profile.created',
      profileId,
      actorWallet: primaryWallet,
    });

    return this.toPublicProfile(profile);
  }

  /**
   * Updates public profile metadata. Requires a fresh signed proof from `primaryWallet`
   * (defeats stolen-session mutations).
   */
  updateProfile(input: {
    readonly profileId: string;
    readonly displayName: string;
    readonly proof: SignedActionProof | null | undefined;
  }): PublicProfile {
    const profile = this.requireProfile(input.profileId);
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw new ProfileError('INVALID_INPUT', 'Display name cannot be empty.');
    }

    const payload = buildUpdateProfilePayload(
      profile.profileId,
      profile.primaryWallet,
      displayName,
      input.proof?.nonce ?? '',
    );
    this.verifyProofOrThrow(input.proof, profile.primaryWallet, payload);

    const now = this.deps.clock.nowSeconds();
    profile.displayName = displayName;
    profile.version += 1;
    profile.updatedAt = now;

    this.recordAudit({
      timestamp: now,
      type: 'profile.updated',
      profileId: profile.profileId,
      actorWallet: profile.primaryWallet,
    });

    return this.toPublicProfile(profile);
  }

  /**
   * Phase 1 of Dual-Control Linking: Primary wallet initiates a time-bounded link challenge.
   * Does NOT activate the link until Phase 2 (`completeLink`) verifies the target wallet's signature.
   */
  initiateLink(input: {
    readonly profileId: string;
    readonly targetWallet: string;
    readonly primaryProof: SignedActionProof | null | undefined;
    readonly ttlSeconds?: number;
  }): AccountLinkChallenge {
    const profile = this.requireProfile(input.profileId);
    const targetWallet = normalizeWallet(input.targetWallet);

    if (targetWallet === profile.primaryWallet) {
      throw new ProfileError('SELF_LINK_NOT_ALLOWED', 'Cannot link a wallet to itself.');
    }
    if (this.walletToProfileId.has(targetWallet)) {
      throw new ProfileError(
        'WALLET_ALREADY_LINKED',
        'Target wallet is already owned by or linked to an active profile.',
      );
    }

    const now = this.deps.clock.nowSeconds();
    const expiresAt =
      input.primaryProof?.expiresAt ?? now + (input.ttlSeconds ?? DEFAULT_CHALLENGE_TTL_SECONDS);
    if (expiresAt <= now) {
      throw new ProfileError('CHALLENGE_EXPIRED', 'Link challenge expiry must be in the future.');
    }

    const nonce = input.primaryProof?.nonce ?? '';
    const payload = buildLinkChallengePayload(
      profile.profileId,
      profile.primaryWallet,
      targetWallet,
      nonce,
      expiresAt,
    );
    this.verifyProofOrThrow(input.primaryProof, profile.primaryWallet, payload);

    const challengeId = `lnk_${++this.seq}`;
    const challenge: AccountLinkChallenge = {
      challengeId,
      profileId: profile.profileId,
      primaryWallet: profile.primaryWallet,
      targetWallet,
      nonce,
      createdAt: now,
      expiresAt,
      status: 'pending_target',
    };

    this.challenges.set(challengeId, challenge);
    this.recordAudit({
      timestamp: now,
      type: 'link.initiated',
      profileId: profile.profileId,
      actorWallet: profile.primaryWallet,
      targetWallet,
      challengeId,
    });

    return challenge;
  }

  /**
   * Phase 2 of Dual-Control Linking: Target wallet signs the exact same challenge payload.
   * Idempotent if the same completed challenge is re-submitted.
   */
  completeLink(input: {
    readonly challengeId: string;
    readonly targetProof: SignedActionProof | null | undefined;
  }): { readonly profile: PublicProfile; readonly idempotentReplay: boolean } {
    const challenge = this.challenges.get(input.challengeId);
    if (!challenge) {
      throw new ProfileError(
        'CHALLENGE_NOT_FOUND',
        `Unknown link challenge "${input.challengeId}".`,
      );
    }

    const profile = this.requireProfile(challenge.profileId);
    if (challenge.status === 'completed') {
      return { profile: this.toPublicProfile(profile), idempotentReplay: true };
    }

    const now = this.deps.clock.nowSeconds();
    if (now > challenge.expiresAt) {
      this.challenges.set(challenge.challengeId, { ...challenge, status: 'expired' });
      throw new ProfileError('CHALLENGE_EXPIRED', 'Link challenge has expired.');
    }

    if (this.walletToProfileId.has(challenge.targetWallet)) {
      throw new ProfileError(
        'WALLET_ALREADY_LINKED',
        'Target wallet was linked to another profile before this challenge completed.',
      );
    }

    if (!input.targetProof) {
      throw new ProfileError(
        'ONE_SIDED_LINK_INCOMPLETE',
        'Target wallet signature is required to complete dual-control account linking.',
      );
    }

    const payload = buildLinkChallengePayload(
      challenge.profileId,
      challenge.primaryWallet,
      challenge.targetWallet,
      challenge.nonce,
      challenge.expiresAt,
    );
    this.verifyProofOrThrow(input.targetProof, challenge.targetWallet, payload);

    profile.linkedWallets.set(challenge.targetWallet, {
      wallet: challenge.targetWallet,
      linkedAt: now,
      status: 'active',
    });
    profile.version += 1;
    profile.updatedAt = now;

    this.walletToProfileId.set(challenge.targetWallet, profile.profileId);
    this.challenges.set(challenge.challengeId, { ...challenge, status: 'completed' });

    this.recordAudit({
      timestamp: now,
      type: 'link.completed',
      profileId: profile.profileId,
      actorWallet: challenge.targetWallet,
      targetWallet: challenge.targetWallet,
      challengeId: challenge.challengeId,
    });

    return { profile: this.toPublicProfile(profile), idempotentReplay: false };
  }

  /**
   * Explicitly revokes a linked wallet. Authorized by EITHER `primaryWallet` OR `targetWallet`.
   * Immediately removes `targetWallet` from active ownership and history aggregation.
   * Idempotent if already revoked.
   */
  revokeLink(input: {
    readonly profileId: string;
    readonly targetWallet: string;
    readonly proof: SignedActionProof | null | undefined;
  }): { readonly profile: PublicProfile; readonly alreadyRevoked: boolean } {
    const profile = this.requireProfile(input.profileId);
    const targetWallet = normalizeWallet(input.targetWallet);
    const existing = profile.linkedWallets.get(targetWallet);

    if (!existing) {
      throw new ProfileError(
        'LINK_NOT_FOUND',
        `Wallet ${targetWallet} is not linked to profile ${profile.profileId}.`,
      );
    }

    if (!input.proof) {
      throw new ProfileError(
        'STOLEN_SESSION_REJECTED',
        'Signed proof is required to revoke a linked wallet.',
      );
    }

    const actorWallet = normalizeWallet(input.proof.wallet);
    if (actorWallet !== profile.primaryWallet && actorWallet !== targetWallet) {
      throw new ProfileError(
        'UNAUTHORIZED_SIGNER',
        'Only the profile primary wallet or the linked wallet itself may revoke this link.',
      );
    }

    const payload = buildRevokeLinkPayload(
      profile.profileId,
      actorWallet,
      targetWallet,
      input.proof.nonce,
    );
    this.verifyProofOrThrow(input.proof, actorWallet, payload);

    if (existing.status === 'revoked') {
      return { profile: this.toPublicProfile(profile), alreadyRevoked: true };
    }

    const now = this.deps.clock.nowSeconds();
    profile.linkedWallets.set(targetWallet, {
      ...existing,
      status: 'revoked',
      revokedAt: now,
      revokedBy: actorWallet,
    });
    profile.version += 1;
    profile.updatedAt = now;

    if (this.walletToProfileId.get(targetWallet) === profile.profileId) {
      this.walletToProfileId.delete(targetWallet);
    }

    this.recordAudit({
      timestamp: now,
      type: 'link.revoked',
      profileId: profile.profileId,
      actorWallet,
      targetWallet,
    });

    return { profile: this.toPublicProfile(profile), alreadyRevoked: false };
  }

  private requireProfile(profileId: string): MutableProfile {
    const profile = this.profilesById.get(profileId);
    if (!profile) {
      throw new ProfileError('PROFILE_NOT_FOUND', `Profile "${profileId}" does not exist.`);
    }
    return profile;
  }

  private verifyProofOrThrow(
    proof: SignedActionProof | null | undefined,
    expectedWallet: string,
    payload: string,
  ): void {
    if (!proof || !proof.signature || !proof.nonce) {
      throw new ProfileError(
        'STOLEN_SESSION_REJECTED',
        'Cryptographic wallet signature proof is required; session credentials alone are insufficient.',
      );
    }

    const signer = normalizeWallet(proof.wallet);
    if (signer !== expectedWallet) {
      throw new ProfileError(
        'UNAUTHORIZED_SIGNER',
        `Expected signature from ${expectedWallet}, received ${signer}.`,
      );
    }

    const now = this.deps.clock.nowSeconds();
    if (now > proof.expiresAt || proof.issuedAt > proof.expiresAt) {
      throw new ProfileError('CHALLENGE_EXPIRED', 'Signed action proof has expired.');
    }

    const nonceKey = `${signer}:${proof.nonce}`;
    if (this.usedNonces.has(nonceKey)) {
      throw new ProfileError('NONCE_REPLAYED', 'Action proof nonce has already been consumed.');
    }

    const valid = this.deps.verifier.verify({
      wallet: signer,
      payload,
      signature: proof.signature,
    });
    if (!valid) {
      throw new ProfileError('UNAUTHORIZED_SIGNER', 'Wallet signature verification failed.');
    }

    this.usedNonces.add(nonceKey);
  }

  private recordAudit(event: ProfileAuditEvent): void {
    this.auditLog.push(event);
    this.deps.onAudit?.(event);
  }

  private toPublicProfile(p: MutableProfile): PublicProfile {
    return {
      policyVersion: PROFILE_OWNERSHIP_POLICY_VERSION,
      profileId: p.profileId,
      primaryWallet: p.primaryWallet,
      handle: p.handle,
      displayName: p.displayName,
      linkedWallets: Array.from(p.linkedWallets.values()),
      version: p.version,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }
}
