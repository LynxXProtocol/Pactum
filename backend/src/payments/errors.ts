import { ZodError } from 'zod';
import { isSettlementError, type SettlementErrorCode } from '@pactum/settlement';
import { redactSensitiveData } from '../logger/logger';

export type ApplicationErrorCode =
  | SettlementErrorCode
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'VALIDATION_ERROR'
  | 'INVALID_JSON'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'TRANSACTION_FAILED'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'INTERNAL_ERROR';

export interface ApiErrorBody {
  code: ApplicationErrorCode;
  message: string;
  status: number;
  correlationId: string;
  details?: Record<string, unknown>;
}

export interface ApiErrorEnvelope {
  error: ApiErrorBody;
}

const SETTLEMENT_SAFE_MESSAGES: Readonly<Partial<Record<SettlementErrorCode, string>>> = {
  PACT_NOT_FOUND: 'The requested payment pact was not found.',
  POLICY_NOT_FOUND: 'The accepted settlement policy for this pact could not be found.',
  POLICY_MISMATCH: 'The pact policy version does not match the accepted policy.',
  SELLER_ROLE_REQUIRED: 'Only the pact seller is authorized to perform this action.',
  BUYER_ROLE_REQUIRED: 'Only the pact buyer is authorized to perform this action.',
  PACT_NOT_FUNDED: 'This pact must be funded before delivery actions can be performed.',
  PACT_ALREADY_SETTLED: 'This pact has already been settled and can no longer be modified.',
  PACT_FROZEN: 'This pact is currently frozen while a dispute is active.',
  INSUFFICIENT_FUNDS: 'The buyer has insufficient available balance to fund this pact.',
  DELIVERY_EMPTY: 'Delivery content cannot be empty.',
  DIGEST_MISMATCH: 'The provided content or evidence digest does not match the payload.',
  IDEMPOTENCY_KEY_REUSED: 'This idempotency key was already used with a different request payload.',
  REVISION_CONFLICT:
    'The expected revision does not match the current pact revision. Reload and retry.',
  REVISION_LIMIT_EXCEEDED:
    'The maximum number of delivery revisions for this pact has been reached.',
  REVISION_NOT_FOUND: 'The requested delivery revision was not found.',
  STALE_REVISION: 'Only the latest delivery revision can be approved.',
  APPROVAL_REQUIRED:
    'Buyer approval of the latest delivery revision is required before settlement.',
  INVALID_REQUEST: 'The request is invalid.',
  CANONICAL_DUE_TIME_MISMATCH:
    'The pact due time does not match the canonical registry commitment.',
  DEADLINE_NOT_ELAPSED: 'The delivery deadline and grace window have not elapsed yet.',
  DELIVERY_ALREADY_SUBMITTED: 'A delivery revision has already been submitted for this pact.',
  UNSUPPORTED_NETWORK: 'The pact network is not supported by the accepted settlement policy.',
  UNSUPPORTED_ASSET: 'The pact asset is not supported by the accepted settlement policy.',
  NO_SUPPORTED_REMEDY: 'No supported escalation remedy is available under the accepted policy.',
  ESCALATION_NOT_AVAILABLE: 'Escalation is not currently available for this pact.',
  TERMS_NOT_ACCEPTED: 'The pact terms have not been accepted by both parties yet.',
  FUNDING_STATE_CONFLICT: 'The pact funding state does not allow this action.',
  ESCROW_NOT_BOUND: 'No escrow account is bound to this pact.',
  FUNDING_IN_PROGRESS: 'Funding for this pact is already in progress.',
  ESCROW_BALANCE_CONFLICT: 'The escrow balance does not match the expected funded amount.',
  CREDITED_AMOUNT_MISMATCH: 'The credited amount does not match the pact amount.',
  TERMS_MISMATCH: 'The submitted terms do not match the accepted pact terms.',
  PROVIDER_ROLE_MISMATCH:
    'The configured settlement provider role does not match the expected role.',
  DELIVERY_DISPUTED: 'This delivery is under dispute and cannot be modified.',
  APPROVAL_INVALIDATED: 'A prior approval was invalidated by a newer delivery revision.',
  AUTHORIZATION_NOT_FOUND: 'The funding authorization for this pact could not be found.',
  AUTHORIZATION_EXPIRED: 'The funding authorization for this pact has expired.',
  AUTHORIZATION_INVALIDATED: 'The funding authorization for this pact is no longer valid.',
  PARTIAL_FUNDING: 'The escrow is only partially funded for this pact.',
  AMOUNT_MISMATCH: 'The on-chain amount does not match the expected pact amount.',
  NETWORK_MISMATCH: 'The transaction was submitted to an unexpected network.',
  ASSET_MISMATCH: 'The transaction asset does not match the accepted pact asset.',
  CONTRACT_MISMATCH: 'The transaction does not target the expected contract.',
  MALFORMED_TRANSACTION: 'The submitted transaction could not be decoded.',
  SEQUENCE_MISMATCH: 'The transaction sequence number is not the expected one.',
  TRANSACTION_TIMEOUT: 'The settlement transaction did not confirm in time.',
  SIGNER_AUTHORITY_INVALID: 'The signing key is not authorized for this pact party.',
  REPLAY_DETECTED: 'This signed transaction was already processed.',
  RELEASE_IN_PROGRESS: 'A release of funds is already in progress for this pact.',
  CONTRADICTORY_PROVIDER_STATE: 'The settlement provider reported a contradictory state.',
  ATTEMPT_IN_FLIGHT: 'Another settlement attempt is already in flight for this pact.',
  EXECUTION_QUARANTINED: 'This pact execution is quarantined and needs operator review.',
  PROVIDER_OUTAGE: 'The settlement provider is temporarily unavailable.',
  CONTRADICTORY_CANONICAL_STATE: 'The canonical registry state contradicts the stored pact state.',
  TRANSFER_NOT_CONFIRMED: 'The transfer has not been confirmed on-chain yet.',
  FEE_ACCOUNTING_FAILED: 'Fee accounting for this settlement could not be completed.',
  FUND_CONSERVATION_VIOLATION: 'The settlement does not conserve funds across all parties.',
  SECRET_MATERIAL_REJECTED: 'The request contained material that is never accepted by the server.',
  REVIEW_NOT_EXPIRED: 'The review window has not expired yet.',
  REVIEW_EXPIRY_INVALID: 'The review expiry is not valid for this pact.',
  ESCALATION_ACTION_NOT_AGREED: 'The requested escalation action is not agreed by both parties.',
  SILENCE_NOT_DELIVERY_PROOF: 'Buyer silence is not accepted as proof of delivery.',
  TRUSTLINE_MISSING: 'The destination account has no trustline for this asset.',
  TOKEN_NOT_AUTHORIZED: 'The asset is not authorized for the destination account.',
  TRANSFER_FAILED: 'The on-chain transfer failed.',
  ISSUER_REJECTED: 'The asset issuer rejected the transfer.',
  DESTINATION_INVALID: 'The destination account is not valid for this settlement.',
  REVALIDATION_REQUIRED: 'This settlement must be revalidated before it can continue.',
  TOKEN_RESTRICTION: 'The asset token restrictions block this transfer.',
  FUNDS_NOT_PRESERVED: 'The settlement would leave funds unaccounted for.',
  UNSUPPORTED_PROVIDER_CAPABILITY:
    'The settlement provider does not support the required capability.',
  RECOVERY_NOT_FOUND: 'The requested recovery record could not be found.',
  RECOVERY_UNAUTHORIZED: 'You are not authorized to act on this recovery.',
  RECOVERY_ALREADY_COMPLETED: 'This recovery has already been completed.',
  RESOLVER_ROLE_REQUIRED: 'Only the designated resolver is authorized to perform this action.',
  RECIPIENT_MISMATCH: 'The resolution recipient does not match the agreed allocation.',
  ALLOCATION_SUM_MISMATCH: 'The allocation amounts do not sum to the funded amount.',
  RESOLUTION_CONFLICT: 'The resolution contradicts the recorded pact state.',
  CANCELLATION_NOT_MUTUAL: 'Cancellation requires agreement from both pact parties.',
  PACT_NOT_FROZEN: 'This pact is not frozen, so this action does not apply.',
  CANCELLATION_IN_PROGRESS: 'A cancellation is already in progress for this pact.',
  CANCELLATION_STATE_MISMATCH: 'The cancellation state does not match the expected state.',
  SETTLEMENT_ALREADY_APPROVED: 'This settlement has already been approved.',
  DISPUTE_ALREADY_OPEN: 'A dispute is already open for this pact.',
};

