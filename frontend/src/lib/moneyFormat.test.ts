import { describe, expect, it } from 'vitest';
import { MAX_I128, MAX_U64 } from '@pactum/domain';
import {
  MONEY_FORMAT_EXAMPLES,
  formatMoney,
  formatMoneyFromDecimal,
  formatMoneyParts,
  formatMoneySafe,
  groupIntegerString,
} from './moneyFormat';

describe('moneyFormat (PACT-022 / PACT-013 precision-safe formatting)', () => {
  it('groups arbitrarily large integer strings without Number conversion', () => {
    expect(groupIntegerString('0')).toBe('0');
    expect(groupIntegerString('999')).toBe('999');
    expect(groupIntegerString('1000')).toBe('1,000');
    expect(groupIntegerString('9007199254740993')).toBe('9,007,199,254,740,993');
    expect(groupIntegerString('170141183460469231731687303715884105727')).toBe(
      '170,141,183,460,469,231,731,687,303,715,884,105,727',
    );
  });

  it('formats zero amounts consistently and never attaches misleading credit/debit signs to zero', () => {
    const parts = formatMoneyParts('0', { assetCode: 'XLM', decimals: 7, direction: 'credit' });
    expect(parts.isZero).toBe(true);
    expect(parts.sign).toBe('');
    expect(parts.formatted).toBe('0.00 XLM');
    expect(parts.exactDecimal).toBe('0');
    expect(formatMoney('0', { assetCode: 'XLM', trimTrailingZeros: true })).toBe('0 XLM');
    expect(formatMoney('0', { assetCode: 'XLM', preserveAllTrailingZeros: true })).toBe(
      '0.0000000 XLM',
    );
  });

  it('preserves full sub-cent fractional precision down to 1 base unit without rounding', () => {
    const stroop = formatMoneyParts('1', { assetCode: 'XLM', decimals: 7 });
    expect(stroop.formatted).toBe('0.0000001 XLM');
    expect(stroop.exactDecimal).toBe('0.0000001');
    expect(stroop.hasSubCentPrecision).toBe(true);

    expect(formatMoney('12500007', { assetCode: 'XLM', decimals: 7 })).toBe('1.2500007 XLM');
    expect(formatMoney('12500000', { assetCode: 'XLM', decimals: 7 })).toBe('1.25 XLM');
    expect(formatMoney('1000000000000000001', { assetCode: 'WETH', decimals: 18 })).toBe(
      '1.000000000000000001 WETH',
    );
    expect(formatMoney('42', { assetCode: 'VOUCHER', decimals: 0 })).toBe('42 VOUCHER');
  });

  it('formats large amounts above Number.MAX_SAFE_INTEGER and up to i128::MAX with zero drift', () => {
    // 90071992547409931 stroops -> 9,007,199,254.7409931 XLM (Number would corrupt the final digit)
    const aboveSafe = formatMoneyParts('90071992547409931', { assetCode: 'XLM', decimals: 7 });
    expect(aboveSafe.formatted).toBe('9,007,199,254.7409931 XLM');
    expect(aboveSafe.exactDecimal).toBe('9007199254.7409931');
    expect(aboveSafe.baseUnits).toBe('90071992547409931');

    const u64Max = formatMoneyParts(MAX_U64, { assetCode: 'XLM', decimals: 7 });
    expect(u64Max.formatted).toBe('1,844,674,407,370.9551615 XLM');

    const i128Max = formatMoneyParts(MAX_I128, { assetCode: 'XLM', decimals: 7 });
    expect(i128Max.formatted).toBe('17,014,118,346,046,923,173,168,730,371,588.4105727 XLM');
    expect(i128Max.baseUnits).toBe(MAX_I128.toString(10));
  });

  it('provides explicit non-color-only signs and semantic labels for directions and payment states', () => {
    const credit = formatMoneyParts('250000000', {
      assetCode: 'XLM',
      decimals: 7,
      direction: 'credit',
    });
    expect(credit.sign).toBe('+');
    expect(credit.formatted).toBe('+25.00 XLM');
    expect(credit.semanticLabel).toBe('Received');
    expect(credit.ariaLabel).toBe('+25.00 XLM, Received');

    const debit = formatMoneyParts('495000000', {
      assetCode: 'USDC',
      decimals: 6,
      direction: 'debit',
    });
    expect(debit.sign).toBe('−');
    expect(debit.formatted).toBe('−495.00 USDC');
    expect(debit.semanticLabel).toBe('Sent');
    expect(debit.ariaLabel).toBe('−495.00 USDC, Sent');

    const reserved = formatMoneyParts('100000000', {
      assetCode: 'XLM',
      decimals: 7,
      semantic: 'reserved',
    });
    expect(reserved.sign).toBe('');
    expect(reserved.semanticLabel).toBe('Reserved in escrow');
    expect(reserved.ariaLabel).toBe('10.00 XLM, Reserved in escrow');
  });

  it('validates and formats human decimal strings via exact base-unit conversion', () => {
    const parts = formatMoneyFromDecimal('1234.5000001', { assetCode: 'XLM', decimals: 7 });
    expect(parts.baseUnits).toBe('12345000001');
    expect(parts.formatted).toBe('1,234.5000001 XLM');

    const tooManyDecimals = formatMoneySafe('1.00000001', {
      assetCode: 'XLM',
      decimals: 7,
      inputUnit: 'decimal',
    });
    expect(tooManyDecimals.ok).toBe(false);
    if (!tooManyDecimals.ok) {
      expect(tooManyDecimals.code).toBe('FRACTIONAL_BASE_UNITS');
    }
  });

  it('fails closed on fractional base units, malformed strings, unsafe numbers, overflow, and bad decimals', () => {
    const fractional = formatMoneySafe('100.5');
    expect(fractional.ok).toBe(false);
    if (!fractional.ok) {
      expect(fractional.code).toBe('FRACTIONAL_BASE_UNITS');
      expect(fractional.fallback).toBe('Invalid amount');
    }

    const negative = formatMoneySafe('-100');
    expect(negative.ok).toBe(false);
    if (!negative.ok) expect(negative.code).toBe('INVALID_BASE_UNITS');

    const whitespace = formatMoneySafe(' 100 ');
    expect(whitespace.ok).toBe(false);

    const scientific = formatMoneySafe('1e7');
    expect(scientific.ok).toBe(false);

    const unsafeNumber = formatMoneySafe(Number.MAX_SAFE_INTEGER + 1);
    expect(unsafeNumber.ok).toBe(false);
    if (!unsafeNumber.ok) expect(unsafeNumber.code).toBe('INVALID_BASE_UNITS');

    const overflow = formatMoneySafe((MAX_I128 + 1n).toString(10));
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.code).toBe('AMOUNT_OVERFLOW');

    const badDecimals = formatMoneySafe('100', { decimals: 19 });
    expect(badDecimals.ok).toBe(false);
    if (!badDecimals.ok) expect(badDecimals.code).toBe('UNSUPPORTED_DECIMALS');
  });

  it('exercises all deterministic MONEY_FORMAT_EXAMPLES fixtures cleanly', () => {
    expect(MONEY_FORMAT_EXAMPLES.length).toBeGreaterThanOrEqual(8);
    for (const example of MONEY_FORMAT_EXAMPLES) {
      const res = formatMoneySafe(example.input, {
        decimals: example.decimals,
        assetCode: example.assetCode,
        direction: example.direction,
        semantic: example.semantic,
      });
      if (example.category === 'invalid') {
        expect(res.ok).toBe(false);
      } else {
        expect(res.ok).toBe(true);
      }
    }
  });
});
