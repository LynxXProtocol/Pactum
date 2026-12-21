/**
 * Destructive recovery & reconciliation rehearsals (PACT-155 / issue #521).
 *
 * Exercises killed workers, provider outage, lost response, clean-environment
 * restore/reconciliation, and resolver absence against real `@pactum/settlement`
 * state machines, asserting zero double releases, exact fund conservation,
 * accountable recovery paths for every unsettled pact, fail-closed boundary
 * enforcement, deterministic evidence generation, and secret hygiene.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  assertNoSecretMaterialInReport,
  auditUnsettledPactAccountability,
  REHEARSAL_RECOVERY_TARGETS,
  REHEARSAL_SCHEMA_VERSION,
  runDestructiveRecoveryRehearsals,
  runKilledWorkerRehearsal,
  runLostResponseRehearsal,
  runProviderOutageRehearsal,
  runResolverAbsenceRehearsal,
  runRestoreAndReconciliationRehearsal,
  verifyRehearsalInvariants,
  type PactConservationSummary,
  type RehearsalScenarioResult,
} from '../src/rehearsals.js';
import { SettlementError } from '../src/errors.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const COMMITTED_EVIDENCE_PATH = resolve(
  THIS_DIR,
  '../../../tests/payment-pacts/rehearsals/rehearsal-evidence.json',
);

describe('Destructive recovery & reconciliation rehearsals (PACT-155 / #521)', () => {
  it('runs all five destructive scenarios deterministically with zero double releases and 100% accountability', async () => {
    const first = await runDestructiveRecoveryRehearsals();
    const second = await runDestructiveRecoveryRehearsals();

    expect(first.schemaVersion).toBe(REHEARSAL_SCHEMA_VERSION);
    expect(first.allPassed).toBe(true);
    expect(first.totalScenarios).toBe(5);
    expect(first.passedScenarios).toBe(5);
    expect(first.maxConfirmedReleasesPerPact).toBeLessThanOrEqual(1);
    expect(first.unaccountedUnsettledPacts).toBe(0);
    expect(first.totalUnsettledPacts).toBeGreaterThan(0);
    expect(first.globalInvariants.every((inv) => inv.passed)).toBe(true);

    // Deterministic reproducibility across runs.
    expect(first.evidenceDigest).toBe(second.evidenceDigest);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it('killed_workers: enforces fencing lease takeover, rejects zombie worker, and recovers with <= 1 release', async () => {
    const res = await runKilledWorkerRehearsal();

    expect(res.passed).toBe(true);
    expect(res.metrics.submitCalls).toBe(1);
    expect(res.metrics.confirmedReleaseCount).toBe(1);
    expect(res.metrics.leaseAttempts).toBe(2);
    expect(res.metrics.recoveredViaCanonicalInspect).toBe(true);
    expect(res.pacts).toHaveLength(1);
    expect(res.pacts[0]?.remainingBalance).toBe('0');
    expect(res.boundaryRejections.map((r) => r.expectedErrorCode)).toEqual([
      'RELEASE_IN_PROGRESS',
      'REPLAY_DETECTED',
      'PACT_ALREADY_SETTLED',
    ]);
    expect(res.boundaryRejections.every((r) => r.rejected)).toBe(true);
  });

  it('provider_outage: fails closed during outage, blocks outsider, recovers cleanly, and accounts for unsettled pact', async () => {
    const res = await runProviderOutageRehearsal();

    expect(res.passed).toBe(true);
    expect(res.metrics.submitCalls).toBe(1);
    expect(res.metrics.confirmedReleaseCount).toBe(1);
    expect(res.pacts).toHaveLength(2);
    expect(res.unsettledAccountability).toHaveLength(1);
    expect(res.unsettledAccountability[0]?.pactId).toBe('pact-rehearsal-outage-unsettled-002');
    expect(res.unsettledAccountability[0]?.escalationDeadlineAt).not.toBeNull();
    expect(res.boundaryRejections.map((r) => r.observedErrorCode)).toEqual([
      'BUYER_ROLE_REQUIRED',
      'PROVIDER_OUTAGE',
    ]);
  });

  it('lost_response: recovers landed tx via canonical inspect without re-broadcast and blocks contradictory state', async () => {
    const res = await runLostResponseRehearsal();

    expect(res.passed).toBe(true);
    expect(res.metrics.pactASubmitCalls).toBe(1);
    expect(res.metrics.pactAConfirmedReleases).toBe(1);
    expect(res.metrics.pactBBlockedFromDoublePay).toBe(true);
    expect(res.unsettledAccountability).toHaveLength(1);
    expect(res.unsettledAccountability[0]?.ownerRole).toBe('operator');
    expect(res.boundaryRejections.every((r) => r.rejected)).toBe(true);
  });

  it('restore: rejects tampered backups/missing KMS/unapproved events and reconciles projections within RPO/RTO', async () => {
    const res = await runRestoreAndReconciliationRehearsal();

    expect(res.passed).toBe(true);
    expect(Number(res.metrics.observedRpoSeconds)).toBeLessThanOrEqual(
      REHEARSAL_RECOVERY_TARGETS.rpoSeconds,
    );
    expect(Number(res.metrics.observedRtoSeconds)).toBeLessThanOrEqual(
      REHEARSAL_RECOVERY_TARGETS.rtoSeconds,
    );
    expect(res.metrics.reconciliationClean).toBe(true);
    expect(res.metrics.strayDepositIsolated).toBe(true);
    expect(res.boundaryRejections).toHaveLength(4);
    expect(res.boundaryRejections.every((r) => r.rejected)).toBe(true);
    expect(res.unsettledAccountability).toHaveLength(1);
  });

  it('resolver_absence: preserves freeze, blocks unilateral/admin diversion, rotates to backup resolver, and rejects late resolver', async () => {
    const res = await runResolverAbsenceRehearsal();

    expect(res.passed).toBe(true);
    expect(res.metrics.invalidatedAuthorizations).toBe(2);
    expect(res.metrics.backupResolvedPacts).toBe(1);
    expect(res.metrics.frozenAccountedPacts).toBe(1);
    expect(res.boundaryRejections).toHaveLength(5);
    expect(res.boundaryRejections.every((r) => r.rejected)).toBe(true);
    expect(res.unsettledAccountability).toHaveLength(1);
    expect(res.unsettledAccountability[0]?.status).toBe('frozen');
  });

  it('matches the committed staging rehearsal evidence artifact byte-for-byte', async () => {
    const live = await runDestructiveRecoveryRehearsals();
    const committed = JSON.parse(readFileSync(COMMITTED_EVIDENCE_PATH, 'utf8'));
    expect(committed.evidenceDigest).toBe(live.evidenceDigest);
    expect(committed).toEqual(live);
  });

  it('verifyRehearsalInvariants fails closed on double release, conservation violation, or unaccounted unsettled pact', async () => {
    const baseScenario = await runKilledWorkerRehearsal();

    const doubleReleasePact: PactConservationSummary = {
      ...baseScenario.pacts[0]!,
      confirmedReleaseCount: 2,
    };
    const doubleReleaseScenario: RehearsalScenarioResult = {
      ...baseScenario,
      pacts: [doubleReleasePact],
    };
    const doubleReleaseChecks = verifyRehearsalInvariants([doubleReleaseScenario]);
    expect(doubleReleaseChecks.find((c) => c.name === 'no_double_release')?.passed).toBe(false);

    const unaccountedPact: PactConservationSummary = {
      pactId: 'pact-orphan-1',
      credited: '100',
      released: '0',
      refunded: '0',
      agreedFees: '0',
      remainingBalance: '100',
      confirmedReleaseCount: 0,
      submitAttemptCount: 0,
      finalStatus: 'funded',
      conserved: true,
    };
    const audit = auditUnsettledPactAccountability([unaccountedPact], []);
    expect(audit.allAccounted).toBe(false);
    expect(audit.unaccountedPactIds).toEqual(['pact-orphan-1']);

    const conservationBroken: PactConservationSummary = {
      ...unaccountedPact,
      released: '50',
      remainingBalance: '60',
    };
    const conservationChecks = verifyRehearsalInvariants([
      { ...baseScenario, pacts: [conservationBroken] },
    ]);
    expect(conservationChecks.find((c) => c.name === 'funds_conservation')?.passed).toBe(false);
  });

  it('assertNoSecretMaterialInReport rejects Stellar S... seeds, webhook tokens, and sensitive key names', () => {
    const syntheticSeed = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    expect(() =>
      assertNoSecretMaterialInReport({ detail: `leaked ${syntheticSeed}` }),
    ).toThrowError(SettlementError);
    expect(() =>
      assertNoSecretMaterialInReport({ detail: 'header whsec_1234567890abcdef' }),
    ).toThrowError(SettlementError);
    expect(() =>
      assertNoSecretMaterialInReport({ nested: { privateKey: 'not-allowed' } }),
    ).toThrowError(SettlementError);
  });
});
