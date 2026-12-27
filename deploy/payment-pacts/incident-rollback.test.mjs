import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  INCIDENT_PROCEDURE_VERSION,
  IncidentProcedureError,
  RecoveryGateError,
  TIMELOCK_MIN_DELAY_SECONDS,
  assertNoSecretMaterial,
  buildUserNotice,
  evaluateRecoveryReconciliation,
  formatTabletopMarkdown,
  runTabletopExercise,
  validateIncidentPlan,
} from './incident-rollback.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(__dirname, 'tabletop-incident.fixture.json');

function loadFixture() {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
}

describe('Deployment Rollback & Incident Procedures (PACT-142 / #466)', () => {
  it('executes the tabletop recovery exercise preserving all unsettled funds across app rollback', () => {
    const fixture = loadFixture();
    const report = runTabletopExercise(fixture);

    assert.equal(report.version, INCIDENT_PROCEDURE_VERSION);
    assert.equal(report.ok, true);
    assert.equal(report.separation.onChainEscrowsPreservedStroops, '210000000');
    assert.equal(report.separation.databaseMigrationPolicy, 'additive-only');
    assert.equal(report.phases[0].intakePaused, true);
    assert.equal(report.phases[0].exitsOpen, true);
    assert.equal(report.phases[0].ttlMonitorActive, true);
    // Premature unpause is blocked while projection discrepancy exists.
    assert.equal(report.phases[1].reconciliationClean, false);
    assert.equal(report.phases[1].canResumeIntake, false);
    assert.equal(report.phases[1].blockedByDiscrepancies, 1);
    // After canonical chain replay, all 3 unsettled obligations match and intake can resume.
    assert.equal(report.phases[2].reconciliationClean, true);
    assert.equal(report.phases[2].matchedObligations, 3);
    assert.equal(report.phases[2].canResumeIntake, true);

    assert.equal(report.userNotices.duringIncident.httpIntakeStatus, 503);
    assert.equal(report.userNotices.duringIncident.httpIntakeCode, 'INTAKE_PAUSED');
    assert.equal(report.userNotices.duringIncident.exitsOpen, true);
    assert.equal(report.userNotices.afterRecovery.httpIntakeStatus, 200);

    const markdown = formatTabletopMarkdown(report);
    assert.match(markdown, /PASS \(safe recovery verified, unsettled funds preserved\)/);
    assertNoSecretMaterial(report);
  });

  it('rejects missing ownership, unsafe migrations, escrow mutation, or timelock bypass', () => {
    const fixture = loadFixture();

    assert.throws(
      () =>
        validateIncidentPlan({
          ...fixture.incidentPlan,
          ownership: { ...fixture.incidentPlan.ownership, userCommsOwner: '' },
        }),
      (err) => err instanceof IncidentProcedureError && err.code === 'INVALID_INCIDENT_CONFIG',
    );

    assert.throws(
      () =>
        validateIncidentPlan({
          ...fixture.incidentPlan,
          appRollback: { ...fixture.incidentPlan.appRollback, databaseMigrationPolicy: 'destructive-down' },
        }),
      (err) => err instanceof IncidentProcedureError && err.code === 'UNSAFE_MIGRATION_POLICY',
    );

    assert.throws(
      () =>
        validateIncidentPlan({
          ...fixture.incidentPlan,
          appRollback: { ...fixture.incidentPlan.appRollback, mutatesOnChainEscrow: true },
        }),
      (err) => err instanceof IncidentProcedureError && err.code === 'ESCROW_SEPARATION_VIOLATION',
    );

    assert.throws(
      () =>
        validateIncidentPlan({
          ...fixture.incidentPlan,
          contractUpgrade: {
            involved: true,
            timelockDelaySeconds: TIMELOCK_MIN_DELAY_SECONDS - 1,
            recoveryAction: 'guardian_cancel_queued_proposal',
          },
        }),
      (err) => err instanceof IncidentProcedureError && err.code === 'TIMELOCK_SEPARATION_VIOLATION',
    );

    assert.throws(
      () =>
        validateIncidentPlan({
          ...fixture.incidentPlan,
          intakeControls: { pauseNewIntake: true, keepExitsOpen: false, keepTtlMonitorActive: true },
        }),
      (err) => err instanceof IncidentProcedureError && err.code === 'EXITS_MUST_REMAIN_OPEN',
    );
  });

  it('fails closed on unsettled escrow mismatch, mainnet config, and secret material', () => {
    const fixture = loadFixture();

    assert.throws(
      () =>
        evaluateRecoveryReconciliation({
          canonicalEscrowRecords: fixture.canonicalEscrows,
          approvedChainEvents: fixture.reconciledChainEvents,
          expectedUnsettledTotalStroops: '999999999',
        }),
      (err) => err instanceof RecoveryGateError && err.code === 'UNSETTLED_ESCROW_MISMATCH',
    );

    assert.throws(
      () => validateIncidentPlan({ ...fixture.incidentPlan, network: 'mainnet' }),
      (err) => err instanceof IncidentProcedureError && err.code === 'UNSUPPORTED_NETWORK',
    );

    assert.throws(
      () =>
        assertNoSecretMaterial({
          notice: buildUserNotice({
            incidentId: 'INC-1',
            network: 'testnet',
            intakePaused: true,
            exitsOpen: true,
            canResumeIntake: false,
            commsOwner: 'ops',
          }),
          leakedSeed: `S${'B'.repeat(55)}`,
        }),
      (err) => err instanceof IncidentProcedureError && err.code === 'SECRET_MATERIAL_DETECTED',
    );
  });
});
