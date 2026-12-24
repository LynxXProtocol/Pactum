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
  ContractAuthResourceLimits,
  ContractAuthStandard,
  ContractAuthVerifier,
  PactParticipants,
  PactRole,
} from './types';
import {
  AccountThresholdResolver,
  buildChallengeMessage,
  computeChallengeDigest,
  fetchStellarAccountThresholds,
  generateHighEntropyToken,
  isContractAddress,
  isValidAnyStellarAddress,
  isValidStellarAddress,
  normalizeStellarAddress,
  signSessionToken,
  verifySessionToken,
  verifyStellarChallengeWithThresholds,
} from './signature';
import {
  SUPPORTED_CONTRACT_AUTH_STANDARDS,
  resolveContractAuthResourceLimits,
  verifyContractAuthWithBounds,
} from './contractAuth';
import { AuthStore, InMemoryAuthStore } from './store';

export interface AuthServiceOptions {
  store?: AuthStore;
  sessionSecret?: string;
  challengeTtlSeconds?: number;
  sessionTtlSeconds?: number;
  now?: () => number;
  domain?: string;
  networkPassphrase?: string;
  supportedContractAuthStandards?: readonly ContractAuthStandard[];
  contractAuthVerifier?: ContractAuthVerifier;
  contractAuthResourceLimits?: Partial<ContractAuthResourceLimits>;
  accountThresholdResolver?: AccountThresholdResolver;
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
  private readonly domain: string;
  private readonly networkPassphrase: string;
  private readonly supportedContractAuthStandards: readonly ContractAuthStandard[];
  private readonly contractAuthVerifier?: ContractAuthVerifier;
  private readonly contractAuthResourceLimits: ContractAuthResourceLimits;
  private readonly accountThresholdResolver?: AccountThresholdResolver;

  constructor(options: AuthServiceOptions = {}) {
    this.store = options.store ?? new InMemoryAuthStore();
    this.sessionSecret = resolveSessionSecret(options.sessionSecret);
    this.challengeTtlSeconds = options.challengeTtlSeconds ?? DEFAULT_CHALLENGE_TTL_SECONDS;
    this.sessionTtlSeconds = options.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
    this.now = options.now ?? (() => Date.now());
    this.domain = options.domain ?? process.env.AUTH_DOMAIN ?? 'pactum.local';
    this.networkPassphrase =
      options.networkPassphrase ??
      process.env.STELLAR_NETWORK_PASSPHRASE ??
      'Test SDF Network ; September 2015';
    this.supportedContractAuthStandards =
      options.supportedContractAuthStandards ?? SUPPORTED_CONTRACT_AUTH_STANDARDS;
    this.contractAuthVerifier = options.contractAuthVerifier;
    this.contractAuthResourceLimits = resolveContractAuthResourceLimits(
      options.contractAuthResourceLimits,
    );
    this.accountThresholdResolver =
      options.accountThresholdResolver ??
      (process.env.STELLAR_HORIZON_URL
        ? (addr) => fetchStellarAccountThresholds(addr, process.env.STELLAR_HORIZON_URL)
        : undefined);
  }

