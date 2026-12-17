/**
 * Fail-closed error type for the settlement layer.
 *
 * Every rejection carries a stable machine code, an HTTP status for the API
 * boundary, and a `details` bag that is safe to return to the caller: ids,
 * revision numbers, digests and timestamps only. Private agreement data,
 * wallet material and raw artifact bytes never enter `details`.
 */

export type SettlementErrorCode =
  | 'PACT_NOT_FOUND'
  | 'POLICY_NOT_FOUND'
  | 'POLICY_MISMATCH'
  | 'SELLER_ROLE_REQUIRED'
  | 'BUYER_ROLE_REQUIRED'
  | 'PACT_NOT_FUNDED'
  | 'PACT_ALREADY_SETTLED'
  | 'PACT_FROZEN'
  | 'DELIVERY_EMPTY'
  | 'DIGEST_MISMATCH'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'REVISION_CONFLICT'
  | 'REVISION_LIMIT_EXCEEDED'
  | 'REVISION_NOT_FOUND'
  | 'STALE_REVISION'
  | 'APPROVAL_REQUIRED'
  | 'INVALID_REQUEST'
  | 'CANONICAL_DUE_TIME_MISMATCH'
  | 'DEADLINE_NOT_ELAPSED'
  | 'DELIVERY_ALREADY_SUBMITTED'
  | 'UNSUPPORTED_NETWORK'
  | 'UNSUPPORTED_ASSET'
  | 'NO_SUPPORTED_REMEDY'
  | 'ESCALATION_NOT_AVAILABLE'
  | 'TERMS_NOT_ACCEPTED'
  | 'FUNDING_STATE_CONFLICT'
  | 'ESCROW_NOT_BOUND'
  | 'FUNDING_IN_PROGRESS'
  | 'ESCROW_BALANCE_CONFLICT'
  | 'CREDITED_AMOUNT_MISMATCH'
  | 'TERMS_MISMATCH'
  | 'PROVIDER_ROLE_MISMATCH'
  | 'DELIVERY_DISPUTED'
  | 'APPROVAL_INVALIDATED'
  | 'AUTHORIZATION_NOT_FOUND'
  | 'AUTHORIZATION_EXPIRED'
  | 'AUTHORIZATION_INVALIDATED'
  | 'PARTIAL_FUNDING'
  | 'AMOUNT_MISMATCH'
  | 'NETWORK_MISMATCH'
  | 'ASSET_MISMATCH'
  | 'CONTRACT_MISMATCH'
  | 'MALFORMED_TRANSACTION'
  | 'SEQUENCE_MISMATCH'
  | 'TRANSACTION_TIMEOUT'
  | 'SIGNER_AUTHORITY_INVALID'
  | 'REPLAY_DETECTED'
  | 'RELEASE_IN_PROGRESS'
  | 'CONTRADICTORY_PROVIDER_STATE'
  | 'ATTEMPT_IN_FLIGHT'
  | 'EXECUTION_QUARANTINED'
  | 'PROVIDER_OUTAGE'
  | 'CONTRADICTORY_CANONICAL_STATE'
  | 'TRANSFER_NOT_CONFIRMED'
  | 'FEE_ACCOUNTING_FAILED'
  | 'FUND_CONSERVATION_VIOLATION'
  | 'SECRET_MATERIAL_REJECTED'
  | 'REVIEW_NOT_EXPIRED'
  | 'REVIEW_EXPIRY_INVALID'
  | 'ESCALATION_ACTION_NOT_AGREED'
  | 'SILENCE_NOT_DELIVERY_PROOF'
  | 'TRUSTLINE_MISSING'
  | 'TOKEN_NOT_AUTHORIZED'
  | 'TRANSFER_FAILED'
  | 'ISSUER_REJECTED'
  | 'DESTINATION_INVALID'
  | 'REVALIDATION_REQUIRED'
  | 'TOKEN_RESTRICTION'
  | 'FUNDS_NOT_PRESERVED';