const APP_SAFE_MESSAGES: Readonly<Partial<Record<ApplicationErrorCode, string>>> = {
  ...SETTLEMENT_SAFE_MESSAGES,
  UNAUTHORIZED: 'Authentication is required to perform this action.',
  FORBIDDEN: 'You do not have permission to perform this action.',
  VALIDATION_ERROR: 'The request payload or parameters are invalid.',
  INVALID_JSON: 'Malformed JSON request body.',
  NOT_FOUND: 'The requested resource was not found.',
  RATE_LIMITED: 'Too many requests, please try again later.',
  SERVICE_UNAVAILABLE: 'The service is temporarily unavailable. Please retry shortly.',
  TRANSACTION_FAILED: 'Blockchain transaction submission failed.',
  IDEMPOTENCY_KEY_REQUIRED: 'An Idempotency-Key header or idempotencyKey field is required.',
  INTERNAL_ERROR: 'An unexpected internal error occurred.',
};

const APP_STATUS_BY_CODE: Readonly<Partial<Record<ApplicationErrorCode, number>>> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  VALIDATION_ERROR: 400,
  INVALID_JSON: 400,
  NOT_FOUND: 404,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
  TRANSACTION_FAILED: 502,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  INTERNAL_ERROR: 500,
};

/**
 * Sanitizes error details so private agreement terms, secrets, or wallet keys
 * are never exposed in HTTP error responses.
 */