  async issueChallenge(input: {
    address: string;
    purpose?: AuthPurpose;
    context?: string;
    authStandard?: ContractAuthStandard;
    domain?: string;
    networkPassphrase?: string;
  }): Promise<AuthChallenge> {
    if (!isValidAnyStellarAddress(input.address)) {
      throw new AuthValidationError('INVALID_ADDRESS', 'Invalid Stellar account or contract address');
    }

    const address = normalizeStellarAddress(input.address);
    const isContract = isContractAddress(address);
    const purpose: AuthPurpose = input.purpose ?? 'auth_session';
    const domain = input.domain ?? this.domain;
    const networkPassphrase = input.networkPassphrase ?? this.networkPassphrase;

    let authStandard: ContractAuthStandard | 'ed25519' = 'ed25519';
    if (isContract) {
      const requestedStandard = input.authStandard ?? this.supportedContractAuthStandards[0];
      if (!requestedStandard || !this.supportedContractAuthStandards.includes(requestedStandard)) {
        throw new AuthValidationError(
          'UNSUPPORTED_AUTH_STANDARD',
          `Unsupported contract-account authentication standard: ${String(requestedStandard)}`,
        );
      }
      authStandard = requestedStandard;
    }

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
      domain,
      networkPassphrase,
      context: input.context,
    });

    const challengeDigest = computeChallengeDigest({
      challengeId,
      address,
      purpose,
      nonce,
      domain,
      networkPassphrase,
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
      accountType: isContract ? 'c_account' : 'g_account',
      authStandard,
      domain,
      networkPassphrase,
      challengeDigest,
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
    domain?: string;
    networkPassphrase?: string;
    authStandard?: ContractAuthStandard;
  }): Promise<{ token: string; subject: AuthenticatedSubject }> {
    if (!input.challengeId || !input.signature || !isValidAnyStellarAddress(input.address)) {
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

    await this.verifyChallengeProof(address, challenge, input.signature, {
      domain: input.domain,
      networkPassphrase: input.networkPassphrase,
      authStandard: input.authStandard,
    });

    // If this address is linked to a primary identity, resolve the root primary address
    // so linked addresses share the same primary subject and linked-address set.
    const linkedPrimary = await this.store.findPrimaryForAddress(address);
    const primaryAddress = linkedPrimary ?? address;
    await this.store.ensureUser(primaryAddress);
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
    input: {
      targetAddress: string;
      challengeId: string;
      signature: string;
      domain?: string;
      networkPassphrase?: string;
      authStandard?: ContractAuthStandard;
    },
  ): Promise<{ link: AccountLinkRecord; linkedAddresses: string[] }> {
    if (!isValidAnyStellarAddress(input.targetAddress)) {
      throw new AuthValidationError('INVALID_ADDRESS', 'Invalid target Stellar account or contract address');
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

    // Account-link challenges must be bound to the authenticated primary account;
    // a challenge issued for any other context (or with no context) cannot link.
    if (!challenge.context || normalizeStellarAddress(challenge.context) !== subject.primaryAddress) {
      throw new AuthForbiddenError(
        'LINK_CONTEXT_MISMATCH',
        'Account-link challenge must be bound to the authenticated primary account',
      );
    }

    await this.verifyChallengeProof(targetAddress, challenge, input.signature, {
      domain: input.domain,
      networkPassphrase: input.networkPassphrase,
      authStandard: input.authStandard,
    });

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
    if (!isValidAnyStellarAddress(targetAddress)) {
      throw new AuthValidationError('INVALID_ADDRESS', 'Invalid target Stellar account or contract address');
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
    if (!isValidAnyStellarAddress(input.newAddress)) {
      throw new AuthValidationError('INVALID_ADDRESS', 'Invalid Stellar account or contract address for role assignment');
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
    if (challenge.context !== expectedContext) {
      throw new AuthForbiddenError(
        'ROLE_CONTEXT_MISMATCH',
        'Role-change challenge must be bound to the pact and target role',
      );
    }

    await this.verifyChallengeProof(newAddress, challenge, input.signature);

    return { newAddress, verifiedBy: 'signed_challenge' };
  }

  async revokeSession(subject: AuthenticatedSubject): Promise<void> {
    await this.store.revokeSession(subject.sessionId, subject.expiresAt);
  }

  private async verifyChallengeProof(
    address: string,
    challenge: AuthChallenge,
    signature: string,
    expectedBinding?: {
      domain?: string;
      networkPassphrase?: string;
      authStandard?: ContractAuthStandard;
    },
  ): Promise<void> {
    const challengeDomain = challenge.domain ?? this.domain;
    const challengeNetwork = challenge.networkPassphrase ?? this.networkPassphrase;

    if (expectedBinding?.domain && expectedBinding.domain !== challengeDomain) {
      throw new AuthUnauthorizedError(
        'DOMAIN_MISMATCH',
        'Auth domain does not match issued challenge',
      );
    }
    if (
      expectedBinding?.networkPassphrase &&
      expectedBinding.networkPassphrase !== challengeNetwork
    ) {
      throw new AuthUnauthorizedError(
        'NETWORK_MISMATCH',
        'Auth network does not match issued challenge',
      );
    }

    if (isContractAddress(address)) {
      const standard: ContractAuthStandard =
        challenge.authStandard && challenge.authStandard !== 'ed25519'
          ? challenge.authStandard
          : this.supportedContractAuthStandards[0];

      if (expectedBinding?.authStandard && expectedBinding.authStandard !== standard) {
        throw new AuthValidationError(
          'AUTH_STANDARD_MISMATCH',
          'Requested authentication standard does not match issued challenge',
        );
      }

      const challengeDigest =
        challenge.challengeDigest ??
        computeChallengeDigest({
          challengeId: challenge.challengeId,
          address,
          purpose: challenge.purpose,
          nonce: challenge.nonce,
          domain: challengeDomain,
          networkPassphrase: challengeNetwork,
          issuedAt: challenge.issuedAt,
          expiresAt: challenge.expiresAt,
          context: challenge.context,
        });

      await verifyContractAuthWithBounds(
        this.contractAuthVerifier,
        {
          address,
          standard,
          challengeId: challenge.challengeId,
          nonce: challenge.nonce,
          domain: challengeDomain,
          networkPassphrase: challengeNetwork,
          challengeDigest,
          message: challenge.message,
          signature,
          resourceLimits: this.contractAuthResourceLimits,
        },
        this.supportedContractAuthStandards,
      );
      return;
    }

    const verification = await verifyStellarChallengeWithThresholds(
      address,
      challenge.message,
      signature,
      this.accountThresholdResolver,
    );
    if (!verification.valid) {
      throw new AuthUnauthorizedError(
        'INVALID_SIGNATURE',
        verification.reason ?? 'Signature verification failed',
      );
    }
  }
}
