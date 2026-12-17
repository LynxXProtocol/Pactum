import crypto from 'node:crypto';
import {
  AccountLinkRecord,
  AuthChallenge,
  AuthConflictError,
  AuthForbiddenError,
  AuthPurpose,
  AuthUnauthorizedError,
  AuthValidationError,
  AuthenticatedSubject,
  PactParticipants,
  PactRole,
} from './types';
import {
  buildChallengeMessage,
  generateHighEntropyToken,
  isValidStellarAddress,
  normalizeStellarAddress,
  signSessionToken,
  verifySessionToken,
  verifyStellarSignature,
} from './signature';
import { AuthStore, InMemoryAuthStore } from './store';

export interface AuthServiceOptions {
  store?: AuthStore;
  sessionSecret?: string;
  challengeTtlSeconds?: number;
  sessionTtlSeconds?: number;
  now?: () => number;
}

const DEFAULT_CHALLENGE_TTL_SECONDS = 300; // 5 minutes
const DEFAULT_SESSION_TTL_SECONDS = 3600 * 12; // 12 hours
const DEV_FALLBACK_SECRET = 'pactum-dev-auth-session-secret-change-in-production';

function resolveSessionSecret(explicit?: string): string {
  const candidate = explicit ?? process.env.AUTH_SESSION_SECRET;
  if (candidate && candidate.length >= 16) {
    return candidate;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('AUTH_SESSION_SECRET must be configured with at least 16 characters in production');
  }
  return DEV_FALLBACK_SECRET;
}

export class AuthService {
  private readonly store: AuthStore;
  private readonly sessionSecret: string;
  private readonly challengeTtlSeconds: number;
  private readonly sessionTtlSeconds: number;
  private readonly now: () => number;

  constructor(options: AuthServiceOptions = {}) {
    this.store = options.store ?? new InMemoryAuthStore();
    this.sessionSecret = resolveSessionSecret(options.sessionSecret);
    this.challengeTtlSeconds = options.challengeTtlSeconds ?? DEFAULT_CHALLENGE_TTL_SECONDS;
    this.sessionTtlSeconds = options.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
    this.now = options.now ?? (() => Date.now());
  }

  async issueChallenge(input: {
    address: string;
    purpose?: AuthPurpose;
    context?: string;
  }): Promise<AuthChallenge> {
    if (!isValidStellarAddress(input.address)) {
      throw new AuthValidationError('INVALID_ADDRESS', 'Invalid Stellar account address');
    }

    const address = normalizeStellarAddress(input.address);
    const purpose: AuthPurpose = input.purpose ?? 'auth_session';
    const nowMs = this.now();
    const issuedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + this.challengeTtlSeconds * 1000).toISOString();
    const challengeId = crypto.randomUUID();
    const nonce = generateHighEntropyToken(32);

    const message = buildChallengeMessage({
      challengeId,
      address,
      purpose,
      nonce,
      issuedAt,
      expiresAt,
      context: input.context,
    });

    const challenge: AuthChallenge = {
      challengeId,
      address,
      purpose,
      nonce,
      context: input.context,
      message,
      issuedAt,
      expiresAt,
      usedAt: null,
    };