export function sanitizeErrorDetails(
  details?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!details || Object.keys(details).length === 0) {
    return undefined;
  }
  const redacted = redactSensitiveData(details);
  if (redacted && typeof redacted === 'object' && !Array.isArray(redacted)) {
    return redacted as Record<string, unknown>;
  }
  return undefined;
}

export class AppError extends Error {
  readonly code: ApplicationErrorCode;
  readonly status: number;
  readonly safeMessage: string;
  readonly details?: Record<string, unknown>;

  constructor(options: {
    code: ApplicationErrorCode;
    status?: number;
    safeMessage?: string;
    internalMessage?: string;
    details?: Record<string, unknown>;
    cause?: unknown;
  }) {
    super(options.internalMessage ?? options.safeMessage ?? APP_SAFE_MESSAGES[options.code]);
    this.name = 'AppError';
    this.code = options.code;
    this.status = options.status ?? APP_STATUS_BY_CODE[options.code] ?? 500;
    this.safeMessage =
      options.safeMessage ?? APP_SAFE_MESSAGES[options.code] ?? 'Payment pact operation rejected.';
    this.details = sanitizeErrorDetails(options.details);
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
    Object.setPrototypeOf(this, AppError.prototype);
  }

  toApiEnvelope(correlationId: string): ApiErrorEnvelope {
    const error: ApiErrorBody = {
      code: this.code,
      message: this.safeMessage,
      status: this.status,
      correlationId,
    };
    if (this.details && Object.keys(this.details).length > 0) {
      error.details = this.details;
    }
    return { error };
  }
}

