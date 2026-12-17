import { describe, expect, it } from 'vitest';
import {
  addBaseUnits,
  assertSupportedDecimals,
  compareBaseUnits,
  DomainError,
  formatBaseUnits,
  formatBaseUnitsToDecimal,
  formatOnChainId,
  isBaseUnits,
  isDomainError,
  isOnChainId,
  MAX_I128,
  MAX_U64,
  parseBaseUnits,
  parseDecimalAmountToBaseUnits,
  parseOnChainId,
  STELLAR_DEFAULT_DECIMALS,
  subBaseUnits,
} from '../src/index.js';

describe('@pactum/domain identifiers', () => {
  it('accepts full u64 range as decimal strings and bigints', () => {
    expect(formatOnChainId('0')).toBe('0');
    expect(formatOnChainId('1')).toBe('1');
    expect(formatOnChainId(MAX_U64)).toBe('18446744073709551615');
    expect(parseOnChainId('18446744073709551615')).toBe(MAX_U64);
    expect(isOnChainId('18446744073709551615')).toBe(true);
  });

  it('rejects unsafe numbers, overflow, and malformed IDs', () => {
    expect(() => parseOnChainId(Number.MAX_SAFE_INTEGER + 1)).toThrow(DomainError);
    expect(() => parseOnChainId(1.5)).toThrow(DomainError);
    expect(() => parseOnChainId(-1)).toThrow(DomainError);
    expect(() => parseOnChainId('01')).toThrow(DomainError);
    expect(() => parseOnChainId(' 1')).toThrow(DomainError);
    expect(() => parseOnChainId('1e5')).toThrow(DomainError);
    expect(() => parseOnChainId('0x10')).toThrow(DomainError);
    expect(() => parseOnChainId('18446744073709551616')).toThrow(DomainError);
    expect(isOnChainId('01')).toBe(false);
    expect(isOnChainId(123)).toBe(false);
  });

  it('enforces allowZero: false when required', () => {
    expect(() => parseOnChainId('0', { allowZero: false })).toThrow(DomainError);
    expect(formatOnChainId('1', { allowZero: false })).toBe('1');
  });
});

describe('@pactum/domain base units and decimal conversion', () => {
  it('parses and formats integer base units as canonical decimal strings', () => {
    expect(formatBaseUnits('10000000')).toBe('10000000');
    expect(formatBaseUnits(MAX_I128)).toBe(MAX_I128.toString(10));
    expect(isBaseUnits('10000000')).toBe(true);
    expect(isBaseUnits('0')).toBe(false);
    expect(isBaseUnits('0', { allowZero: true })).toBe(true);
  });

  it('rejects fractional base units, overflow, and malformed values', () => {
    try {
      parseBaseUnits('100.5');
      expect.unreachable('should reject fractional base units');
    } catch (err) {
      expect(isDomainError(err)).toBe(true);
      if (isDomainError(err)) {
        expect(err.code).toBe('FRACTIONAL_BASE_UNITS');
      }
    }

    expect(() => parseBaseUnits(1.25)).toThrow(DomainError);
    expect(() => parseBaseUnits(Number.MAX_SAFE_INTEGER + 1)).toThrow(DomainError);
    expect(() => parseBaseUnits('007')).toThrow(DomainError);
    expect(() => parseBaseUnits('-10')).toThrow(DomainError);
    expect(() => parseBaseUnits((MAX_I128 + 1n).toString(10))).toThrow(DomainError);
  });

  it('converts decimal amounts to base units and back without float loss', () => {
    expect(parseDecimalAmountToBaseUnits('1.5', STELLAR_DEFAULT_DECIMALS)).toBe('15000000');
    expect(parseDecimalAmountToBaseUnits('0.0000001', 7)).toBe('1');
    expect(formatBaseUnitsToDecimal('15000000', 7)).toBe('1.5');
    expect(formatBaseUnitsToDecimal('10000000', 7)).toBe('1');
    expect(formatBaseUnitsToDecimal('0', 7, { allowZero: true })).toBe('0');
  });

  it('rejects excess fractional digits and unsupported decimals', () => {
    expect(() => parseDecimalAmountToBaseUnits('0.00000001', 7)).toThrow(DomainError);
    expect(() => assertSupportedDecimals(19)).toThrow(DomainError);
    expect(() => assertSupportedDecimals(-1)).toThrow(DomainError);
    expect(() => assertSupportedDecimals(6, [7])).toThrow(DomainError);
  });

  it('performs exact base-unit arithmetic', () => {
    expect(addBaseUnits('9007199254740993', '2')).toBe('9007199254740995');
    expect(subBaseUnits('10', '3')).toBe('7');
    expect(() => subBaseUnits('3', '10')).toThrow(DomainError);
    expect(compareBaseUnits('10', '2')).toBe(1);
    expect(compareBaseUnits('2', '10')).toBe(-1);
    expect(compareBaseUnits('10', '10')).toBe(0);
  });
});
