import { describe, expect, it } from 'vitest';
import {
  DETERMINISTIC_REPUTATION_FIXTURES,
  LEGACY_SCORE_MODELS,
  REPUTATION_RULES_VERSION,
  computeDeterministicReputation,
  labelLegacyScore,
} from './reputation.js';

describe('deterministic reputation rules (pact-118.v1)', () => {
  it('matches all shared deterministic fixtures', () => {
    for (const fixture of DETERMINISTIC_REPUTATION_FIXTURES) {
      expect(computeDeterministicReputation(fixture.counts)).toEqual(fixture.expected);
    }
  });

  it('rejects negative or non-integer counts', () => {
    expect(() =>
      computeDeterministicReputation({ fulfilled: -1, late: 0, breached: 0 }),
    ).toThrow();
    expect(() =>
      computeDeterministicReputation({ fulfilled: 1.5, late: 0, breached: 0 }),
    ).toThrow();
  });

  it('labels legacy contract, CLI, and ZK scores without equating them', () => {
    const labeled = labelLegacyScore(LEGACY_SCORE_MODELS.ZK_OUTCOMES, 750, 4);
    expect(labeled.isLegacy).toBe(true);
    expect(labeled.scale).toBe('0..1000');
    expect(labeled.sampleSize).toBe(4);
    expect(labeled.model).toBe('legacy-contract-outcomes-v0');
    expect(REPUTATION_RULES_VERSION).toBe('pact-118.v1');
  });
});
