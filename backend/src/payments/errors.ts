import { ZodError } from 'zod';
import {
  isSettlementError,
  type SettlementErrorCode,
} from '@pactum/settlement';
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
  IDEMPOTENCY_KEY_REUSED:
    'This idempotency key was already used with a different request payload.',
  REVISION_CONFLICT:
    'The expected revision does not match the current pact revision. Reload and retry.',
  REVISION_LIMIT_EXCEEDED: 'The maximum number of delivery revisions for this pact has been reached.',
  REVISION_NOT_FOUND: 'The requested delivery revision was not found.',
  STALE_REVISION: 'Only the latest delivery revision can be approved.',
  APPROVAL_REQUIRED: 'Buyer approval of the latest delivery revision is required before settlement.',
  INVALID_REQUEST: 'The request is invalid.',
  CANONICAL_DUE_TIME_MISMATCH: 'The pact due time does not match the canonical registry commitment.',
  DEADLINE_NOT_ELAPSED: 'The delivery deadline and grace window have not elapsed yet.',
  DELIVERY_ALREADY_SUBMITTED: 'A delivery revision has already been submitted for this pact.',
  UNSUPPORTED_NETWORK: 'The pact network is not supported by the accepted settlement policy.',
  UNSUPPORTED_ASSET: 'The pact asset is not supported by the accepted settlement policy.',
  NO_SUPPORTED_REMEDY: 'No supported escalation remedy is available under the accepted policy.',
  ESCALATION_NOT_AVAILABLE: 'Escalation is not currently available for this pact.',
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

function getSafeMessageFallback(code: ApplicationErrorCode): string {
  return APP_SAFE_MESSAGES[code] ?? 'The operation was rejected.';
}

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
    super(options.internalMessage ?? options.safeMessage ?? getSafeMessageFallback(options.code));
    this.name = 'AppError';
    this.code = options.code;
    this.status = options.status ?? APP_STATUS_BY_CODE[options.code] ?? 500;
    this.safeMessage = options.safeMessage ?? getSafeMessageFallback(options.code);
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
  return getSafeMessageFallback(code);
}

/**
 * Fail-closed support lookup errors.
 *
 * Error messages are safe to show to a user. Details contain field names and
 * status metadata only; they never contain pact terms, evidence, secrets or
 * raw provider payloads.
 */

export type SupportErrorCode =
  | 'INVALID_SUPPORT_ID'
  | 'SUPPORT_NOT_FOUND'
  | 'INVALID_INTENT'
  | 'INTENT_CONFLICT'
  | 'INVALID_TRANSACTION_OUTCOME'
  | 'INVALID_TRANSITION'
  | 'OPERATOR_AUTH_REQUIRED'
  | 'OPERATOR_AUTH_NOT_CONFIGURED'
  | 'SUPPORT_LOOKUP_FAILED';

const SUPPORT_STATUS_BY_CODE: Readonly<Record<SupportErrorCode, number>> = {
  INVALID_SUPPORT_ID: 400,
  SUPPORT_NOT_FOUND: 404,
  INVALID_INTENT: 400,
  INTENT_CONFLICT: 409,
  INVALID_TRANSACTION_OUTCOME: 400,
  INVALID_TRANSITION: 409,
  OPERATOR_AUTH_REQUIRED: 401,
  OPERATOR_AUTH_NOT_CONFIGURED: 503,
  SUPPORT_LOOKUP_FAILED: 500,
};

const SUPPORT_RETRYABLE_BY_CODE: Readonly<Record<SupportErrorCode, boolean>> = {
  INVALID_SUPPORT_ID: false,
  SUPPORT_NOT_FOUND: false,
  INVALID_INTENT: false,
  INTENT_CONFLICT: false,
  INVALID_TRANSACTION_OUTCOME: false,
  INVALID_TRANSITION: false,
  OPERATOR_AUTH_REQUIRED: false,
  OPERATOR_AUTH_NOT_CONFIGURED: false,
  SUPPORT_LOOKUP_FAILED: true,
};

const SUPPORT_TITLE_BY_STATUS: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  404: 'Not Found',
  409: 'Conflict',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

export type SupportErrorDetails = Readonly<Record<string, string | number | boolean | null>>;

export class SupportError extends Error {
  readonly code: SupportErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly details: SupportErrorDetails;

  constructor(
    code: SupportErrorCode,
    message: string,
    options: { retryable?: boolean; details?: SupportErrorDetails } = {},
  ) {
    super(message);
    this.name = 'SupportError';
    this.code = code;
    this.status = SUPPORT_STATUS_BY_CODE[code];
    this.retryable = options.retryable ?? SUPPORT_RETRYABLE_BY_CODE[code];
    this.details = Object.freeze({ ...(options.details ?? {}) });
    Object.setPrototypeOf(this, SupportError.prototype);
  }

  toJSON(): {
    error: string;
    code: SupportErrorCode;
    message: string;
    retryable: boolean;
    details?: SupportErrorDetails;
  } {
    return {
      error: SUPPORT_TITLE_BY_STATUS[this.status] ?? 'Error',
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(Object.keys(this.details).length > 0 ? { details: this.details } : {}),
    };
  }
}

export function isSupportError(error: unknown): error is SupportError {
  return error instanceof SupportError;
}
