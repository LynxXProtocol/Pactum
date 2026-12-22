/**
 * Shared precision-safe money formatting for Pactum (PACT-022 / Issue #364).
 *
 * Built directly on `@pactum/domain` (PACT-013) base-unit primitives so
 * amounts never pass through IEEE-754 floating-point `Number` conversion.
 *
 * Guarantees:
 * - Zero precision loss for zero, fractional (down to 1 base unit), and large
 *   amounts above `Number.MAX_SAFE_INTEGER` up to `i128::MAX` (`MAX_I128`).
 * - Never relies on color alone: supports explicit directional signs (`+` / `−`)
 *   and semantic labels (`Reserved in escrow`, `Released`, `Refunded`, `Pending`,
 *   `Received`, `Sent`).
 * - Fails closed on fractional base units, malformed strings, unsafe numbers,
 *   overflow, and unsupported decimals.
 */
import {
  DomainError,
  MAX_I128,
  MAX_SUPPORTED_DECIMALS,
  STELLAR_DEFAULT_DECIMALS,
  assertSupportedDecimals,
  formatBaseUnits,
  formatBaseUnitsToDecimal,
  isDomainError,
  parseDecimalAmountToBaseUnits,
  type BaseUnits,
} from '@pactum/domain';

export type MoneyInputUnit = 'base_units' | 'decimal';

export type MoneyDirection = 'neutral' | 'credit' | 'debit';

export type MoneySemantic =
  | 'neutral'
  | 'reserved'
  | 'released'
  | 'refunded'
  | 'pending'
  | 'credit'
  | 'debit';

export interface FormatMoneyOptions {
  /** Asset ticker displayed after the formatted figure (defaults to `'XLM'`). Pass `''` to omit. */
  readonly assetCode?: string;
  /** Token decimal precision (defaults to `STELLAR_DEFAULT_DECIMALS` = 7). */
  readonly decimals?: number;
  /** Optional allow-list of decimal precisions accepted for the asset. */
  readonly supportedDecimals?: readonly number[];
  /** Whether `input` is integer base units (`'base_units'`, default) or a human decimal string (`'decimal'`). */
  readonly inputUnit?: MoneyInputUnit;
  /**
   * Minimum fractional digits to pad with trailing zeroes (default `2`, clamped to `decimals`).
   * Significant fractional digits beyond this count are NEVER rounded or truncated.
   */
  readonly minFractionDigits?: number;
  /** When `true`, pads fractional digits to the full `decimals` precision (e.g. `25.0000000`). */
  readonly preserveAllTrailingZeros?: boolean;
  /** When `true`, removes all trailing fractional zeroes (e.g. `0`, `25`, `0.0000001`). */
  readonly trimTrailingZeros?: boolean;
  /** Inserts thousands separators using pure string manipulation (default `true`). */
  readonly groupThousands?: boolean;
  /** Thousands separator character (default `','`). */
  readonly thousandsSeparator?: string;
  /** Directional sign cue (`+` for credit, `−` for debit on non-zero amounts). */
  readonly direction?: MoneyDirection;
  /** Non-color-only semantic meaning paired with the amount. */
  readonly semantic?: MoneySemantic;
  /** Upper bound for base-unit validation (defaults to `MAX_I128`). */
  readonly maxBaseUnits?: bigint;
}

export interface FormattedMoneyParts {
  /** Canonical base-unit integer string validated by `@pactum/domain`. */
  readonly baseUnits: BaseUnits;
  /** Exact ungrouped decimal string with no trailing zeroes (from `@pactum/domain`). */
  readonly exactDecimal: string;
  /** Sign prefix (`''`, `'+'`, or `'−'`). Zero amounts stay unsigned unless non-zero. */
  readonly sign: '' | '+' | '−';
  /** Grouped (or raw) whole-number digits. */
  readonly whole: string;
  /** Fractional digits without leading decimal point (empty string when none). */
  readonly fraction: string;
  /** Asset code (trimmed, or empty string if omitted). */
  readonly assetCode: string;
  /** Token decimal precision used. */
  readonly decimals: number;
  /** Formatted numeric value including sign, grouping, and fraction, without asset code. */
  readonly formattedNumber: string;
  /** Full display string (e.g. `"25.00 XLM"`, `"0.0000001 XLM"`, `"+1,250.50 USDC"`). */
  readonly formatted: string;
  /** True when `baseUnits === "0"`. */
  readonly isZero: boolean;
  /** True when significant fractional digits exist beyond `minFractionDigits`. */
  readonly hasSubCentPrecision: boolean;
  /** Explicit non-color-only semantic text label when direction or semantic is specified. */
  readonly semanticLabel: string | null;
  /** Resolved semantic token for styling hooks. */
  readonly semantic: MoneySemantic;
  /** Complete accessible label for screen readers. */
  readonly ariaLabel: string;
}

