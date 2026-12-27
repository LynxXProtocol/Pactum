/**
 * Types & transport contract for the Seller Agreement Creation & Sharing Journey (PACT-094 / #502).
 *
 * Aligns directly with backend routes (`PACT-071` / `PACT-078`) under `/api/pacts`:
 * - POST   /api/pacts
 * - GET    /api/pacts/:id
 * - PATCH  /api/pacts/:id
 * - GET    /api/pacts/:id/versions
 * - GET    /api/pacts/:id/versions/compare
 * - POST   /api/pacts/:id/invitations
 * - GET    /api/pacts/:id/invitations
 * - DELETE /api/pacts/:id/invitations/:invitationId
 * - POST   /api/pacts/:id/roles
 */

export type SellerPactStatus = 'draft' | 'accepted' | 'frozen' | 'cancelled';

export type SupportedCurrency = 'XLM' | 'USDC' | 'EURC';

export interface CurrencyConfig {
  readonly code: SupportedCurrency;
  readonly label: string;
  readonly decimals: number;
}

export interface PactTermsDto {
  readonly title: string;
  readonly description: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly dueAt: string;
  readonly metadata?: Record<string, string | number | boolean>;
}

export interface PactPartySnapshotDto {
  readonly seller: string;
  readonly buyer: string | null;
  readonly resolver: string | null;
}

export interface SellerPactRecord {
  readonly id: string;
  readonly seller: string;
  readonly buyer: string | null;
  readonly resolver: string | null;
  readonly status: SellerPactStatus;
  readonly currentVersion: number;
  readonly acceptedVersion: number | null;
  readonly termsHash: string;
  readonly termsHashVersion?: string;
  readonly terms: PactTermsDto;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly acceptedAt: string | null;
}

export interface SellerPactVersionRecord {
  readonly pactId: string;
  readonly version: number;
  readonly terms: PactTermsDto;
  readonly termsHash: string;
  readonly termsHashVersion?: string;
  readonly parties?: PactPartySnapshotDto;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly frozen: boolean;
}

export interface SellerVersionChange {
  readonly field: 'title' | 'description' | 'amountMinor' | 'currency' | 'dueAt' | 'metadata';
  readonly kind: 'amount' | 'asset' | 'deadline' | 'content' | 'metadata';
  readonly material: boolean;
  readonly before: unknown;
  readonly after: unknown;
}

export interface SellerVersionComparison {
  readonly pactId: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly identical: boolean;
  readonly termsHashEqual: boolean;
  readonly storedTermsHashEqual: boolean;
  readonly materialChange: boolean;
  readonly changes: readonly SellerVersionChange[];
}

export interface SellerInvitationSummary {
  readonly id: string;
  readonly pactId: string;
  readonly version: number;
  readonly termsHash: string;
  readonly termsHashVersion?: string;
  readonly parties?: PactPartySnapshotDto;
  readonly tokenPrefix: string;
  readonly createdBy: string;
  readonly intendedBuyer: string | null;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly acceptedAt: string | null;
  readonly acceptedBy: string | null;
  readonly createdAt: string;
}

export interface IssuedShareInvitation {
  readonly invitation: SellerInvitationSummary;
  /** High-entropy token returned once by backend creation endpoint; stored in URL fragment only. */
  readonly token: string;
}

export interface SellerAgreementFormValues {
  readonly title: string;
  readonly description: string;
  readonly amount: string;
  readonly currency: SupportedCurrency;
  /** Local HTML datetime value (`YYYY-MM-DDTHH:mm`) or ISO-8601 instant. */
  readonly dueAtInput: string;
  /** Local HTML datetime value (`YYYY-MM-DDTHH:mm`) or ISO-8601 instant for review deadline. */
  readonly reviewAtInput: string;
  /** Optional buyer Stellar public address (`G...`) to restrict the share invitation. */
  readonly intendedBuyer: string;
  /** Optional independent resolver Stellar public address (`G...`). */
  readonly resolver: string;
  /** Expiry duration for issued share links in seconds. */
  readonly invitationExpirySeconds: number;
}

