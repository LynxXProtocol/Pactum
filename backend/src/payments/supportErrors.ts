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

const STATUS_BY_CODE: Readonly<Record<SupportErrorCode, number>> = {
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

const RETRYABLE_BY_CODE: Readonly<Record<SupportErrorCode, boolean>> = {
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

const TITLE_BY_STATUS: Readonly<Record<number, string>> = {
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
    this.status = STATUS_BY_CODE[code];
    this.retryable = options.retryable ?? RETRYABLE_BY_CODE[code];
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
      error: TITLE_BY_STATUS[this.status] ?? 'Error',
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
