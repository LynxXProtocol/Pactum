import type { PactFundingState, PactRuleWorkState } from '@pactum/domain';
import type { PactRole } from '../../auth/types';

export type PactStatus = 'draft' | 'accepted' | 'frozen' | 'cancelled';

export interface PactTerms {
  title: string;
  description: string;
  amountMinor: number;
  currency: string;
  dueAt: string;
  metadata?: Record<string, string | number | boolean>;
}

/** Parties whose identity is part of the agreed document. */
export interface PactPartySnapshot {
  seller: string;
  buyer: string | null;
  resolver: string | null;
}

export interface PactVersionRecord {
  pactId: string;
  version: number;
  terms: PactTerms;
  termsHash: string;
  /** Hash encoding that produced `termsHash`; absent on pre-PACT-078 rows. */
  termsHashVersion?: string;
  /** Party snapshot captured with this version (optional for legacy rows). */
  parties?: PactPartySnapshot;
  createdBy: string;
  createdAt: string;
  frozen: boolean;
}

export interface PactRecord {
  id: string;
  seller: string;
  buyer: string | null;
  resolver: string | null;
  status: PactStatus;
  currentVersion: number;
  acceptedVersion: number | null;
  termsHash: string;
  termsHashVersion?: string;
  terms: PactTerms;
  createdAt: string;
  updatedAt: string;
  acceptedAt: string | null;
}

export interface PactInvitationRecord {
  id: string;
  pactId: string;
  version: number;
  termsHash: string;
  termsHashVersion?: string;
  /** Parties as they existed when the invitation was issued. */
  parties?: PactPartySnapshot;
  tokenHash: string;
  tokenPrefix: string;
  createdBy: string;
  intendedBuyer: string | null;
  expiresAt: string;
  revokedAt: string | null;
  acceptedAt: string | null;
  acceptedBy: string | null;
  createdAt: string;
}

export type PublicPactInvitation = Omit<PactInvitationRecord, 'tokenHash'>;

export interface CreateInvitationResult {
  invitation: PublicPactInvitation;
  /** High-entropy secret token returned only once at creation time. */
  token: string;
}

export interface InvitationPreview {
  invitationId: string;
  pactId: string;
  version: number;
  termsHash: string;
  termsHashVersion?: string;
  seller: string;
  resolver: string | null;
  parties?: PactPartySnapshot;
  intendedBuyer: string | null;
  terms: PactTerms;
  expiresAt: string;
  pactStatus: PactStatus;
}

export class PactError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PactError';
  }
}

export class PactValidationError extends PactError {
  constructor(
    code = 'BAD_REQUEST',
    message = 'Invalid pact request',
    public readonly details?: unknown,
  ) {
    super(400, code, message);
    this.name = 'PactValidationError';
  }
}

export class PactInboxUnavailableError extends PactError {
  constructor(code = 'INBOX_UNAVAILABLE', message = 'Pact inbox metadata is unavailable') {
    super(503, code, message);
    this.name = 'PactInboxUnavailableError';
  }
}

export class PactForbiddenError extends PactError {
  constructor(code = 'FORBIDDEN', message = 'Access denied') {
    super(403, code, message);
    this.name = 'PactForbiddenError';
  }
}

export class PactNotFoundError extends PactError {
  constructor(code = 'NOT_FOUND', message = 'Pact or invitation not found') {
    super(404, code, message);
    this.name = 'PactNotFoundError';
  }
}

export class PactConflictError extends PactError {
  constructor(code = 'CONFLICT', message = 'Pact version or state conflict') {
    super(409, code, message);
    this.name = 'PactConflictError';
  }
}

export class PactGoneError extends PactError {
  constructor(code = 'INVITATION_GONE', message = 'Invitation is expired or revoked') {
    super(410, code, message);
    this.name = 'PactGoneError';
  }
}

export type PactInboxWorkStatus = PactRuleWorkState;

export interface PactInboxItem extends PactRecord {
  role: PactRole;
  paymentStatus: PactFundingState;
  workStatus: PactInboxWorkStatus;
}

export interface PactInboxFilter {
  role?: PactRole;
  payment_status?: PactFundingState;
  work_status?: PactInboxWorkStatus;
}

export interface PactInboxAsOf {
  ledger_sequence: number | null;
  ledger_hash: string | null;
  ledger_closed_at: string | null;
  observed_at: string;
}

export type PactInboxFreshnessStatus = 'fresh' | 'stale' | 'unknown';

export interface PactInboxFreshness {
  status: PactInboxFreshnessStatus;
  age_seconds: number | null;
  max_age_seconds: number;
}

export interface PactInboxResponse {
  items: PactInboxItem[];
  next_cursor: string | null;
  limit: number;
  has_more: boolean;
  filter: PactInboxFilter;
  as_of: PactInboxAsOf;
  freshness: PactInboxFreshness;
}

export interface PactInboxStoreQuery {
  role?: PactRole;
  after?: { time: string; id: string };
  limit?: number;
}

export type PactCommandAction = 'consent_cancel' | 'execute_cancel' | 'approve_release';
export type PactCommandStatus = 'ready_for_signature' | 'already_consented';

export interface PactCancelConsentRecord {
  pactId: string;
  actorAddress: string;
  role: 'buyer' | 'seller';
  acceptedVersion: number;
  termsHash: string;
  stateDigest: string;
  reasonDigest: string;
  consentedAt: string;
  idempotencyKey: string;
}

export interface PactCancelCommandIntent {
  pactId: string;
  action: PactCommandAction;
  status: PactCommandStatus;
  actor: string;
  role: 'buyer' | 'seller';
  acceptedVersion: number;
  termsHash: string;
  stateDigest: string;
  reasonDigest: string;
  refundDestination: string;
  amountMinor: number;
  assetCode: string;
  escrowAddressHint: string | null;
  requiresSignaturesFrom: Array<'buyer' | 'seller'>;
  idempotencyKey: string;
  payload: {
    domain: 'pactum.pact.command.v1';
    pactId: string;
    action: PactCommandAction;
    acceptedVersion: number;
    termsHash: string;
    stateDigest: string;
    reasonDigest: string;
    actor: string;
  };
}

export interface PactCancelCommandResult {
  intent: PactCancelCommandIntent;
  duplicate: boolean;
  mutualReady: boolean;
}

export interface PactApproveReleaseIntent {
  pactId: string;
  action: 'approve_release';
  status: 'ready_for_signature';
  actor: string;
  role: 'buyer';
  acceptedVersion: number;
  termsHash: string;
  stateDigest: string;
  revision: number;
  contentDigest: string;
  evidenceDigest: string | null;
  sellerRecipient: string;
  amountMinor: number;
  assetCode: string;
  escrowAddressHint: string | null;
  requiresSignaturesFrom: ['buyer'];
  idempotencyKey: string;
  payload: {
    domain: 'pactum.pact.command.v1';
    pactId: string;
    action: 'approve_release';
    acceptedVersion: number;
    termsHash: string;
    stateDigest: string;
    revision: number;
    contentDigest: string;
    evidenceDigest: string | null;
    actor: string;
  };
}

export interface PactApproveReleaseCommandResult {
  intent: PactApproveReleaseIntent;
  duplicate: boolean;
}
