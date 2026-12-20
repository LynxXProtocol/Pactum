import crypto from 'node:crypto';
import { Pool } from 'pg';
import { evaluatePactAction, type PactMoneyRuleContext, type PactRuleActor } from '@pactum/domain';
import { PactRole, normalizeStellarAddress } from '../../auth';
import {
  CreateInvitationResult,
  InvitationPreview,
  PactConflictError,
  PactForbiddenError,
  PactGoneError,
  PactInvitationRecord,
  PactInboxStoreQuery,
  PactNotFoundError,
  PactPartySnapshot,
  PactRecord,
  PactStatus,
  PactTerms,
  PactValidationError,
  PactVersionRecord,
  PublicPactInvitation,
} from './types';
import {
  assertTermsHash,
  canonicalizePactTerms,
  computeTermsHash,
  PACT_TERMS_HASH_VERSION,
} from './terms';
import {
  comparePactTerms,
  comparePactVersions,
  type PactVersionComparison,
} from './versionComparison';

function partiesOf(record: {
  seller: string;
  buyer: string | null;
  resolver: string | null;
}): PactPartySnapshot {
  return {
    seller: record.seller,
    buyer: record.buyer,
    resolver: record.resolver,
  };
}

function sameParties(
  left: PactPartySnapshot | undefined,
  right: PactPartySnapshot | undefined,
): boolean {
  if (!left || !right) return true;
  return (
    left.seller === right.seller &&
    left.buyer === right.buyer &&
    left.resolver === right.resolver
  );
}

function assertPactTermsIntegrity(pact: {
  terms: PactTerms;
  termsHash: string;
  termsHashVersion?: string;
}): void {
  assertTermsHash(pact.terms, pact.termsHash, {
    version: pact.termsHashVersion ?? null,
  });
}

function assertVersionIntegrity(version: PactVersionRecord): void {
  assertTermsHash(version.terms, version.termsHash, {
    version: version.termsHashVersion ?? null,
  });
}

/**
 * Verifies that the document a buyer is accepting is the exact version pinned
 * by the invitation and that amount, parties and deadline were not changed
 * after acceptance data was snapshotted.
 */
function assertPinnedDocumentIntegrity(
  pact: PactRecord,
  version: PactVersionRecord,
  invitation?: Pick<PactInvitationRecord, 'termsHash' | 'parties'>,
): void {
  assertVersionIntegrity(version);
  assertPactTermsIntegrity(pact);

  if (invitation && invitation.termsHash !== version.termsHash) {
    throw new PactConflictError(
      'TERMS_HASH_MISMATCH',
      'Invitation terms do not match the pinned pact version',
    );
  }
  if (pact.termsHash !== version.termsHash) {
    throw new PactConflictError(
      'TERMS_HASH_MISMATCH',
      'Current pact terms do not match the pinned version hash',
    );
  }

  const comparison = comparePactTerms(pact.terms, version.terms);
  if (!comparison.identical) {
    throw new PactConflictError(
      'TERMS_HASH_MISMATCH',
      'Current pact terms differ from the pinned version',
    );
  }

  const currentParties = partiesOf(pact);
  if (version.parties && !sameParties(version.parties, currentParties)) {
    throw new PactConflictError(
      'PARTIES_CHANGED',
      'Pact parties changed after this version was pinned',
    );
  }
  if (invitation?.parties && !sameParties(invitation.parties, currentParties)) {
    throw new PactConflictError(
      'PARTIES_CHANGED',
      'Pact parties changed after this invitation was issued',
    );
  }
  if (
    invitation?.parties &&
    version.parties &&
    !sameParties(invitation.parties, version.parties)
  ) {
    throw new PactConflictError(
      'PARTIES_CHANGED',
      'Pact parties changed after this invitation was issued',
    );
  }
}

export function generateInvitationToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashInvitationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function toPublicInvitation(inv: PactInvitationRecord): PublicPactInvitation {
  const { tokenHash: _stripped, ...rest } = inv;
  return rest;
}

export interface PactStore {
  createDraft(input: {
    seller: string;
    terms: PactTerms;
    resolver?: string | null;
    nowMs?: number;
  }): Promise<PactRecord>;

  getPact(pactId: string): Promise<PactRecord | null>;
  listPactsForAddresses(
    addresses: readonly string[],
    query?: PactInboxStoreQuery,
  ): Promise<PactRecord[]>;
  listVersions(pactId: string): Promise<PactVersionRecord[]>;

  compareVersions(input: {
    pactId: string;
    fromVersion: number;
    toVersion: number;
    actorAddresses?: readonly string[];
  }): Promise<PactVersionComparison>;

  updateDraft(input: {
    pactId: string;
    actorAddresses: readonly string[];
    expectedVersion: number;
    terms: PactTerms;
    nowMs?: number;
  }): Promise<PactRecord>;

  createInvitation(input: {
    pactId: string;
    actorAddresses: readonly string[];
    createdBy: string;
    expiresInSeconds: number;
    intendedBuyer?: string | null;
    nowMs?: number;
  }): Promise<CreateInvitationResult>;

  listInvitations(
    pactId: string,
    actorAddresses: readonly string[],
  ): Promise<PublicPactInvitation[]>;

  revokeInvitation(input: {
    pactId: string;
    invitationId: string;
    actorAddresses: readonly string[];
    nowMs?: number;
  }): Promise<PublicPactInvitation>;

  inspectInvitation(input: {
    rawToken: string;
    actorAddresses: readonly string[];
    nowMs?: number;
  }): Promise<InvitationPreview>;

  acceptInvitation(input: {
    rawToken: string;
    buyerAddress: string;
    actorAddresses: readonly string[];
    expectedVersion?: number;
    nowMs?: number;
  }): Promise<PactRecord>;

  updateRole(input: {
    pactId: string;
    targetRole: PactRole;
    newAddress: string;
    actorAddresses: readonly string[];
    nowMs?: number;
  }): Promise<PactRecord>;
}

function hasAnyAddress(
  target: string | null | undefined,
  actorAddresses: readonly string[],
): boolean {
  if (!target) return false;
  const norm = normalizeStellarAddress(target);
  return actorAddresses.some((addr) => normalizeStellarAddress(addr) === norm);
}

/**
 * Resolves the caller-visible role for an inbox item, matching the priority
 * used by the HTTP authorization boundary: seller, then buyer, then resolver.
 */
