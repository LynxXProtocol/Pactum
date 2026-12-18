import { describe, expect, it } from 'vitest';
import { classifySettlementFailure, PactumSettlementError } from '../src/settlement';

describe('settlement diagnostics', () => {
  it('requires revalidation and does not expose an untrusted error', () => {
    const diagnostic = classifySettlementFailure(new Error('private data'));
    expect(diagnostic).toMatchObject({
      code: 'UNKNOWN_SETTLEMENT_FAILURE',
      recoverable: false,
      requiresRevalidation: true,
    });
    expect(JSON.stringify(diagnostic)).not.toContain('private data');
  });

  it('preserves structured capability errors', () => {
    const error = new PactumSettlementError('UNSUPPORTED_CONTRACT_CAPABILITY', 'Unavailable');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('UNSUPPORTED_CONTRACT_CAPABILITY');
  });
});
