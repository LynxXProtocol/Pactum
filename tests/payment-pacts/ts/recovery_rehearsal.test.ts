import { describe, expect, it } from 'vitest';
import {
  assertNoSecretMaterialInReport,
  runDestructiveRecoveryRehearsals,
  type RehearsalFixtureConfig,
} from '../../../packages/settlement/src/index.js';
import {
  ADVERSARIAL_BUYER,
  ADVERSARIAL_OUTSIDER,
  ADVERSARIAL_RESOLVER,
  ADVERSARIAL_SELLER,
  BASE_TIME,
  BOUND_ESCROW,
} from './fixtures.js';

const HARNESS_REHEARSAL_CONFIG: RehearsalFixtureConfig = {
  baseTime: BASE_TIME,
  buyer: ADVERSARIAL_BUYER,
  seller: ADVERSARIAL_SELLER,
  resolver: ADVERSARIAL_RESOLVER,
  outsider: ADVERSARIAL_OUTSIDER,
  escrowAddress: BOUND_ESCROW,
  amount: 100_000_000n,
};

describe('Payment Pacts destructive recovery & reconciliation harness (PACT-155 / #521)', () => {
  it('passes all five destructive rehearsals against the adversarial harness actors', async () => {
    const report = await runDestructiveRecoveryRehearsals(HARNESS_REHEARSAL_CONFIG);

    expect(report.allPassed).toBe(true);
    expect(report.passedScenarios).toBe(5);
    expect(report.maxConfirmedReleasesPerPact).toBeLessThanOrEqual(1);
    expect(report.unaccountedUnsettledPacts).toBe(0);
    expect(report.globalInvariants.every((inv) => inv.passed)).toBe(true);
    expect(() => assertNoSecretMaterialInReport(report)).not.toThrow();

    const scenarioIds = report.scenarios.map((s) => s.scenarioId);
    expect(scenarioIds).toEqual([
      'killed_workers',
      'provider_outage',
      'lost_response',
      'restore',
      'resolver_absence',
    ]);
  });
});