    await this.store.saveChallenge(challenge);
    return challenge;
  }

  async verifyChallengeAndCreateSession(input: {
    challengeId: string;
    address: string;
    signature: string;
  }): Promise<{ token: string; subject: AuthenticatedSubject }> {
    if (!input.challengeId || !input.signature || !isValidStellarAddress(input.address)) {
      throw new AuthValidationError('INVALID_CREDENTIALS', 'challengeId, address, and signature are required');
    }

    const address = normalizeStellarAddress(input.address);
    const nowMs = this.now();
    const challenge = await this.store.consumeChallenge(
      input.challengeId,
      address,
      'auth_session',
      nowMs,
    );

    if (!challenge) {
      throw new AuthUnauthorizedError(
        'CHALLENGE_INVALID_OR_EXPIRED',
        'Authentication challenge is invalid, expired, or already used',
      );
    }

    if (!verifyStellarSignature(address, challenge.message, input.signature)) {
      throw new AuthUnauthorizedError('INVALID_SIGNATURE', 'Signature verification failed');
    }

    // If this address is linked to a primary identity, resolve the root primary address
    // so linked addresses share the same primary subject and linked-address set.
    const linkedPrimary = await this.store.findPrimaryForAddress(address);
    const primaryAddress = linkedPrimary ?? address;
    const linkedAddresses = await this.store.getLinkedAddresses(primaryAddress);

    const issuedAt = Math.floor(nowMs / 1000);
    const expiresAt = issuedAt + this.sessionTtlSeconds;
    const subject: AuthenticatedSubject = {
      primaryAddress,
      linkedAddresses,
      sessionId: crypto.randomUUID(),
      issuedAt,
      expiresAt,
    };

    const token = signSessionToken(subject, this.sessionSecret);
    return { token, subject };
  }

  async authenticateToken(token: string): Promise<AuthenticatedSubject> {
    const nowSeconds = Math.floor(this.now() / 1000);
    const parsed = verifySessionToken(token, this.sessionSecret, nowSeconds);
    if (!parsed) {
      throw new AuthUnauthorizedError('INVALID_SESSION', 'Session token is missing, invalid, or expired');
    }

    if (await this.store.isSessionRevoked(parsed.sessionId)) {
      throw new AuthUnauthorizedError('SESSION_REVOKED', 'Session has been revoked');
    }

    // Refresh linked addresses from store so link/unlink changes take effect immediately.
    const linkedAddresses = await this.store.getLinkedAddresses(parsed.primaryAddress);
    return {
      ...parsed,
      linkedAddresses,
    };
  }

  async linkAccount(
    subject: AuthenticatedSubject,
    input: { targetAddress: string; challengeId: string; signature: string },
  ): Promise<{ link: AccountLinkRecord; linkedAddresses: string[] }> {
    if (!isValidStellarAddress(input.targetAddress)) {
      throw new AuthValidationError('INVALID_ADDRESS', 'Invalid target Stellar account address');
    }

    const targetAddress = normalizeStellarAddress(input.targetAddress);
    if (targetAddress === subject.primaryAddress) {
      throw new AuthConflictError('SELF_LINK', 'Cannot link primary address to itself');
    }

    const nowMs = this.now();
    const challenge = await this.store.consumeChallenge(
      input.challengeId,
      targetAddress,
      'account_link',
      nowMs,
    );

    if (!challenge) {
      throw new AuthUnauthorizedError(
        'CHALLENGE_INVALID_OR_EXPIRED',
        'Account-link challenge is invalid, expired, or already used',
      );
    }

    // Ensure the challenge was specifically bound to this primary account when context is set.
    if (challenge.context && normalizeStellarAddress(challenge.context) !== subject.primaryAddress) {
      throw new AuthForbiddenError(
        'LINK_CONTEXT_MISMATCH',
        'Account-link challenge is bound to a different primary account',
      );
    }

    if (!verifyStellarSignature(targetAddress, challenge.message, input.signature)) {
      throw new AuthUnauthorizedError('INVALID_SIGNATURE', 'Target wallet signature verification failed');
    }

    const link = await this.store.linkAddress(
      subject.primaryAddress,
      targetAddress,
      new Date(nowMs).toISOString(),
    );
    const linkedAddresses = await this.store.getLinkedAddresses(subject.primaryAddress);
    return { link, linkedAddresses };
  }

  async unlinkAccount(
    subject: AuthenticatedSubject,
    targetAddress: string,
  ): Promise<{ unlinked: boolean; linkedAddresses: string[] }> {
    if (!isValidStellarAddress(targetAddress)) {
      throw new AuthValidationError('INVALID_ADDRESS', 'Invalid target Stellar account address');
    }
    const normalized = normalizeStellarAddress(targetAddress);
    const unlinked = await this.store.unlinkAddress(
      subject.primaryAddress,
      normalized,
      new Date(this.now()).toISOString(),
    );
    const linkedAddresses = await this.store.getLinkedAddresses(subject.primaryAddress);
    return { unlinked, linkedAddresses };
  }

  /**
   * Binds pact role changes (`buyer`, `seller`, `resolver`) to verified control:
   * - The actor must currently control the role being transferred (or be the seller when assigning an unset resolver).
   * - The `newAddress` must either already be a verified linked address of the actor OR provide a valid
   *   single-use `role_change` challenge signature from `newAddress` bound to `pactId:targetRole`.
   */
  async authorizeRoleChange(
    actor: AuthenticatedSubject,
    participants: PactParticipants,
    input: {
      pactId: string;
      targetRole: PactRole;
      newAddress: string;
      challengeId?: string;
      signature?: string;
    },
  ): Promise<{ newAddress: string; verifiedBy: 'linked_account' | 'signed_challenge' }> {
    if (!isValidStellarAddress(input.newAddress)) {
      throw new AuthValidationError('INVALID_ADDRESS', 'Invalid Stellar address for role assignment');
    }

    const newAddress = normalizeStellarAddress(input.newAddress);
    const actorAddresses = new Set([actor.primaryAddress, ...actor.linkedAddresses]);

    const currentHolder =
      input.targetRole === 'seller'
        ? participants.seller ?? participants.issuer
        : input.targetRole === 'buyer'
          ? participants.buyer ?? participants.counterparty
          : participants.resolver;

    if (currentHolder) {
      if (!actorAddresses.has(normalizeStellarAddress(currentHolder))) {
        throw new AuthForbiddenError(
          'ROLE_CHANGE_FORBIDDEN',
          `Only the current ${input.targetRole} may transfer the ${input.targetRole} role`,
        );
      }
    } else if (input.targetRole === 'resolver') {
      const seller = participants.seller ?? participants.issuer;
      const buyer = participants.buyer ?? participants.counterparty;
      const isSellerOrBuyer =
        (seller && actorAddresses.has(normalizeStellarAddress(seller))) ||
        (buyer && actorAddresses.has(normalizeStellarAddress(buyer)));
      if (!isSellerOrBuyer) {
        throw new AuthForbiddenError(
          'ROLE_CHANGE_FORBIDDEN',
          'Only a pact party may assign a resolver',
        );
      }
    } else {
      throw new AuthForbiddenError(
        'ROLE_CHANGE_FORBIDDEN',
        `Cannot assign ${input.targetRole} without an existing authorized party`,
      );
    }

    if (actorAddresses.has(newAddress)) {
      return { newAddress, verifiedBy: 'linked_account' };
    }

    if (!input.challengeId || !input.signature) {
      throw new AuthUnauthorizedError(
        'ROLE_PROOF_REQUIRED',
        'Role assignment to an unlinked address requires a signed role_change challenge',
      );
    }

    const nowMs = this.now();
    const challenge = await this.store.consumeChallenge(
      input.challengeId,
      newAddress,
      'role_change',
      nowMs,
    );
    if (!challenge) {
      throw new AuthUnauthorizedError(
        'CHALLENGE_INVALID_OR_EXPIRED',
        'Role-change challenge is invalid, expired, or already used',
      );
    }

    const expectedContext = `${input.pactId}:${input.targetRole}`;
    if (challenge.context && challenge.context !== expectedContext) {
      throw new AuthForbiddenError(
        'ROLE_CONTEXT_MISMATCH',
        'Role-change challenge context does not match pactId and targetRole',
      );
    }

    if (!verifyStellarSignature(newAddress, challenge.message, input.signature)) {
      throw new AuthUnauthorizedError('INVALID_SIGNATURE', 'Target role address signature verification failed');
    }

    return { newAddress, verifiedBy: 'signed_challenge' };
  }

  async revokeSession(subject: AuthenticatedSubject): Promise<void> {
    await this.store.revokeSession(subject.sessionId, subject.expiresAt);
  }
}
