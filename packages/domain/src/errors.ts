/**
 * Fail-closed domain error type for identifier and amount boundary validation.
 *
 * Every rejection carries a stable machine code, an HTTP status for API
 * boundaries, and a wire-safe `details` bag that never exposes secrets or
 * signing material.
 */

export type DomainErrorCode =
  | 'INVALID_ON_CHAIN_ID'
  | 'ON_CHAIN_ID_OVERFLOW'
  | 'INVALID_BASE_UNITS'
  | 'FRACTIONAL_BASE_UNITS'
  | 'AMOUNT_OVERFLOW'
  | 'UNSUPPORTED_DECIMALS'
  | 'INVALID_DECIMAL_AMOUNT';

const STATUS_BY_CODE: Readonly<Record<DomainErrorCode, number>> = {
  INVALID_ON_CHAIN_ID: 400,
  ON_CHAIN_ID_OVERFLOW: 400,
  INVALID_BASE_UNITS: 400,
  FRACTIONAL_BASE_UNITS: 422,
  AMOUNT_OVERFLOW: 422,
  UNSUPPORTED_DECIMALS: 422,
  INVALID_DECIMAL_AMOUNT: 400,
};

export type DomainErrorDetails = Readonly<Record<string, string | number | boolean | null>>;

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly status: number;
  readonly details: DomainErrorDetails;

  constructor(code: DomainErrorCode, message: string, details: DomainErrorDetails = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.details = Object.freeze({ ...details });
    Object.setPrototypeOf(this, DomainError.prototype);
  }

  toJSON(): {
    code: DomainErrorCode;
    status: number;
    message: string;
    details: DomainErrorDetails;
  } {
    return {
      code: this.code,
      status: this.status,
      message: this.message,
      details: this.details,
    };
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}

export function failDomain(
  code: DomainErrorCode,
  message: string,
  details: DomainErrorDetails = {},
): never {
  throw new DomainError(code, message, details);
}
