import { failDomain } from './errors.js';

/**
 * Canonical decimal string representation of token base units (e.g. stroops for
 * XLM, where 1 XLM = 10_000_000 base units).
 *
 * Never represented as a JavaScript `number` at payment or API boundaries.
 */
export type BaseUnits = string;

/** Stellar / Soroban classic asset decimal precision (7 decimal places = 10^7 stroops). */
export const STELLAR_DEFAULT_DECIMALS = 7;

/** Maximum decimal precision accepted across supported assets. */
export const MAX_SUPPORTED_DECIMALS = 18;

/** Maximum positive signed 128-bit integer (`i128::MAX`), matching Soroban token amounts. */
export const MAX_I128 = (1n << 127n) - 1n;

/** Maximum unsigned 128-bit integer (`u128::MAX`). */
export const MAX_U128 = (1n << 128n) - 1n;

const CANONICAL_UNSIGNED_INT_RE = /^(0|[1-9][0-9]*)$/;
const FRACTIONAL_STRING_RE = /^[+-]?\d+\.\d*$/;
const CANONICAL_DECIMAL_RE = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;

export interface BaseUnitOptions {
  readonly allowZero?: boolean;
  readonly maxBaseUnits?: bigint;
}

export interface DecimalPrecisionOptions extends BaseUnitOptions {
  readonly supportedDecimals?: readonly number[];
}

/**
 * Validates token decimal precision.
 * Rejects non-integers, negative decimals, decimals above `MAX_SUPPORTED_DECIMALS`,
 * and any precision outside `supportedDecimals` when an explicit allow-list is given.
 */
export function assertSupportedDecimals(
  decimals: number,
  supportedDecimals?: readonly number[],
): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_SUPPORTED_DECIMALS) {
    failDomain(
      'UNSUPPORTED_DECIMALS',
      `Unsupported token decimals: ${String(decimals)}. Expected integer in [0, ${MAX_SUPPORTED_DECIMALS}].`,
      { decimals: Number.isFinite(decimals) ? decimals : -1, maxDecimals: MAX_SUPPORTED_DECIMALS },
    );
  }
  if (supportedDecimals && !supportedDecimals.includes(decimals)) {
    failDomain(
      'UNSUPPORTED_DECIMALS',
      `Token decimals ${decimals} is not in the supported set [${supportedDecimals.join(', ')}].`,
      { decimals },
    );
  }
  return decimals;
}

/**
 * Parses an integer base-unit amount from a decimal string, `bigint`, or safe integer.
 *
 * Rejects:
 * - fractional base units (e.g. `"100.5"`, `"100.0"`, `1.5`)
 * - unsafe or negative JS `number`s (`NaN`, `Infinity`, `> Number.MAX_SAFE_INTEGER`, `< 0`)
 * - malformed strings (whitespace, signs, leading zeroes, scientific notation, hex)
 * - overflow above `maxBaseUnits` (defaults to `i128::MAX`)
 */
export function parseBaseUnits(
  input: string | bigint | number,
  options: BaseUnitOptions = {},
): bigint {
  const allowZero = options.allowZero ?? false;
  const maxBaseUnits = options.maxBaseUnits ?? MAX_I128;

  let value: bigint;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || !Number.isSafeInteger(input) || input < 0) {
      if (Number.isFinite(input) && !Number.isInteger(input)) {
        failDomain('FRACTIONAL_BASE_UNITS', 'Base units cannot be fractional.', {
          inputType: 'number',
        });
      }
      failDomain(
        'INVALID_BASE_UNITS',
        'Numeric base units must be a non-negative safe integer; pass a decimal string or bigint.',
        { inputType: 'number' },
      );
    }
    value = BigInt(input);
  } else if (typeof input === 'bigint') {
    if (input < 0n) {
      failDomain('INVALID_BASE_UNITS', 'Base units cannot be negative.', {
        inputType: 'bigint',
      });
    }
    value = input;
  } else if (typeof input === 'string') {
    if (FRACTIONAL_STRING_RE.test(input)) {
      failDomain('FRACTIONAL_BASE_UNITS', 'Base units cannot contain a fractional decimal point.', {
        inputLength: input.length,
      });
    }
    if (!CANONICAL_UNSIGNED_INT_RE.test(input)) {
      failDomain(
        'INVALID_BASE_UNITS',
        'Base units must be a canonical unsigned base-10 integer string without leading zeroes or whitespace.',
        { inputLength: input.length },
      );
    }
    value = BigInt(input);
  } else {
    failDomain('INVALID_BASE_UNITS', 'Base units must be a decimal string, bigint, or safe integer.', {
      inputType: typeof input,
    });
  }

  if (value > maxBaseUnits) {
    failDomain('AMOUNT_OVERFLOW', 'Base-unit amount exceeds maximum allowed bound.', {
      maxBaseUnits: maxBaseUnits.toString(10),
    });
  }

  if (!allowZero && value === 0n) {
    failDomain('INVALID_BASE_UNITS', 'Base-unit amount must be greater than zero.', {
      allowZero: false,
    });
  }

  return value;
}