export function resolvePactInboxRole(
  pact: Pick<PactRecord, 'seller' | 'buyer' | 'resolver'>,
  actorAddresses: readonly string[],
): PactRole | null {
  if (hasAnyAddress(pact.seller, actorAddresses)) return 'seller';
  if (hasAnyAddress(pact.buyer, actorAddresses)) return 'buyer';
  if (hasAnyAddress(pact.resolver, actorAddresses)) return 'resolver';
  return null;
}

function ruleContext(
  status: PactStatus,
  targetRole?: PactRole,
  resolverConfigured?: boolean,
): PactMoneyRuleContext {
  const agreementState: PactMoneyRuleContext['agreementState'] =
    status === 'draft' ? 'draft' : status === 'cancelled' ? 'cancelled' : 'accepted';
  const lifecycle: PactMoneyRuleContext['lifecycle'] =
    status === 'frozen' ? 'frozen' : status === 'cancelled' ? 'closed' : 'active';
  return {
    agreementState,
    fundingState: status === 'draft' ? ('draft' as const) : ('awaiting_funding' as const),
    lifecycle,
    workState: 'no_delivery' as const,
    targetRole,
    resolverConfigured,
  };
}

function roleChangeActor(
  pact: PactRecord,
  targetRole: PactRole,
  actorAddresses: readonly string[],
): PactRuleActor {
  const currentHolder =
    targetRole === 'seller' ? pact.seller : targetRole === 'buyer' ? pact.buyer : pact.resolver;
  if (currentHolder && hasAnyAddress(currentHolder, actorAddresses)) return targetRole;
  if (targetRole === 'resolver' && !pact.resolver) {
    if (hasAnyAddress(pact.seller, actorAddresses)) return 'seller';
    if (hasAnyAddress(pact.buyer, actorAddresses)) return 'buyer';
  }
  return 'outsider';
}

export function assertRoleChangeAllowed(
  pact: PactRecord,
  targetRole: PactRole,
  actorAddresses: readonly string[],
): void {
  const decision = evaluatePactAction(
    'change_parties',
    roleChangeActor(pact, targetRole, actorAddresses),
    ruleContext(pact.status, targetRole, pact.resolver !== null),
  );
  if (decision.allowed) return;
  if (decision.reason === 'ACTOR_NOT_AUTHORIZED') {
    throw new PactForbiddenError(
      'ROLE_CHANGE_FORBIDDEN',
      'Only an authorized pact participant may change this role',
    );
  }
  throw new PactConflictError(
    'PACT_FROZEN',
    'Accepted pact parties and resolver cannot be changed',
  );
}

export class InMemoryPactStore implements PactStore {
  private readonly pacts = new Map<string, PactRecord>();
  private readonly versions = new Map<string, PactVersionRecord[]>();
  private readonly invitations = new Map<string, PactInvitationRecord>();
  private readonly tokenIndex = new Map<string, string>(); // tokenHash -> invitationId

  async createDraft(input: {
    seller: string;
    terms: PactTerms;
    resolver?: string | null;
    nowMs?: number;
  }): Promise<PactRecord> {
    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    const seller = normalizeStellarAddress(input.seller);
    const resolver = input.resolver ? normalizeStellarAddress(input.resolver) : null;
    if (resolver && resolver === seller) {
      throw new PactValidationError('SELF_RESOLVER', 'Seller cannot be the resolver');
    }

    const id = crypto.randomUUID();
    const terms = canonicalizePactTerms(input.terms);
    const termsHash = computeTermsHash(terms);
    const pact: PactRecord = {
      id,
      seller,
      buyer: null,
      resolver,
      status: 'draft',
      currentVersion: 1,
      acceptedVersion: null,
      termsHash,
      termsHashVersion: PACT_TERMS_HASH_VERSION,
      terms: structuredClone(terms),
      createdAt: nowIso,
      updatedAt: nowIso,
      acceptedAt: null,
    };

    const version: PactVersionRecord = {
      pactId: id,
      version: 1,
      terms: structuredClone(terms),
      termsHash,
      termsHashVersion: PACT_TERMS_HASH_VERSION,
      parties: partiesOf(pact),
      createdBy: seller,
      createdAt: nowIso,
      frozen: false,
    };

    this.pacts.set(id, pact);
    this.versions.set(id, [version]);
    return structuredClone(pact);
  }

  async getPact(pactId: string): Promise<PactRecord | null> {
    const pact = this.pacts.get(pactId);
    return pact ? structuredClone(pact) : null;
  }

  async listPactsForAddresses(
    addresses: readonly string[],
    query: PactInboxStoreQuery = {},
  ): Promise<PactRecord[]> {
    const cursorMs = query.after ? Date.parse(query.after.time) : null;
    const out: PactRecord[] = [];
    for (const pact of this.pacts.values()) {
      const role = resolvePactInboxRole(pact, addresses);
      if (!role) continue;
      if (query.role && role !== query.role) continue;
      if (query.after) {
        const updatedMs = Date.parse(pact.updatedAt);
        if (!(updatedMs < cursorMs! || (updatedMs === cursorMs && pact.id < query.after.id))) {
          continue;
        }
      }
      out.push(structuredClone(pact));
    }
    out.sort((a, b) => {
      const timeDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      if (timeDiff !== 0) return timeDiff;
      if (a.id === b.id) return 0;
      return a.id < b.id ? 1 : -1;
    });
    return query.limit !== undefined ? out.slice(0, query.limit) : out;
  }

  async listVersions(pactId: string): Promise<PactVersionRecord[]> {
    const list = this.versions.get(pactId);
    if (!list) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    return structuredClone(list);
  }

