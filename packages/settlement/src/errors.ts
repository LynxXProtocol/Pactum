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
  | 'PACT_ARCHIVED'
  | 'RESTORE_REQUIRED'
  | 'RESTORE_NOT_AUTHORIZED'
  | 'RESTORE_ALREADY_IN_PROGRESS'
  | 'RESTORE_NOT_FOUND'
  | 'RESTORE_FAILED'
  | 'RESTORE_COST_MISMATCH'
  | 'ALREADY_RESTORED'
  | 'INVALID_STORAGE_STATE'
  | 'PACT_NOT_ARCHIVED';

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
  PACT_ARCHIVED: 409,
  RESTORE_REQUIRED: 409,
  RESTORE_NOT_AUTHORIZED: 403,
  RESTORE_ALREADY_IN_PROGRESS: 409,
  RESTORE_NOT_FOUND: 404,
  RESTORE_FAILED: 409,
  RESTORE_COST_MISMATCH: 422,
  ALREADY_RESTORED: 409,
  INVALID_STORAGE_STATE: 409,
  PACT_NOT_ARCHIVED: 409,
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