export type FormatMoneySafeResult =
  | { readonly ok: true; readonly parts: FormattedMoneyParts }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly fallback: string;
    };

const DEFAULT_MIN_FRACTION_DIGITS = 2;
const INVALID_AMOUNT_FALLBACK = 'Invalid amount';
const UNICODE_MINUS = '−';

const SEMANTIC_LABELS: Readonly<Record<MoneySemantic, string | null>> = Object.freeze({
  neutral: null,
  reserved: 'Reserved in escrow',
  released: 'Released',
  refunded: 'Refunded',
  pending: 'Pending',
  credit: 'Received',
  debit: 'Sent',
});

/**
 * Pure string-based thousands grouping. Safe for arbitrarily large integers
 * (including values well above `Number.MAX_SAFE_INTEGER` and `i128::MAX`).
 */
export function groupIntegerString(digits: string, separator = ','): string {
  if (digits.length <= 3 || separator.length === 0) {
    return digits;
  }
  const chunks: string[] = [];
  let end = digits.length;
  while (end > 3) {
    chunks.push(digits.slice(end - 3, end));
    end -= 3;
  }
  chunks.push(digits.slice(0, end));
  chunks.reverse();
  return chunks.join(separator);
}

function resolveSemantic(
  semantic: MoneySemantic | undefined,
  direction: MoneyDirection | undefined,
): MoneySemantic {
  if (semantic) return semantic;
  if (direction === 'credit') return 'credit';
  if (direction === 'debit') return 'debit';
  return 'neutral';
}

function resolveSign(
  isZero: boolean,
  direction: MoneyDirection | undefined,
  semantic: MoneySemantic,
): '' | '+' | '−' {
  if (isZero) return '';
  if (direction === 'credit') return '+';
  if (direction === 'debit') return UNICODE_MINUS;
  if (semantic === 'credit') return '+';
  if (semantic === 'debit') return UNICODE_MINUS;
  return '';
}

function normalizeAssetCode(assetCode: string | undefined): string {
  if (assetCode === undefined) return 'XLM';
  return assetCode.trim();
}

/**
 * Validates and formats an amount into exact parts without any floating-point math.
 *
 * Throws `DomainError` if the input is malformed, fractional (in `base_units` mode),
 * negative, an unsafe JS `number`, exceeds `maxBaseUnits`, or specifies unsupported decimals.
 */