const STATUS_BY_CODE: Readonly<Record<SettlementErrorCode, number>> = {
  PACT_NOT_FOUND: 404,
  POLICY_NOT_FOUND: 409,
  POLICY_MISMATCH: 409,
  SELLER_ROLE_REQUIRED: 403,
  BUYER_ROLE_REQUIRED: 403,
  PACT_NOT_FUNDED: 409,
  PACT_ALREADY_SETTLED: 409,
  PACT_FROZEN: 409,
  DELIVERY_EMPTY: 422,
  DIGEST_MISMATCH: 422,
  IDEMPOTENCY_KEY_REUSED: 409,
  REVISION_CONFLICT: 409,
  REVISION_LIMIT_EXCEEDED: 409,
  REVISION_NOT_FOUND: 404,
  STALE_REVISION: 409,
  APPROVAL_REQUIRED: 409,
  INVALID_REQUEST: 400,
  CANONICAL_DUE_TIME_MISMATCH: 409,
  DEADLINE_NOT_ELAPSED: 409,
  DELIVERY_ALREADY_SUBMITTED: 409,
  UNSUPPORTED_NETWORK: 422,
  UNSUPPORTED_ASSET: 422,
  NO_SUPPORTED_REMEDY: 409,
  ESCALATION_NOT_AVAILABLE: 409,
  TERMS_NOT_ACCEPTED: 409,
  FUNDING_STATE_CONFLICT: 409,
  ESCROW_NOT_BOUND: 409,
  FUNDING_IN_PROGRESS: 409,
  ESCROW_BALANCE_CONFLICT: 409,
  CREDITED_AMOUNT_MISMATCH: 409,
  TERMS_MISMATCH: 409,
  PROVIDER_ROLE_MISMATCH: 403,
  DELIVERY_DISPUTED: 409,
  APPROVAL_INVALIDATED: 409,
  AUTHORIZATION_NOT_FOUND: 404,
  AUTHORIZATION_EXPIRED: 409,
  AUTHORIZATION_INVALIDATED: 409,
  PARTIAL_FUNDING: 409,
  AMOUNT_MISMATCH: 409,
  NETWORK_MISMATCH: 422,
  ASSET_MISMATCH: 422,
  CONTRACT_MISMATCH: 409,
  MALFORMED_TRANSACTION: 422,
  SEQUENCE_MISMATCH: 409,
  TRANSACTION_TIMEOUT: 409,
  SIGNER_AUTHORITY_INVALID: 403,
  REPLAY_DETECTED: 409,
  RELEASE_IN_PROGRESS: 409,
  CONTRADICTORY_PROVIDER_STATE: 409,
  ATTEMPT_IN_FLIGHT: 409,
  EXECUTION_QUARANTINED: 409,
  PROVIDER_OUTAGE: 503,
  CONTRADICTORY_CANONICAL_STATE: 409,
  TRANSFER_NOT_CONFIRMED: 409,
  FEE_ACCOUNTING_FAILED: 409,
  FUND_CONSERVATION_VIOLATION: 409,
  SECRET_MATERIAL_REJECTED: 400,
  REVIEW_NOT_EXPIRED: 409,
  REVIEW_EXPIRY_INVALID: 409,
  ESCALATION_ACTION_NOT_AGREED: 409,
  SILENCE_NOT_DELIVERY_PROOF: 409,
  TRUSTLINE_MISSING: 422,
  TOKEN_NOT_AUTHORIZED: 403,
  TRANSFER_FAILED: 409,
  ISSUER_REJECTED: 422,
  DESTINATION_INVALID: 422,
  REVALIDATION_REQUIRED: 409,
  TOKEN_RESTRICTION: 409,
  FUNDS_NOT_PRESERVED: 409,
};

export type SettlementErrorDetails = Readonly<Record<string, string | number | boolean | null>>;

export class SettlementError extends Error {
  readonly code: SettlementErrorCode;
  readonly status: number;
  readonly details: SettlementErrorDetails;

  constructor(code: SettlementErrorCode, message: string, details: SettlementErrorDetails = {}) {
    super(message);
    this.name = 'SettlementError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.details = Object.freeze({ ...details });
    Object.setPrototypeOf(this, SettlementError.prototype);
  }

  /**
   * Wire-safe representation. Used by the API layer and by the audit log so a
   * rejection is diagnosable without exposing pact contents.
   */
  toJSON(): {
    code: SettlementErrorCode;
    status: number;
    message: string;
    details: SettlementErrorDetails;
  } {
    return {
      code: this.code,
      status: this.status,
      message: this.message,
      details: this.details,
    };
  }
}

export function isSettlementError(error: unknown): error is SettlementError {
  return error instanceof SettlementError;
}

export function fail(
  code: SettlementErrorCode,
  message: string,
  details: SettlementErrorDetails = {},
): never {
  throw new SettlementError(code, message, details);
}