/**
 * Validates and formats base units as a canonical decimal string.
 */
export function formatBaseUnits(
  input: string | bigint | number,
  options: BaseUnitOptions = {},
): BaseUnits {
  return parseBaseUnits(input, options).toString(10);
}

/**
 * Type guard checking whether an unknown value is a canonical `BaseUnits` decimal string.
 */
export function isBaseUnits(value: unknown, options: BaseUnitOptions = {}): value is BaseUnits {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    parseBaseUnits(value, options);
    return true;
  } catch {
    return false;
  }
}

/**
 * Converts a human-readable decimal string (e.g. `"12.50"`) into canonical
 * integer base units (`"125000000"` for 7 decimals) using exact integer math.
 *
 * Rejects fractional sub-units (more fractional digits than `decimals`),
 * malformed values (whitespace, signs, scientific notation, leading zeroes),
 * unsupported decimals, and overflow.
 */
export function parseDecimalAmountToBaseUnits(
  decimalAmount: string,
  decimals: number = STELLAR_DEFAULT_DECIMALS,
  options: DecimalPrecisionOptions = {},
): BaseUnits {
  assertSupportedDecimals(decimals, options.supportedDecimals);

  if (typeof decimalAmount !== 'string' || !CANONICAL_DECIMAL_RE.test(decimalAmount)) {
    failDomain(
      'INVALID_DECIMAL_AMOUNT',
      'Decimal amount must be a canonical non-negative base-10 string without whitespace, signs, or scientific notation.',
      { inputType: typeof decimalAmount },
    );
  }

  const [wholePart = '0', fracPart = ''] = decimalAmount.split('.');
  if (fracPart.length > decimals) {
    failDomain(
      'FRACTIONAL_BASE_UNITS',
      `Amount has ${fracPart.length} fractional digits, exceeding asset precision of ${decimals}.`,
      { fractionalDigits: fracPart.length, decimals },
    );
  }

  const scale = 10n ** BigInt(decimals);
  const paddedFrac = fracPart.padEnd(decimals, '0');
  const raw = BigInt(wholePart) * scale + (paddedFrac.length > 0 ? BigInt(paddedFrac) : 0n);

  return formatBaseUnits(raw, options);
}

/**
 * Formats integer base units into a human-readable decimal string without
 * floating-point conversion.
 */
export function formatBaseUnitsToDecimal(
  baseUnits: string | bigint,
  decimals: number = STELLAR_DEFAULT_DECIMALS,
  options: DecimalPrecisionOptions = {},
): string {
  assertSupportedDecimals(decimals, options.supportedDecimals);
  const amount = parseBaseUnits(baseUnits, {
    allowZero: options.allowZero ?? true,
    maxBaseUnits: options.maxBaseUnits,
  });

  if (decimals === 0) {
    return amount.toString(10);
  }

  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const frac = (amount % scale).toString(10).padStart(decimals, '0').replace(/0+$/, '');
  return frac.length > 0 ? `${whole.toString(10)}.${frac}` : whole.toString(10);
}

/** Exact addition of two base-unit amounts, returning canonical `BaseUnits`. */
export function addBaseUnits(
  a: string | bigint,
  b: string | bigint,
  options: BaseUnitOptions = {},
): BaseUnits {
  const left = parseBaseUnits(a, { allowZero: true, maxBaseUnits: options.maxBaseUnits });
  const right = parseBaseUnits(b, { allowZero: true, maxBaseUnits: options.maxBaseUnits });
  return formatBaseUnits(left + right, {
    allowZero: options.allowZero ?? true,
    maxBaseUnits: options.maxBaseUnits,
  });
}

/** Exact subtraction `a - b` of two base-unit amounts, failing closed on underflow. */
export function subBaseUnits(
  a: string | bigint,
  b: string | bigint,
  options: BaseUnitOptions = {},
): BaseUnits {
  const left = parseBaseUnits(a, { allowZero: true, maxBaseUnits: options.maxBaseUnits });
  const right = parseBaseUnits(b, { allowZero: true, maxBaseUnits: options.maxBaseUnits });
  if (left < right) {
    failDomain('INVALID_BASE_UNITS', 'Base-unit subtraction would underflow below zero.', {
      left: left.toString(10),
      right: right.toString(10),
    });
  }
  return formatBaseUnits(left - right, {
    allowZero: options.allowZero ?? true,
    maxBaseUnits: options.maxBaseUnits,
  });
}

/** Exact comparison of two base-unit amounts: `-1 | 0 | 1`. */
export function compareBaseUnits(a: string | bigint, b: string | bigint): -1 | 0 | 1 {
  const left = parseBaseUnits(a, { allowZero: true });
  const right = parseBaseUnits(b, { allowZero: true });
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