export function formatMoneyParts(
  input: BaseUnits | bigint | number,
  options: FormatMoneyOptions = {},
): FormattedMoneyParts {
  const decimals = assertSupportedDecimals(
    options.decimals ?? STELLAR_DEFAULT_DECIMALS,
    options.supportedDecimals,
  );
  const maxBaseUnits = options.maxBaseUnits ?? MAX_I128;
  const inputUnit = options.inputUnit ?? 'base_units';

  let baseUnits: BaseUnits;
  if (inputUnit === 'decimal') {
    if (typeof input !== 'string') {
      throw new DomainError(
        'INVALID_DECIMAL_AMOUNT',
        'Decimal money input must be a canonical base-10 string to avoid floating-point precision loss.',
        { inputType: typeof input },
      );
    }
    baseUnits = parseDecimalAmountToBaseUnits(input, decimals, {
      allowZero: true,
      maxBaseUnits,
      supportedDecimals: options.supportedDecimals,
    });
  } else {
    baseUnits = formatBaseUnits(input, {
      allowZero: true,
      maxBaseUnits,
    });
  }

  const exactDecimal = formatBaseUnitsToDecimal(baseUnits, decimals, {
    allowZero: true,
    maxBaseUnits,
    supportedDecimals: options.supportedDecimals,
  });

  const [wholeRaw = '0', fracRaw = ''] = exactDecimal.split('.');
  const requestedMin = options.minFractionDigits ?? DEFAULT_MIN_FRACTION_DIGITS;
  if (!Number.isInteger(requestedMin) || requestedMin < 0 || requestedMin > MAX_SUPPORTED_DECIMALS) {
    throw new DomainError(
      'UNSUPPORTED_DECIMALS',
      `minFractionDigits must be an integer in [0, ${MAX_SUPPORTED_DECIMALS}].`,
      { minFractionDigits: Number.isFinite(requestedMin) ? requestedMin : -1 },
    );
  }
  const effectiveMin = Math.min(requestedMin, decimals);

  let fraction: string;
  if (decimals === 0) {
    fraction = '';
  } else if (options.preserveAllTrailingZeros) {
    fraction = fracRaw.padEnd(decimals, '0');
  } else if (options.trimTrailingZeros) {
    fraction = fracRaw;
  } else {
    fraction = fracRaw.length < effectiveMin ? fracRaw.padEnd(effectiveMin, '0') : fracRaw;
  }

  const isZero = baseUnits === '0';
  const groupThousands = options.groupThousands ?? true;
  const thousandsSeparator = options.thousandsSeparator ?? ',';
  const whole = groupThousands ? groupIntegerString(wholeRaw, thousandsSeparator) : wholeRaw;
  const semantic = resolveSemantic(options.semantic, options.direction);
  const sign = resolveSign(isZero, options.direction, semantic);
  const assetCode = normalizeAssetCode(options.assetCode);

  const formattedNumber = fraction.length > 0 ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
  const formatted = assetCode.length > 0 ? `${formattedNumber} ${assetCode}` : formattedNumber;
  const semanticLabel = SEMANTIC_LABELS[semantic];
  const ariaLabel = semanticLabel ? `${formatted}, ${semanticLabel}` : formatted;

  return {
    baseUnits,
    exactDecimal,
    sign,
    whole,
    fraction,
    assetCode,
    decimals,
    formattedNumber,
    formatted,
    isZero,
    hasSubCentPrecision: fracRaw.length > effectiveMin,
    semanticLabel,
    semantic,
    ariaLabel,
  };
}

/**
 * Convenience helper returning the exact formatted money string (throws `DomainError` on invalid input).
 */
export function formatMoney(
  input: BaseUnits | bigint | number,
  options: FormatMoneyOptions = {},
): string {
  return formatMoneyParts(input, options).formatted;
}

/**
 * Formats a human-readable decimal string (e.g. `"50.25"`, `"0.0000001"`) after
 * validating it through `@pactum/domain` exact integer base-unit conversion.
 */
export function formatMoneyFromDecimal(
  decimalAmount: string,
  options: Omit<FormatMoneyOptions, 'inputUnit'> = {},
): FormattedMoneyParts {
  return formatMoneyParts(decimalAmount, { ...options, inputUnit: 'decimal' });
}

/**
 * Fail-closed wrapper around `formatMoneyParts` for UI surfaces that receive
 * untrusted, partial, or external amount payloads.
 */
export function formatMoneySafe(
  input: unknown,
  options: FormatMoneyOptions = {},
): FormatMoneySafeResult {
  if (typeof input !== 'string' && typeof input !== 'bigint' && typeof input !== 'number') {
    return {
      ok: false,
      code: 'INVALID_BASE_UNITS',
      message: 'Amount must be a canonical decimal string, bigint, or safe integer.',
      fallback: INVALID_AMOUNT_FALLBACK,
    };
  }
  try {
    const parts = formatMoneyParts(input, options);
    return { ok: true, parts };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        code: error.code,
        message: error.message,
        fallback: INVALID_AMOUNT_FALLBACK,
      };
    }
    return {
      ok: false,
      code: 'FORMAT_ERROR',
      message: error instanceof Error ? error.message : 'Unable to format amount.',
      fallback: INVALID_AMOUNT_FALLBACK,
    };
  }
}

