import { failDomain } from './errors.js';

/**
 * Canonical decimal string representation of an unsigned 64-bit on-chain ID
 * (e.g. Soroban commitment IDs, escrow binding IDs, ledger sequences).
 *
 * Represented as a decimal string at API boundaries so values above
 * `Number.MAX_SAFE_INTEGER` (2^53 - 1) never lose precision in JSON/JS.
 */
export type OnChainId = string;

/** Maximum unsigned 64-bit integer representable on-chain (`u64::MAX`). */
export const MAX_U64 = (1n << 64n) - 1n;

const CANONICAL_UNSIGNED_INT_RE = /^(0|[1-9][0-9]*)$/;

/**
 * Parses an on-chain `u64` identifier from a string, `bigint`, or safe integer.
 *
 * Fails closed on:
 * - non-integer, negative, or unsafe JavaScript `number` values (`> MAX_SAFE_INTEGER`)
 * - whitespace, signs (`+`/`-`), leading zeroes (`"01"`), decimals (`"1.0"`),
 *   scientific notation (`"1e3"`), or non-decimal bases (`"0x1"`)
 * - values exceeding `u64::MAX` (`18446744073709551615`)
 */
export function parseOnChainId(
  input: string | bigint | number,
  options: { readonly allowZero?: boolean } = {},
): bigint {
  const allowZero = options.allowZero ?? true;

  let value: bigint;
  if (typeof input === 'number') {
    if (!Number.isInteger(input) || !Number.isSafeInteger(input) || input < 0) {
      failDomain(
        'INVALID_ON_CHAIN_ID',
        'On-chain ID number must be a non-negative safe integer; pass a decimal string or bigint for full u64 range.',
        { inputType: 'number' },
      );
    }
    value = BigInt(input);
  } else if (typeof input === 'bigint') {
    if (input < 0n) {
      failDomain('INVALID_ON_CHAIN_ID', 'On-chain ID cannot be negative.', {
        inputType: 'bigint',
      });
    }
    value = input;
  } else if (typeof input === 'string') {
    if (!CANONICAL_UNSIGNED_INT_RE.test(input)) {
      failDomain(
        'INVALID_ON_CHAIN_ID',
        'On-chain ID must be a canonical unsigned base-10 integer string without leading zeroes or whitespace.',
        { inputLength: input.length },
      );
    }
    value = BigInt(input);
  } else {
    failDomain('INVALID_ON_CHAIN_ID', 'On-chain ID must be a decimal string, bigint, or safe integer.', {
      inputType: typeof input,
    });
  }

  if (value > MAX_U64) {
    failDomain('ON_CHAIN_ID_OVERFLOW', 'On-chain ID exceeds u64::MAX.', {
      maxU64: MAX_U64.toString(10),
    });
  }

  if (!allowZero && value === 0n) {
    failDomain('INVALID_ON_CHAIN_ID', 'On-chain ID must be greater than zero.', {
      allowZero: false,
    });
  }

  return value;
}

/**
 * Validates and formats an on-chain `u64` identifier as a canonical decimal string.
 */
export function formatOnChainId(
  input: string | bigint | number,
  options: { readonly allowZero?: boolean } = {},
): OnChainId {
  return parseOnChainId(input, options).toString(10);
}

/**
 * Type guard checking whether an unknown value is a canonical `OnChainId` decimal string.
 */
export function isOnChainId(
  value: unknown,
  options: { readonly allowZero?: boolean } = {},
): value is OnChainId {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    parseOnChainId(value, options);
    return true;
  } catch {
    return false;
  }
}