export type SellerFieldKey =
  | 'title'
  | 'description'
  | 'amount'
  | 'currency'
  | 'dueAtInput'
  | 'reviewAtInput'
  | 'intendedBuyer'
  | 'resolver'
  | 'invitationExpirySeconds'
  | 'form';

export type SellerFieldErrors = Partial<Record<SellerFieldKey, string>>;

export interface ValidatedSellerTerms {
  readonly terms: PactTermsDto;
  readonly amountMinorBigInt: bigint;
  readonly formattedAmount: string;
  readonly dueAtIso: string;
  readonly reviewAtIso: string;
  readonly resolver: string | null;
  readonly intendedBuyer: string | null;
  readonly invitationExpirySeconds: number;
}

export type SellerIntentAction =
  | 'CREATE_DRAFT'
  | 'UPDATE_DRAFT'
  | 'ISSUE_SHARE_LINK'
  | 'REVOKE_SHARE_LINK'
  | 'UPDATE_RESOLVER';

export interface SellerCanonicalIntent {
  readonly version: 'pact-094.intent.v1';
  readonly action: SellerIntentAction;
  readonly actionLabel: string;
  readonly signerAddress: string;
  readonly networkLabel: string;
  readonly pactId: string | null;
  readonly pactVersion: number | null;
  readonly title: string;
  readonly amountFormatted: string;
  readonly currency: string;
  readonly amountMinor: string;
  readonly dueAtIso: string;
  readonly reviewAtIso: string;
  readonly intendedBuyer: string | null;
  readonly resolver: string | null;
  readonly termsHash: string;
  readonly invitationId: string | null;
  readonly expiresInSeconds: number | null;
  readonly warnings: readonly string[];
  readonly intentDigest: string;
}

export type SellerApiErrorCode =
  | 'WALLET_REQUIRED'
  | 'WRONG_NETWORK'
  | 'AUTH_REQUIRED'
  | 'ACCOUNT_CHANGED'
  | 'VALIDATION'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'STALE_VERSION'
  | 'PACT_FROZEN'
  | 'INVITATION_ALREADY_ACCEPTED'
  | 'PARTIES_CHANGED'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'REQUEST_REJECTED';

export class SellerAgreementApiError extends Error {
  readonly code: SellerApiErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: SellerApiErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'SellerAgreementApiError';
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

export interface SellerAuthContext {
  readonly address: string;
  readonly authToken: string | null;
  readonly networkPassphrase: string;
  readonly sessionEpoch?: number;
}

export interface SellerAgreementTransport {
  createDraft(
    input: { terms: PactTermsDto; resolver: string | null },
    auth: SellerAuthContext,
    signal?: AbortSignal,
  ): Promise<SellerPactRecord>;
  getPact(
    pactId: string,
    auth: SellerAuthContext,
    signal?: AbortSignal,
  ): Promise<SellerPactRecord>;
  updateDraft(
    input: { pactId: string; expectedVersion: number; terms: PactTermsDto },
    auth: SellerAuthContext,
    signal?: AbortSignal,
  ): Promise<SellerPactRecord>;
  updateResolver(
    input: { pactId: string; newAddress: string },
    auth: SellerAuthContext,
    signal?: AbortSignal,
  ): Promise<SellerPactRecord>;
  listVersions(
    pactId: string,
    auth: SellerAuthContext,
    signal?: AbortSignal,
  ): Promise<SellerPactVersionRecord[]>;
  compareVersions(
    input: { pactId: string; fromVersion: number; toVersion: number },
    auth: SellerAuthContext,
    signal?: AbortSignal,
  ): Promise<SellerVersionComparison>;
  createInvitation(
    input: { pactId: string; expiresInSeconds: number; intendedBuyer: string | null },
    auth: SellerAuthContext,
    signal?: AbortSignal,
  ): Promise<IssuedShareInvitation>;
  listInvitations(
    pactId: string,
    auth: SellerAuthContext,
    signal?: AbortSignal,
  ): Promise<SellerInvitationSummary[]>;
  revokeInvitation(
    input: { pactId: string; invitationId: string },
    auth: SellerAuthContext,
    signal?: AbortSignal,
  ): Promise<SellerInvitationSummary>;
}
