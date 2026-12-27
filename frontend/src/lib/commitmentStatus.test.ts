import { describe, expect, it } from 'vitest';
import { commitmentStatusFromNative } from './soroban';

describe('commitmentStatusFromNative (PACT-111)', () => {
  it('reads a unit enum variant decoded as a one-element array', () => {
    expect(commitmentStatusFromNative({ id: 1n, status: ['Disputed'] })).toBe('Disputed');
  });

  it('accepts a plain string status', () => {
    expect(commitmentStatusFromNative({ status: 'Fulfilled' })).toBe('Fulfilled');
  });

  it('refuses a record without a readable status', () => {
    expect(() => commitmentStatusFromNative({ id: 1n })).toThrow(/no readable status/);
    expect(() => commitmentStatusFromNative(null)).toThrow(/no readable status/);
  });
});
