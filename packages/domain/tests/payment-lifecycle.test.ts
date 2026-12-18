import { describe, expect, it } from 'vitest';
import {
  PACT_PAYMENT_LIFECYCLE_VERSION,
  PACT_PAYMENT_STATES,
  PACT_PAYMENT_TRANSITION_ERROR_FIXTURES,
  PACT_PAYMENT_TRANSITION_FIXTURES,
  evaluatePactPaymentTransition,
  validatePactPaymentLifecycleV1,
} from '../src/index.js';

describe('PACT-015 versioned payment lifecycle', () => {
  it('keeps payment vocabulary separate and validates every state pair fixture', () => {
    expect(PACT_PAYMENT_TRANSITION_FIXTURES).toHaveLength(PACT_PAYMENT_STATES.length ** 2);
    for (const fixture of PACT_PAYMENT_TRANSITION_FIXTURES) {
      const result = evaluatePactPaymentTransition(PACT_PAYMENT_LIFECYCLE_VERSION, fixture.from, fixture.to);
      expect(result.ok).toBe(fixture.expected === 'allowed');
      if (!result.ok) expect(result.code).toBe(fixture.expected);
    }
  });

  it('returns explicit, privacy-safe failures for unsupported versions and states', () => {
    for (const fixture of PACT_PAYMENT_TRANSITION_ERROR_FIXTURES) {
      const result = evaluatePactPaymentTransition(
        fixture.input.version,
        fixture.input.from,
        fixture.input.to,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe(fixture.code);
    }
  });

  it('accepts explicit unknown snapshots and rejects malformed state/version pairs', () => {
    expect(validatePactPaymentLifecycleV1({ version: PACT_PAYMENT_LIFECYCLE_VERSION, state: null })).toBe(true);
    expect(validatePactPaymentLifecycleV1({ version: PACT_PAYMENT_LIFECYCLE_VERSION, state: 'funded' })).toBe(true);
    expect(validatePactPaymentLifecycleV1({ version: 'future', state: 'funded' })).toBe(false);
    expect(validatePactPaymentLifecycleV1({ version: PACT_PAYMENT_LIFECYCLE_VERSION, state: 'fulfilled' })).toBe(false);
  });
});
