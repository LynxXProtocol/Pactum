/**
 * String-valued identifiers and amounts for the versioned pact contract.
 *
 * JavaScript `number` loses precision above 2^53-1, while on-chain IDs are
 * `u64` and amounts are `i128` (minor units / stroops). The v1 contract
 * therefore transports every ID, timestamp and amount as a canonical decimal
 * string. Adapters convert legacy numeric values only when they are safe
 * integers, so an unsafe value cannot silently drift.
 */

import { ContractValidationError } from './errors.js';

export const PACT_U64_MAX = (1n << 64n) - 1n;
export const PACT_I128_MAX = (1n << 127n) - 1n;

const UNSIGNED_DECIMAL = /^(0|[1-9][0-9]*)$/;
const OPAQUE_ID = /^[a-z][a-z0-9_:-]{0,63}$/;

function inRangeDecimal(value: string, max: bigint): boolean {
  if (!UNSIGNED_DECIMAL.test(value)) return false;
  try {
    return BigInt(value) <= max;
  } catch {
    return false;
  }
}

/** True for canonical unsigned decimal strings within `u64` range. */
export function isUintString(value: unknown): value is string {
  return typeof value === 'string' && inRangeDecimal(value, PACT_U64_MAX);
}

/**
 * A pact ID is either the canonical decimal representation of a Soroban `u64`
 * id, or a lower-case opaque fixture/off-chain id (`pact-fixture-0001`).
 * Leading zeros, whitespace, signs and unsafe numbers are rejected.
 */
export function isPactId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return inRangeDecimal(value, PACT_U64_MAX) || OPAQUE_ID.test(value);
}

/** True for non-negative integer minor-unit amounts within `i128` range. */
export function isPactAmountMinor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!UNSIGNED_DECIMAL.test(value)) return false;
  try {
    const parsed = BigInt(value);
    return parsed >= 0n && parsed <= PACT_I128_MAX;
  } catch {
    return false;
  }
}

/** Converts a legacy ID (number | bigint | string) to the canonical string form. */
export function normalizePactId(id: unknown): string {
  if (typeof id === 'number') {
    if (!Number.isSafeInteger(id) || id < 0) {
      throw new ContractValidationError(
        'INVALID_ID',
        'Legacy numeric ID must be a non-negative safe integer.',
        [{ field: 'id', code: 'unsafe_number_id', message: 'ID cannot be represented exactly as a number.' }],
      );
    }
    return String(id);
  }
  if (typeof id === 'bigint') {
    if (id < 0n || id > PACT_U64_MAX) {
      throw new ContractValidationError('INVALID_ID', 'ID is outside the u64 range.', [
        { field: 'id', code: 'id_out_of_range', message: 'ID must be between 0 and u64::MAX.' },
      ]);
    }
    return id.toString();
  }
  if (typeof id === 'string') {
    const trimmed = id.trim();
    if (!isPactId(trimmed)) {
      throw new ContractValidationError('INVALID_ID', 'ID is not a canonical pact identifier.', [
        { field: 'id', code: 'invalid_id', message: 'Use a decimal u64 string or lower-case opaque id.' },
      ]);
    }
    return trimmed;
  }
  throw new ContractValidationError('INVALID_ID', 'ID has an unsupported type.', [
    { field: 'id', code: 'invalid_id_type', message: 'ID must be a string, number or bigint.' },
  ]);
}

/**
 * Converts a legacy amount/timestamp (number | bigint | string) to the
 * canonical decimal string. Rejects floats, negatives and unsafe numbers.
 */
export function normalizePactAmountMinor(value: unknown, field = 'amount_minor'): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ContractValidationError(
        'INVALID_AMOUNT',
        'Legacy numeric amount must be a non-negative safe integer.',
        [{ field, code: 'unsafe_number_amount', message: 'Amount cannot be represented exactly as a number.' }],
      );
    }
    return String(value);
  }
  if (typeof value === 'bigint') {
    if (value < 0n || value > PACT_I128_MAX) {
      throw new ContractValidationError('INVALID_AMOUNT', 'Amount is outside the i128 range.', [
        { field, code: 'amount_out_of_range', message: 'Amount must be between 0 and i128::MAX.' },
      ]);
    }
    return value.toString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!isPactAmountMinor(trimmed)) {
      throw new ContractValidationError('INVALID_AMOUNT', 'Amount is not a canonical minor-unit string.', [
        { field, code: 'invalid_amount', message: 'Use a non-negative decimal integer string.' },
      ]);
    }
    return trimmed;
  }
  throw new ContractValidationError('INVALID_AMOUNT', 'Amount has an unsupported type.', [
    { field, code: 'invalid_amount_type', message: 'Amount must be a string, number or bigint.' },
  ]);
}

/** Converts a canonical decimal u64 string to a bigint, failing closed otherwise. */
export function parseUintString(value: string, field = 'value'): bigint {
  if (!isUintString(value)) {
    throw new ContractValidationError('INVALID_ID', `Invalid unsigned integer string for ${field}.`, [
      { field, code: 'invalid_uint', message: 'Expected a canonical unsigned u64 decimal string.' },
    ]);
  }
  return BigInt(value);
}

/** Converts a canonical minor-unit string to a bigint, failing closed otherwise. */
export function parsePactAmountMinor(value: string, field = 'amount_minor'): bigint {
  if (!isPactAmountMinor(value)) {
    throw new ContractValidationError('INVALID_AMOUNT', `Invalid minor-unit amount for ${field}.`, [
      { field, code: 'invalid_amount', message: 'Expected a canonical non-negative i128 decimal string.' },
    ]);
  }
  return BigInt(value);
}

/** True for a decimal string representing a valid unix timestamp (u64 seconds). */
export function isPactUnixSeconds(value: unknown): value is string {
  return isUintString(value);
}
