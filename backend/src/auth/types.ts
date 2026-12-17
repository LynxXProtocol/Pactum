export const STELLAR_ADDRESS_REGEX = /^G[A-Z2-7]{55}$/;

export type PactRole = 'buyer' | 'seller' | 'resolver';

export type AuthPurpose = 'auth_session' | 'account_link' | 'role_change';

export interface AuthChallenge {
  challengeId: string;
  address: string;
  purpose: AuthPurpose;
  nonce: string;
  context?: string;
  message: string;
  issuedAt: string;
  expiresAt: string;
  usedAt?: string | null;
}

export interface AuthenticatedSubject {
  primaryAddress: string;
  linkedAddresses: string[];
  sessionId: string;
  issuedAt: number;
  expiresAt: number;
}

export interface AccountLinkRecord {
  primaryAddress: string;
  linkedAddress: string;
  verifiedAt: string;
  revokedAt?: string | null;
}

export interface PactParticipants {
  buyer?: string | null;
  seller?: string | null;
  resolver?: string | null;
  issuer?: string | null;
  counterparty?: string | null;
}

export class AuthError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export class AuthUnauthorizedError extends AuthError {
  constructor(code = 'UNAUTHORIZED', message = 'Authentication required') {
    super(401, code, message);
    this.name = 'AuthUnauthorizedError';
  }
}

export class AuthForbiddenError extends AuthError {
  constructor(code = 'FORBIDDEN', message = 'You do not have access to this resource') {
    super(403, code, message);
    this.name = 'AuthForbiddenError';
  }
}

export class AuthValidationError extends AuthError {
  constructor(code = 'BAD_REQUEST', message = 'Invalid authentication request') {
    super(400, code, message);
    this.name = 'AuthValidationError';
  }
}

export class AuthConflictError extends AuthError {
  constructor(code = 'CONFLICT', message = 'Authentication state conflict') {
    super(409, code, message);
    this.name = 'AuthConflictError';
  }
}