export interface MoneyFormatExample {
  readonly id: string;
  readonly label: string;
  readonly category: 'zero' | 'fractional' | 'standard' | 'large' | 'precision' | 'directional' | 'invalid';
  readonly input: string;
  readonly decimals: number;
  readonly assetCode: string;
  readonly direction?: MoneyDirection;
  readonly semantic?: MoneySemantic;
  readonly note: string;
}

/**
 * Deterministic validation fixtures covering zero, fractional, standard, large
 * (> Number.MAX_SAFE_INTEGER and i128::MAX), multi-decimal, directional, and invalid amounts.
 */
export const MONEY_FORMAT_EXAMPLES: readonly MoneyFormatExample[] = Object.freeze([
  {
    id: 'zero-xlm',
    label: 'Zero balance',
    category: 'zero',
    input: '0',
    decimals: 7,
    assetCode: 'XLM',
    semantic: 'neutral',
    note: 'Zero base units stay unsigned and pad cleanly to 2 decimal places.',
  },
  {
    id: 'smallest-stroop',
    label: 'Smallest stroop (1 base unit)',
    category: 'fractional',
    input: '1',
    decimals: 7,
    assetCode: 'XLM',
    semantic: 'reserved',
    note: 'Never rounds 0.0000001 XLM down to 0.00.',
  },
  {
    id: 'fractional-mixed',
    label: 'Sub-cent fractional escrow',
    category: 'fractional',
    input: '12500007',
    decimals: 7,
    assetCode: 'XLM',
    semantic: 'reserved',
    note: 'Preserves every trailing significant stroop digit.',
  },
  {
    id: 'standard-release',
    label: 'Released seller payout',
    category: 'directional',
    input: '2500000000',
    decimals: 7,
    assetCode: 'XLM',
    direction: 'credit',
    semantic: 'released',
    note: 'Explicit + prefix and "Released" text communicate payout without relying on green alone.',
  },
  {
    id: 'standard-refund',
    label: 'Escrow debit / buyer funding',
    category: 'directional',
    input: '495000000',
    decimals: 6,
    assetCode: 'USDC',
    direction: 'debit',
    semantic: 'refunded',
    note: '6-decimal asset with Unicode minus (−) and explicit semantic text.',
  },
  {
    id: 'above-max-safe-int',
    label: 'Above Number.MAX_SAFE_INTEGER',
    category: 'large',
    input: '90071992547409931',
    decimals: 7,
    assetCode: 'XLM',
    semantic: 'reserved',
    note: '9,007,199,254.7409931 XLM — would lose the final digit under JS Number.',
  },
  {
    id: 'i128-max',
    label: 'Soroban i128::MAX boundary',
    category: 'large',
    input: MAX_I128.toString(10),
    decimals: 7,
    assetCode: 'XLM',
    semantic: 'reserved',
    note: 'Full 39-digit Soroban i128 maximum formatted with zero precision drift.',
  },
  {
    id: 'eighteen-decimals',
    label: '18-decimal precision token',
    category: 'precision',
    input: '1000000000000000001',
    decimals: 18,
    assetCode: 'WETH',
    semantic: 'pending',
    note: 'Exact 1.000000000000000001 at MAX_SUPPORTED_DECIMALS (18).',
  },
  {
    id: 'zero-decimals',
    label: 'Whole-unit asset (0 decimals)',
    category: 'precision',
    input: '1000000',
    decimals: 0,
    assetCode: 'VOUCHER',
    semantic: 'released',
    note: 'No decimal point appended when asset precision is 0.',
  },
  {
    id: 'invalid-fractional-base',
    label: 'Malformed fractional base units',
    category: 'invalid',
    input: '100.5',
    decimals: 7,
    assetCode: 'XLM',
    note: 'Fails closed explicitly with FRACTIONAL_BASE_UNITS instead of silently coercing.',
  },
]);