/**
 * Maps any domain, validation, JSON-parse, or unexpected error into a
 * deterministic `AppError` with a stable API code and safe UI message.
 */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) {
    return err;
  }

  if (isSettlementError(err)) {
    return new AppError({
      code: err.code,
      status: err.status,
      safeMessage: SETTLEMENT_SAFE_MESSAGES[err.code] ?? 'Payment pact operation rejected.',
      internalMessage: err.message,
      details: err.details as Record<string, unknown>,
      cause: err,
    });
  }

  if (err instanceof ZodError) {
    return new AppError({
      code: 'VALIDATION_ERROR',
      status: 400,
      safeMessage: APP_SAFE_MESSAGES.VALIDATION_ERROR,
      internalMessage: err.message,
      details: {
        fields: err.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      },
      cause: err,
    });
  }

  if (
    err instanceof SyntaxError &&
    typeof (err as unknown as { status?: unknown }).status === 'number' &&
    (err as unknown as { status: number }).status === 400
  ) {
    return new AppError({
      code: 'INVALID_JSON',
      status: 400,
      safeMessage: APP_SAFE_MESSAGES.INVALID_JSON,
      internalMessage: err.message,
      cause: err,
    });
  }

  return new AppError({
    code: 'INTERNAL_ERROR',
    status: 500,
    safeMessage: APP_SAFE_MESSAGES.INTERNAL_ERROR,
    internalMessage: err instanceof Error ? err.message : String(err),
    cause: err,
  });
}

export function getSafeMessageForCode(code: ApplicationErrorCode): string {
  return APP_SAFE_MESSAGES[code] ?? 'Payment pact operation rejected.';
}

/**
 * Error codes raised by the support-lookup path (issue #374).
 *
 * These are deliberately separate from `ApplicationErrorCode`: a support error
 * always serializes its own `retryable` flag so the client knows whether a
 * retry can help, and never carries provider diagnostics.
 */
export type SupportErrorCode =
  | 'INVALID_INTENT'
  | 'INVALID_TRANSACTION_OUTCOME'
  | 'INVALID_SUPPORT_ID'
  | 'SUPPORT_NOT_FOUND'
  | 'INTENT_CONFLICT'
  | 'INVALID_TRANSITION'
  | 'SUPPORT_LOOKUP_FAILED';

const SUPPORT_STATUS_BY_CODE: Readonly<Record<SupportErrorCode, number>> = {
  INVALID_INTENT: 400,
  INVALID_TRANSACTION_OUTCOME: 400,
  INVALID_SUPPORT_ID: 400,
  SUPPORT_NOT_FOUND: 404,
  INTENT_CONFLICT: 409,
  INVALID_TRANSITION: 409,
  SUPPORT_LOOKUP_FAILED: 500,
};

export interface SupportErrorOptions {
  details?: Record<string, unknown>;
  retryable?: boolean;
  cause?: unknown;
}

export interface SupportErrorBody {
  code: SupportErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

/**
 * Fail-closed error for the support-lookup path. `details` is sanitized with
 * the same redaction rules as `AppError`, so provider diagnostics and private
 * agreement data cannot reach a public response.
 */
export class SupportError extends Error {
  readonly code: SupportErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(code: SupportErrorCode, message: string, options: SupportErrorOptions = {}) {
    super(message);
    this.name = 'SupportError';
    this.code = code;
    this.status = SUPPORT_STATUS_BY_CODE[code];
    this.retryable = options.retryable ?? false;
    this.details = sanitizeErrorDetails(options.details);
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
    Object.setPrototypeOf(this, SupportError.prototype);
  }

  toJSON(): SupportErrorBody {
    const body: SupportErrorBody = {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
    };
    if (this.details && Object.keys(this.details).length > 0) {
      body.details = this.details;
    }
    return body;
  }
}

export function isSupportError(err: unknown): err is SupportError {
  return err instanceof SupportError;
}
export { SupportError, isSupportError } from './supportErrors';
export type { SupportErrorCode, SupportErrorDetails } from './supportErrors';