  async compareVersions(input: {
    pactId: string;
    fromVersion: number;
    toVersion: number;
    actorAddresses?: readonly string[];
  }): Promise<PactVersionComparison> {
    if (!Number.isInteger(input.fromVersion) || input.fromVersion < 1) {
      throw new PactValidationError('INVALID_VERSION', 'fromVersion must be a positive integer');
    }
    if (!Number.isInteger(input.toVersion) || input.toVersion < 1) {
      throw new PactValidationError('INVALID_VERSION', 'toVersion must be a positive integer');
    }

    const pact = this.pacts.get(input.pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    if (input.actorAddresses && !this.isParticipant(pact, input.actorAddresses)) {
      throw new PactForbiddenError(
        'PACT_ACCESS_DENIED',
        'Authenticated wallet is not authorized to compare this pact',
      );
    }

    const list = this.versions.get(pact.id) ?? [];
    const from = list.find((entry) => entry.version === input.fromVersion);
    const to = list.find((entry) => entry.version === input.toVersion);
    if (!from || !to) {
      throw new PactNotFoundError('VERSION_NOT_FOUND', 'Pact version not found');
    }
    return comparePactVersions(structuredClone(from), structuredClone(to));
  }

  private isParticipant(pact: PactRecord, actorAddresses: readonly string[]): boolean {
    return (
      hasAnyAddress(pact.seller, actorAddresses) ||
      hasAnyAddress(pact.buyer, actorAddresses) ||
      hasAnyAddress(pact.resolver, actorAddresses)
    );
  }

  async updateDraft(input: {
    pactId: string;
    actorAddresses: readonly string[];
    expectedVersion: number;
    terms: PactTerms;
    nowMs?: number;
  }): Promise<PactRecord> {
    const pact = this.pacts.get(input.pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');

    if (!hasAnyAddress(pact.seller, input.actorAddresses)) {
      throw new PactForbiddenError('SELLER_ONLY', 'Only the pact seller may edit draft terms');
    }

    if (!evaluatePactAction('edit_terms', 'seller', ruleContext(pact.status)).allowed) {
      throw new PactConflictError('PACT_FROZEN', 'Accepted or frozen pacts cannot be edited');
    }

    if (pact.currentVersion !== input.expectedVersion) {
      throw new PactConflictError(
        'STALE_VERSION',
        `Expected version ${input.expectedVersion}, but current version is ${pact.currentVersion}`,
      );
    }

    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    const nextVersion = pact.currentVersion + 1;
    const terms = canonicalizePactTerms(input.terms);
    const termsHash = computeTermsHash(terms);

    const updated: PactRecord = {
      ...pact,
      currentVersion: nextVersion,
      termsHash,
      termsHashVersion: PACT_TERMS_HASH_VERSION,
      terms: structuredClone(terms),
      updatedAt: nowIso,
    };

    const versionRecord: PactVersionRecord = {
      pactId: pact.id,
      version: nextVersion,
      terms: structuredClone(terms),
      termsHash,
      termsHashVersion: PACT_TERMS_HASH_VERSION,
      parties: partiesOf(updated),
      createdBy: pact.seller,
      createdAt: nowIso,
      frozen: false,
    };

    this.pacts.set(pact.id, updated);
    this.versions.get(pact.id)!.push(versionRecord);
    return structuredClone(updated);
  }

  async createInvitation(input: {
    pactId: string;
    actorAddresses: readonly string[];
    createdBy: string;
    expiresInSeconds: number;
    intendedBuyer?: string | null;
    nowMs?: number;
  }): Promise<CreateInvitationResult> {
    const pact = this.pacts.get(input.pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');

    if (!hasAnyAddress(pact.seller, input.actorAddresses)) {
      throw new PactForbiddenError('SELLER_ONLY', 'Only the pact seller may create invitations');
    }

    if (pact.status !== 'draft') {
      throw new PactConflictError(
        'PACT_FROZEN',
        'Cannot create invitations for an already accepted or frozen pact',
      );
    }

    const intendedBuyer = input.intendedBuyer ? normalizeStellarAddress(input.intendedBuyer) : null;
    if (intendedBuyer && intendedBuyer === pact.seller) {
      throw new PactValidationError('SELF_INVITE', 'Seller cannot invite themselves as buyer');
    }

    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + input.expiresInSeconds * 1000).toISOString();
    const rawToken = generateInvitationToken();
    const tokenHash = hashInvitationToken(rawToken);

    const invitation: PactInvitationRecord = {
      id: crypto.randomUUID(),
      pactId: pact.id,
      version: pact.currentVersion,
      termsHash: pact.termsHash,
      termsHashVersion: pact.termsHashVersion ?? PACT_TERMS_HASH_VERSION,
      parties: partiesOf(pact),
      tokenHash,
      tokenPrefix: rawToken.slice(0, 8),
      createdBy: normalizeStellarAddress(input.createdBy),
      intendedBuyer,
      expiresAt,
      revokedAt: null,
      acceptedAt: null,
      acceptedBy: null,
      createdAt: nowIso,
    };

    this.invitations.set(invitation.id, invitation);
    this.tokenIndex.set(tokenHash, invitation.id);

    return {
      invitation: toPublicInvitation(invitation),
      token: rawToken,
    };
  }

  async listInvitations(
    pactId: string,
    actorAddresses: readonly string[],
  ): Promise<PublicPactInvitation[]> {
    const pact = this.pacts.get(pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');

    if (!hasAnyAddress(pact.seller, actorAddresses)) {
      throw new PactForbiddenError('SELLER_ONLY', 'Only the pact seller may list invitations');
    }

    const out: PublicPactInvitation[] = [];
    for (const inv of this.invitations.values()) {
      if (inv.pactId === pactId) {
        out.push(toPublicInvitation(inv));
      }
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async revokeInvitation(input: {
    pactId: string;
    invitationId: string;
    actorAddresses: readonly string[];
    nowMs?: number;
  }): Promise<PublicPactInvitation> {
    const pact = this.pacts.get(input.pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');

    if (!hasAnyAddress(pact.seller, input.actorAddresses)) {
      throw new PactForbiddenError('SELLER_ONLY', 'Only the pact seller may revoke invitations');
    }

    const inv = this.invitations.get(input.invitationId);
    if (!inv || inv.pactId !== input.pactId) {
      throw new PactNotFoundError('INVITATION_NOT_FOUND', 'Invitation not found');
    }

    if (inv.acceptedAt) {
      throw new PactConflictError(
        'INVITATION_ALREADY_ACCEPTED',
        'Accepted invitations cannot be revoked',
      );
    }

    if (!inv.revokedAt) {
      inv.revokedAt = new Date(input.nowMs ?? Date.now()).toISOString();
      this.invitations.set(inv.id, inv);
    }
    return toPublicInvitation(inv);
  }

  private resolveValidInvitation(
    rawToken: string,
    actorAddresses: readonly string[],
    nowMs: number,
  ): { invitation: PactInvitationRecord; pact: PactRecord; versionRecord: PactVersionRecord } {
    if (!rawToken || rawToken.length < 16) {
      throw new PactNotFoundError('INVITATION_NOT_FOUND', 'Invitation not found');
    }
    const tokenHash = hashInvitationToken(rawToken);
    const invId = this.tokenIndex.get(tokenHash);
    const inv = invId ? this.invitations.get(invId) : undefined;
    if (!inv) {
      throw new PactNotFoundError('INVITATION_NOT_FOUND', 'Invitation not found');
    }

    if (inv.revokedAt) {
      throw new PactGoneError('INVITATION_REVOKED', 'Invitation has been revoked');
    }

    if (Date.parse(inv.expiresAt) <= nowMs) {
      throw new PactGoneError('INVITATION_EXPIRED', 'Invitation has expired');
    }

    if (inv.intendedBuyer && !hasAnyAddress(inv.intendedBuyer, actorAddresses)) {
      throw new PactForbiddenError(
        'INVITATION_RECIPIENT_MISMATCH',
        'Invitation is restricted to a different buyer address',
      );
    }

    const pact = this.pacts.get(inv.pactId);
    if (!pact) {
      throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    }

    const versionRecord = this.versions.get(pact.id)?.find((v) => v.version === inv.version);
    if (!versionRecord) {
      throw new PactNotFoundError('VERSION_NOT_FOUND', 'Pinned pact version not found');
    }

    assertVersionIntegrity(versionRecord);
    if (inv.termsHash !== versionRecord.termsHash) {
      throw new PactConflictError(
        'TERMS_HASH_MISMATCH',
        'Invitation terms do not match the pinned pact version',
      );
    }

    return { invitation: inv, pact, versionRecord };
  }

  async inspectInvitation(input: {
    rawToken: string;
    actorAddresses: readonly string[];
    nowMs?: number;
  }): Promise<InvitationPreview> {
    const nowMs = input.nowMs ?? Date.now();
    const { invitation, pact, versionRecord } = this.resolveValidInvitation(
      input.rawToken,
      input.actorAddresses,
      nowMs,
    );

    if (invitation.acceptedAt) {
      throw new PactConflictError(
        'INVITATION_ALREADY_ACCEPTED',
        'Invitation has already been accepted',
      );
    }

    const currentParties = partiesOf(pact);
    if (versionRecord.parties && !sameParties(versionRecord.parties, currentParties)) {
      throw new PactConflictError(
        'PARTIES_CHANGED',
        'Pact parties changed after this version was pinned',
      );
    }
    if (invitation.parties && !sameParties(invitation.parties, currentParties)) {
      throw new PactConflictError(
        'PARTIES_CHANGED',
        'Pact parties changed after this invitation was issued',
      );
    }

    return {
      invitationId: invitation.id,
      pactId: pact.id,
      version: versionRecord.version,
      termsHash: versionRecord.termsHash,
      termsHashVersion: versionRecord.termsHashVersion ?? PACT_TERMS_HASH_VERSION,
      seller: pact.seller,
      resolver: pact.resolver,
      parties: versionRecord.parties ?? partiesOf(pact),
      intendedBuyer: invitation.intendedBuyer,
      terms: structuredClone(versionRecord.terms),
      expiresAt: invitation.expiresAt,
      pactStatus: pact.status,
    };
  }

  async acceptInvitation(input: {
    rawToken: string;
    buyerAddress: string;
    actorAddresses: readonly string[];
    expectedVersion?: number;
    nowMs?: number;
  }): Promise<PactRecord> {
    const nowMs = input.nowMs ?? Date.now();
    const buyer = normalizeStellarAddress(input.buyerAddress);
    const { invitation, pact, versionRecord } = this.resolveValidInvitation(
      input.rawToken,
      input.actorAddresses,
      nowMs,
    );

    // Idempotent replay when the same buyer retries accepting the exact same invitation.
    if (invitation.acceptedAt) {
      if (invitation.acceptedBy && hasAnyAddress(invitation.acceptedBy, input.actorAddresses)) {
        return structuredClone(pact);
      }
      throw new PactConflictError(
        'INVITATION_ALREADY_ACCEPTED',
        'Invitation has already been accepted',
      );
    }

    if (hasAnyAddress(pact.seller, input.actorAddresses) || buyer === pact.seller) {
      throw new PactValidationError('SELF_ACCEPTANCE', 'Seller cannot accept their own pact');
    }
    if (pact.resolver && buyer === pact.resolver) {
      throw new PactValidationError(
        'INVALID_RESOLVER',
        'Resolver must be distinct from buyer and seller',
      );
    }

    if (!evaluatePactAction('accept_terms', 'buyer', ruleContext(pact.status)).allowed) {
      throw new PactConflictError('PACT_FROZEN', 'Pact has already been accepted or frozen');
    }

    if (
      invitation.version !== pact.currentVersion ||
      (input.expectedVersion !== undefined && input.expectedVersion !== pact.currentVersion)
    ) {
      throw new PactConflictError(
        'STALE_VERSION',
        'Pact draft was updated after this invitation was issued',
      );
    }

    assertPinnedDocumentIntegrity(pact, versionRecord, invitation);

    const nowIso = new Date(nowMs).toISOString();
    invitation.acceptedAt = nowIso;
    invitation.acceptedBy = buyer;
    this.invitations.set(invitation.id, invitation);

    versionRecord.frozen = true;
    versionRecord.parties = {
      seller: pact.seller,
      buyer,
      resolver: pact.resolver,
    };

    const updatedPact: PactRecord = {
      ...pact,
      buyer,
      status: 'accepted',
      acceptedVersion: versionRecord.version,
      termsHash: versionRecord.termsHash,
      termsHashVersion: versionRecord.termsHashVersion ?? PACT_TERMS_HASH_VERSION,
      terms: structuredClone(versionRecord.terms),
      updatedAt: nowIso,
      acceptedAt: nowIso,
    };
    this.pacts.set(pact.id, updatedPact);
    return structuredClone(updatedPact);
  }

  async updateRole(input: {
    pactId: string;
    targetRole: PactRole;
    newAddress: string;
    actorAddresses: readonly string[];
    nowMs?: number;
  }): Promise<PactRecord> {
    const pact = this.pacts.get(input.pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');

    assertRoleChangeAllowed(pact, input.targetRole, input.actorAddresses);

    const normalized = normalizeStellarAddress(input.newAddress);
    const currentHolder =
      input.targetRole === 'seller' ? pact.seller : input.targetRole === 'buyer' ? pact.buyer : pact.resolver;
    if (currentHolder === normalized) {
      return structuredClone(pact);
    }

    const updated: PactRecord = {
      ...pact,
      seller: input.targetRole === 'seller' ? normalized : pact.seller,
      buyer: input.targetRole === 'buyer' ? normalized : pact.buyer,
      resolver: input.targetRole === 'resolver' ? normalized : pact.resolver,
      updatedAt: new Date(input.nowMs ?? Date.now()).toISOString(),
    };

    if (updated.buyer && updated.seller === updated.buyer) {
      throw new PactValidationError('SELF_DEALING', 'Seller and buyer must be distinct addresses');
    }
    if (
      updated.resolver &&
      (updated.resolver === updated.seller || updated.resolver === updated.buyer)
    ) {
      throw new PactValidationError(
        'INVALID_RESOLVER',
        'Resolver must be distinct from buyer and seller',
      );
    }

    this.pacts.set(pact.id, updated);
    // Keep the current version snapshot aligned so a previously issued
    // invitation can detect that a party changed before acceptance.
    const currentVersion = this.versions
      .get(pact.id)
      ?.find((version) => version.version === pact.currentVersion);
    if (currentVersion) {
      currentVersion.parties = partiesOf(updated);
    }
    return structuredClone(updated);
  }
}

export class PostgresPactStore implements PactStore {
  constructor(private readonly pool: Pool) {}

  private mapPactRow(row: any): PactRecord {
    return {
      id: row.id,
      seller: row.seller,
      buyer: row.buyer,
      resolver: row.resolver,
      status: row.status as PactStatus,
      currentVersion: Number(row.current_version),
      acceptedVersion: row.accepted_version !== null ? Number(row.accepted_version) : null,
      termsHash: row.terms_hash,
      ...(row.terms_hash_version ? { termsHashVersion: row.terms_hash_version } : {}),
      terms: typeof row.terms === 'string' ? JSON.parse(row.terms) : row.terms,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      acceptedAt: row.accepted_at ? new Date(row.accepted_at).toISOString() : null,
    };
  }

  private mapVersionRow(row: any): PactVersionRecord {
    const parties = row.seller
      ? {
          seller: row.seller,
          buyer: row.buyer ?? null,
          resolver: row.resolver ?? null,
        }
      : undefined;
    return {
      pactId: row.pact_id,
      version: Number(row.version),
      terms: typeof row.terms === 'string' ? JSON.parse(row.terms) : row.terms,
      termsHash: row.terms_hash,
      ...(row.terms_hash_version ? { termsHashVersion: row.terms_hash_version } : {}),
      ...(parties ? { parties } : {}),
      createdBy: row.created_by,
      createdAt: new Date(row.created_at).toISOString(),
      frozen: Boolean(row.frozen),
    };
  }

  private mapInvitationRow(row: any): PactInvitationRecord {
    const parties = row.seller
      ? {
          seller: row.seller,
          buyer: row.buyer ?? null,
          resolver: row.resolver ?? null,
        }
      : undefined;
    return {
      id: row.id,
      pactId: row.pact_id,
      version: Number(row.version),
      termsHash: row.terms_hash,
      ...(row.terms_hash_version ? { termsHashVersion: row.terms_hash_version } : {}),
      ...(parties ? { parties } : {}),
      tokenHash: row.token_hash,
      tokenPrefix: row.token_prefix,
      createdBy: row.created_by,
      intendedBuyer: row.intended_buyer,
      expiresAt: new Date(row.expires_at).toISOString(),
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
      acceptedAt: row.accepted_at ? new Date(row.accepted_at).toISOString() : null,
      acceptedBy: row.accepted_by,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async createDraft(input: {
    seller: string;
    terms: PactTerms;
    resolver?: string | null;
    nowMs?: number;
  }): Promise<PactRecord> {
    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    const seller = normalizeStellarAddress(input.seller);
    const resolver = input.resolver ? normalizeStellarAddress(input.resolver) : null;
    if (resolver && resolver === seller) {
      throw new PactValidationError('SELF_RESOLVER', 'Seller cannot be the resolver');
    }

    const id = crypto.randomUUID();
    const terms = canonicalizePactTerms(input.terms);
    const termsHash = computeTermsHash(terms);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `INSERT INTO pacts
           (id, seller, buyer, resolver, status, current_version, accepted_version, terms_hash, terms_hash_version, terms, created_at, updated_at)
         VALUES ($1, $2, NULL, $3, 'draft', 1, NULL, $4, $5, $6::jsonb, $7, $7)
         RETURNING *`,
        [id, seller, resolver, termsHash, PACT_TERMS_HASH_VERSION, JSON.stringify(terms), nowIso],
      );
      await client.query(
        `INSERT INTO pact_versions
           (pact_id, version, terms, terms_hash, terms_hash_version, created_by, created_at, frozen, seller, buyer, resolver)
         VALUES ($1, 1, $2::jsonb, $3, $4, $5, $6, FALSE, $5, NULL, $7)`,
        [id, JSON.stringify(terms), termsHash, PACT_TERMS_HASH_VERSION, seller, nowIso, resolver],
      );
      await client.query('COMMIT');
      return this.mapPactRow(res.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getPact(pactId: string): Promise<PactRecord | null> {
    const res = await this.pool.query(`SELECT * FROM pacts WHERE id = $1 LIMIT 1`, [pactId]);
    return res.rows[0] ? this.mapPactRow(res.rows[0]) : null;
  }

  async listPactsForAddresses(
    addresses: readonly string[],
    query: PactInboxStoreQuery = {},
  ): Promise<PactRecord[]> {
    const normalized = addresses.map(normalizeStellarAddress);
    const params: unknown[] = [];
    const conditions: string[] = [];

    if (query.role) {
      params.push(normalized);
      const addressParam = `$${params.length}`;
      if (query.role === 'seller') {
        conditions.push(`seller = ANY(${addressParam})`);
      } else if (query.role === 'buyer') {
        conditions.push(`buyer = ANY(${addressParam}) AND NOT (seller = ANY(${addressParam}))`);
      } else {
        conditions.push(
          `resolver = ANY(${addressParam}) AND NOT (seller = ANY(${addressParam})) AND NOT (COALESCE(buyer, '') = ANY(${addressParam}))`,
        );
      }
    } else {
      params.push(normalized);
      const addressParam = `$${params.length}`;
      conditions.push(
        `(seller = ANY(${addressParam}) OR buyer = ANY(${addressParam}) OR resolver = ANY(${addressParam}))`,
      );
    }

    if (query.after) {
      params.push(query.after.time);
      const timeParam = `$${params.length}`;
      params.push(query.after.id);
      const idParam = `$${params.length}`;
      conditions.push(
        `(updated_at, id COLLATE "C") < (${timeParam}::timestamptz, ${idParam}::text COLLATE "C")`,
      );
    }

    let limitClause = '';
    if (query.limit !== undefined) {
      params.push(query.limit);
      limitClause = ` LIMIT $${params.length}`;
    }

    const res = await this.pool.query(
      `SELECT * FROM pacts
       WHERE ${conditions.join(' AND ')}
       ORDER BY updated_at DESC, id COLLATE "C" DESC${limitClause}`,
      params,
    );
    return res.rows.map((r) => this.mapPactRow(r));
  }

  async listVersions(pactId: string): Promise<PactVersionRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM pact_versions WHERE pact_id = $1 ORDER BY version ASC`,
      [pactId],
    );
    if (res.rows.length === 0) {
      throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    }
    return res.rows.map((row) => this.mapVersionRow(row));
  }

  async compareVersions(input: {
    pactId: string;
    fromVersion: number;
    toVersion: number;
    actorAddresses?: readonly string[];
  }): Promise<PactVersionComparison> {
    if (!Number.isInteger(input.fromVersion) || input.fromVersion < 1) {
      throw new PactValidationError('INVALID_VERSION', 'fromVersion must be a positive integer');
    }
    if (!Number.isInteger(input.toVersion) || input.toVersion < 1) {
      throw new PactValidationError('INVALID_VERSION', 'toVersion must be a positive integer');
    }

    const pact = await this.getPact(input.pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    if (
      input.actorAddresses &&
      !hasAnyAddress(pact.seller, input.actorAddresses) &&
      !hasAnyAddress(pact.buyer, input.actorAddresses) &&
      !hasAnyAddress(pact.resolver, input.actorAddresses)
    ) {
      throw new PactForbiddenError(
        'PACT_ACCESS_DENIED',
        'Authenticated wallet is not authorized to compare this pact',
      );
    }

    const res = await this.pool.query(
      `SELECT * FROM pact_versions
       WHERE pact_id = $1 AND version = ANY($2::int[])
       ORDER BY version ASC`,
      [pact.id, [input.fromVersion, input.toVersion]],
    );
    const versions = res.rows.map((row) => this.mapVersionRow(row));
    const from = versions.find((version) => version.version === input.fromVersion);
    const to = versions.find((version) => version.version === input.toVersion);
    if (!from || !to) {
      throw new PactNotFoundError('VERSION_NOT_FOUND', 'Pact version not found');
    }
    return comparePactVersions(from, to);
  }

  async updateDraft(input: {
    pactId: string;
    actorAddresses: readonly string[];
    expectedVersion: number;
    terms: PactTerms;
    nowMs?: number;
  }): Promise<PactRecord> {
    const existing = await this.getPact(input.pactId);
    if (!existing) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    if (!hasAnyAddress(existing.seller, input.actorAddresses)) {
      throw new PactForbiddenError('SELLER_ONLY', 'Only the pact seller may edit draft terms');
    }
    if (existing.status !== 'draft') {
      throw new PactConflictError('PACT_FROZEN', 'Accepted or frozen pacts cannot be edited');
    }

    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    const nextVersion = input.expectedVersion + 1;
    const terms = canonicalizePactTerms(input.terms);
    const termsHash = computeTermsHash(terms);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `UPDATE pacts
         SET current_version = $3,
             terms_hash = $4,
             terms_hash_version = $5,
             terms = $6::jsonb,
             updated_at = $7
         WHERE id = $1
           AND current_version = $2
           AND status = 'draft'
         RETURNING *`,
        [
          input.pactId,
          input.expectedVersion,
          nextVersion,
          termsHash,
          JSON.stringify(input.terms),
          PACT_TERMS_HASH_VERSION,
          JSON.stringify(terms),
          nowIso,
        ],
      );
      if (res.rows.length === 0) {
        throw new PactConflictError(
          'STALE_VERSION',
          'Concurrent update detected or pact is no longer in draft state',
        );
      }
      await client.query(
        `INSERT INTO pact_versions
           (pact_id, version, terms, terms_hash, created_by, created_at, frozen)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6, FALSE)`,
        [
          input.pactId,
          nextVersion,
          JSON.stringify(input.terms),
          termsHash,
          existing.seller,
          nowIso,
           (pact_id, version, terms, terms_hash, terms_hash_version, created_by, created_at, frozen, seller, buyer, resolver)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, FALSE, $8, $9, $10)`,
        [
          input.pactId,
          nextVersion,
          JSON.stringify(terms),
          termsHash,
          PACT_TERMS_HASH_VERSION,
          existing.seller,
          nowIso,
          existing.seller,
          existing.buyer,
          existing.resolver,
        ],
      );
      await client.query('COMMIT');
      return this.mapPactRow(res.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async createInvitation(input: {
    pactId: string;
    actorAddresses: readonly string[];
    createdBy: string;
    expiresInSeconds: number;
    intendedBuyer?: string | null;
    nowMs?: number;
  }): Promise<CreateInvitationResult> {
    const pact = await this.getPact(input.pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    if (!hasAnyAddress(pact.seller, input.actorAddresses)) {
      throw new PactForbiddenError('SELLER_ONLY', 'Only the pact seller may create invitations');
    }
    if (pact.status !== 'draft') {
      throw new PactConflictError(
        'PACT_FROZEN',
        'Cannot create invitations for an accepted or frozen pact',
      );
    }

    const intendedBuyer = input.intendedBuyer ? normalizeStellarAddress(input.intendedBuyer) : null;
    if (intendedBuyer && intendedBuyer === pact.seller) {
      throw new PactValidationError('SELF_INVITE', 'Seller cannot invite themselves as buyer');
    }

    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + input.expiresInSeconds * 1000).toISOString();
    const rawToken = generateInvitationToken();
    const tokenHash = hashInvitationToken(rawToken);
    const id = crypto.randomUUID();

    const res = await this.pool.query(
      `INSERT INTO pact_invitations
         (id, pact_id, version, terms_hash, terms_hash_version, token_hash, token_prefix, created_by, intended_buyer, expires_at, created_at, seller, buyer, resolver)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        id,
        pact.id,
        pact.currentVersion,
        pact.termsHash,
        pact.termsHashVersion ?? PACT_TERMS_HASH_VERSION,
        tokenHash,
        rawToken.slice(0, 8),
        normalizeStellarAddress(input.createdBy),
        intendedBuyer,
        expiresAt,
        nowIso,
        pact.seller,
        pact.buyer,
        pact.resolver,
      ],
    );

    return {
      invitation: toPublicInvitation(this.mapInvitationRow(res.rows[0])),
      token: rawToken,
    };
  }

  async listInvitations(
    pactId: string,
    actorAddresses: readonly string[],
  ): Promise<PublicPactInvitation[]> {
    const pact = await this.getPact(pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    if (!hasAnyAddress(pact.seller, actorAddresses)) {
      throw new PactForbiddenError('SELLER_ONLY', 'Only the pact seller may list invitations');
    }

    const res = await this.pool.query(
      `SELECT * FROM pact_invitations WHERE pact_id = $1 ORDER BY created_at DESC`,
      [pactId],
    );
    return res.rows.map((r) => toPublicInvitation(this.mapInvitationRow(r)));
  }

  async revokeInvitation(input: {
    pactId: string;
    invitationId: string;
    actorAddresses: readonly string[];
    nowMs?: number;
  }): Promise<PublicPactInvitation> {
    const pact = await this.getPact(input.pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    if (!hasAnyAddress(pact.seller, input.actorAddresses)) {
      throw new PactForbiddenError('SELLER_ONLY', 'Only the pact seller may revoke invitations');
    }

    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    const res = await this.pool.query(
      `UPDATE pact_invitations
       SET revoked_at = COALESCE(revoked_at, $3)
       WHERE id = $1 AND pact_id = $2 AND accepted_at IS NULL
       RETURNING *`,
      [input.invitationId, input.pactId, nowIso],
    );

    if (res.rows.length === 0) {
      const check = await this.pool.query(
        `SELECT accepted_at FROM pact_invitations WHERE id = $1 AND pact_id = $2 LIMIT 1`,
        [input.invitationId, input.pactId],
      );
      if (check.rows[0]?.accepted_at) {
        throw new PactConflictError(
          'INVITATION_ALREADY_ACCEPTED',
          'Accepted invitations cannot be revoked',
        );
      }
      throw new PactNotFoundError('INVITATION_NOT_FOUND', 'Invitation not found');
    }

    return toPublicInvitation(this.mapInvitationRow(res.rows[0]));
  }

  async inspectInvitation(input: {
    rawToken: string;
    actorAddresses: readonly string[];
    nowMs?: number;
  }): Promise<InvitationPreview> {
    const nowMs = input.nowMs ?? Date.now();
    const tokenHash = hashInvitationToken(input.rawToken);
    const res = await this.pool.query(
      `SELECT i.*,
              p.seller AS pact_seller,
              p.buyer AS pact_buyer,
              p.resolver AS pact_resolver,
              p.status AS pact_status,
              v.terms,
              v.terms_hash AS version_terms_hash,
              v.terms_hash_version AS version_terms_hash_version,
              v.seller AS version_seller,
              v.buyer AS version_buyer,
              v.resolver AS version_resolver
       FROM pact_invitations i
       JOIN pacts p ON p.id = i.pact_id
       JOIN pact_versions v ON v.pact_id = i.pact_id AND v.version = i.version
       WHERE i.token_hash = $1
       LIMIT 1`,
      [tokenHash],
    );
    const row = res.rows[0];
    if (!row) throw new PactNotFoundError('INVITATION_NOT_FOUND', 'Invitation not found');
    if (row.revoked_at)
      throw new PactGoneError('INVITATION_REVOKED', 'Invitation has been revoked');
    if (new Date(row.expires_at).getTime() <= nowMs) {
      throw new PactGoneError('INVITATION_EXPIRED', 'Invitation has expired');
    }
    if (row.intended_buyer && !hasAnyAddress(row.intended_buyer, input.actorAddresses)) {
      throw new PactForbiddenError(
        'INVITATION_RECIPIENT_MISMATCH',
        'Invitation is restricted to a different buyer address',
      );
    }
    if (row.accepted_at) {
      throw new PactConflictError(
        'INVITATION_ALREADY_ACCEPTED',
        'Invitation has already been accepted',
      );
    }

    const terms = typeof row.terms === 'string' ? JSON.parse(row.terms) : row.terms;
    assertTermsHash(terms, row.version_terms_hash, {
      version: row.version_terms_hash_version ?? null,
    });
    if (row.terms_hash !== row.version_terms_hash) {
      throw new PactConflictError(
        'TERMS_HASH_MISMATCH',
        'Invitation terms do not match the pinned pact version',
      );
    }
    const versionParties = row.version_seller
      ? {
          seller: row.version_seller,
          buyer: row.version_buyer ?? null,
          resolver: row.version_resolver ?? null,
        }
      : undefined;
    const invitationParties = row.seller
      ? {
          seller: row.seller,
          buyer: row.buyer ?? null,
          resolver: row.resolver ?? null,
        }
      : undefined;
    const currentParties = {
      seller: row.pact_seller,
      buyer: row.pact_buyer ?? null,
      resolver: row.pact_resolver ?? null,
    };
    if (versionParties && !sameParties(versionParties, currentParties)) {
      throw new PactConflictError(
        'PARTIES_CHANGED',
        'Pact parties changed after this version was pinned',
      );
    }
    if (invitationParties && !sameParties(invitationParties, currentParties)) {
      throw new PactConflictError(
        'PARTIES_CHANGED',
        'Pact parties changed after this invitation was issued',
      );
    }

    return {
      invitationId: row.id,
      pactId: row.pact_id,
      version: Number(row.version),
      termsHash: row.version_terms_hash,
      termsHashVersion: row.version_terms_hash_version ?? undefined,
      seller: row.pact_seller,
      resolver: row.pact_resolver,
      ...(versionParties ? { parties: versionParties } : {}),
      intendedBuyer: row.intended_buyer,
      terms,
      expiresAt: new Date(row.expires_at).toISOString(),
      pactStatus: row.pact_status as PactStatus,
    };
  }

  async acceptInvitation(input: {
    rawToken: string;
    buyerAddress: string;
    actorAddresses: readonly string[];
    expectedVersion?: number;
    nowMs?: number;
  }): Promise<PactRecord> {
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const buyer = normalizeStellarAddress(input.buyerAddress);
    const tokenHash = hashInvitationToken(input.rawToken);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const invRes = await client.query(
        `SELECT * FROM pact_invitations WHERE token_hash = $1 FOR UPDATE`,
        [tokenHash],
      );
      const inv = invRes.rows[0];
      if (!inv) throw new PactNotFoundError('INVITATION_NOT_FOUND', 'Invitation not found');
      if (inv.revoked_at)
        throw new PactGoneError('INVITATION_REVOKED', 'Invitation has been revoked');
      if (new Date(inv.expires_at).getTime() <= nowMs) {
        throw new PactGoneError('INVITATION_EXPIRED', 'Invitation has expired');
      }
      if (inv.intended_buyer && !hasAnyAddress(inv.intended_buyer, input.actorAddresses)) {
        throw new PactForbiddenError(
          'INVITATION_RECIPIENT_MISMATCH',
          'Invitation is restricted to a different buyer address',
        );
      }

      const pactRes = await client.query(`SELECT * FROM pacts WHERE id = $1 FOR UPDATE`, [
        inv.pact_id,
      ]);
      const pact = pactRes.rows[0];
      if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');

      if (inv.accepted_at) {
        if (inv.accepted_by && hasAnyAddress(inv.accepted_by, input.actorAddresses)) {
          await client.query('COMMIT');
          return this.mapPactRow(pact);
        }
        throw new PactConflictError(
          'INVITATION_ALREADY_ACCEPTED',
          'Invitation has already been accepted',
        );
      }

      if (hasAnyAddress(pact.seller, input.actorAddresses) || buyer === pact.seller) {
        throw new PactValidationError('SELF_ACCEPTANCE', 'Seller cannot accept their own pact');
      }
      if (!evaluatePactAction('accept_terms', 'buyer', ruleContext(pact.status)).allowed) {
        throw new PactConflictError('PACT_FROZEN', 'Pact has already been accepted or frozen');
      }
      if (pact.resolver && buyer === pact.resolver) {
        throw new PactValidationError(
          'INVALID_RESOLVER',
          'Resolver must be distinct from buyer and seller',
        );
      }
      if (
        Number(inv.version) !== Number(pact.current_version) ||
        (input.expectedVersion !== undefined &&
          input.expectedVersion !== Number(pact.current_version))
      ) {
        throw new PactConflictError(
          'STALE_VERSION',
          'Pact draft was updated after this invitation was issued',
        );
      }

      const versionSelectRes = await client.query(
        `SELECT * FROM pact_versions WHERE pact_id = $1 AND version = $2 FOR UPDATE`,
        [pact.id, inv.version],
      );
      const existingVersionRow = versionSelectRes.rows[0];
      if (!existingVersionRow) {
        throw new PactNotFoundError('VERSION_NOT_FOUND', 'Pinned pact version not found');
      }

      const versionRecord = this.mapVersionRow(existingVersionRow);
      const pactRecord = this.mapPactRow(pact);
      const invitationRecord: Pick<PactInvitationRecord, 'termsHash' | 'parties'> = {
        termsHash: inv.terms_hash,
        ...(inv.seller
          ? {
              parties: {
                seller: inv.seller,
                buyer: inv.buyer ?? null,
                resolver: inv.resolver ?? null,
              },
            }
          : {}),
      };
      assertPinnedDocumentIntegrity(pactRecord, versionRecord, invitationRecord);

      const versionRes = await client.query(
        `UPDATE pact_versions
         SET frozen = TRUE,
             seller = $3,
             buyer = $4,
             resolver = $5
         WHERE pact_id = $1 AND version = $2
         RETURNING *`,
        [pact.id, inv.version, pact.seller, buyer, pact.resolver],
      );
      const versionRow = versionRes.rows[0];

      await client.query(
        `UPDATE pact_invitations SET accepted_at = $2, accepted_by = $3 WHERE id = $1`,
        [inv.id, nowIso, buyer],
      );

      const updatedPactRes = await client.query(
        `UPDATE pacts
         SET buyer = $2,
             status = 'accepted',
             accepted_version = $3,
             terms_hash = $4,
             terms_hash_version = $5,
             terms = $6::jsonb,
             updated_at = $7,
             accepted_at = $7
         WHERE id = $1
         RETURNING *`,
        [
          pact.id,
          buyer,
          inv.version,
          versionRow.terms_hash,
          typeof versionRow.terms === 'string'
            ? versionRow.terms
            : JSON.stringify(versionRow.terms),
          versionRow.terms_hash_version ?? PACT_TERMS_HASH_VERSION,
          typeof versionRow.terms === 'string' ? versionRow.terms : JSON.stringify(versionRow.terms),
          nowIso,
        ],
      );

      await client.query('COMMIT');
      return this.mapPactRow(updatedPactRes.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async updateRole(input: {
    pactId: string;
    targetRole: PactRole;
    newAddress: string;
    actorAddresses: readonly string[];
    nowMs?: number;
  }): Promise<PactRecord> {
    const pact = await this.getPact(input.pactId);
    if (!pact) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');

    assertRoleChangeAllowed(pact, input.targetRole, input.actorAddresses);

    const normalized = normalizeStellarAddress(input.newAddress);
    const nextSeller = input.targetRole === 'seller' ? normalized : pact.seller;
    const nextBuyer = input.targetRole === 'buyer' ? normalized : pact.buyer;
    const nextResolver = input.targetRole === 'resolver' ? normalized : pact.resolver;
    const currentHolder =
      input.targetRole === 'seller' ? pact.seller : input.targetRole === 'buyer' ? pact.buyer : pact.resolver;
    if (currentHolder === normalized) {
      return structuredClone(pact);
    }

    if (nextBuyer && nextSeller === nextBuyer) {
      throw new PactValidationError('SELF_DEALING', 'Seller and buyer must be distinct addresses');
    }
    if (nextResolver && (nextResolver === nextSeller || nextResolver === nextBuyer)) {
      throw new PactValidationError(
        'INVALID_RESOLVER',
        'Resolver must be distinct from buyer and seller',
      );
    }

    const res = await this.pool.query(
      `UPDATE pacts
       SET seller = $2, buyer = $3, resolver = $4, updated_at = $5
       WHERE id = $1 AND status = 'draft'
       RETURNING *`,
      [
        input.pactId,
        nextSeller,
        nextBuyer,
        nextResolver,
        new Date(input.nowMs ?? Date.now()).toISOString(),
      ],
    );
    if (res.rows[0]) {
      const updated = this.mapPactRow(res.rows[0]);
      await this.pool.query(
        `UPDATE pact_versions
         SET seller = $2, buyer = $3, resolver = $4
         WHERE pact_id = $1 AND version = $5`,
        [input.pactId, nextSeller, nextBuyer, nextResolver, updated.currentVersion],
      );
      return updated;
    }

    const latest = await this.getPact(input.pactId);
    if (!latest) throw new PactNotFoundError('PACT_NOT_FOUND', 'Pact not found');
    throw new PactConflictError(
      'PACT_FROZEN',
      'Accepted pact parties and resolver cannot be changed',
    );
  }
}
