#!/usr/bin/env node
/**
 * Payment Pacts Deployment Rollback & Incident Recovery Procedures (PACT-142 / #466).
 *
 * Separates three distinct operational planes so recovering from a bad app
 * release never corrupts or forfeits unsettled on-chain escrow obligations:
 *   1. Application rollback (stateless API / UI / indexer / workers; additive DB only)
 *   2. Constrained intake pause (`PACT-047` `pause_intake`: blocks new commitments,
 *      keeps exits, disputes, refunds, and `TtlMonitor` archival bumps active)
 *   3. Contract upgrades (`TimelockContract` 7-day delay / guardian `cancel` veto)
 *
 * Usage:
 *   node deploy/payment-pacts/incident-rollback.mjs --tabletop deploy/payment-pacts/tabletop-incident.fixture.json [--format markdown|json] [--check]
 *
 * Exit codes:
 *   0  Recovery tabletop / gate verification succeeded
 *   1  Recovery gate blocked (e.g., reconciliation discrepancy or exit path closed)
 *   2  Configuration error, missing ownership, invalid network, or secret material detected
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  rebuildPaymentProjectionFromEvents,
  reconcileUnsettledFunds,
} from './recovery.mjs';

export const INCIDENT_PROCEDURE_VERSION = 'payment-pacts-incident-rollback-v1';
export const TIMELOCK_MIN_DELAY_SECONDS = 7 * 24 * 60 * 60; // 604800s from docs/upgradeability.md

const STELLAR_SECRET_RE = /\bS[A-Z2-7]{55}\b/;
const FORBIDDEN_FIELDS = new Set([
  'secret',
  'secretkey',
  'seed',
  'seedphrase',
  'mnemonic',
  'privatekey',
  'password',
  'accesstoken',
  'refreshtoken',
  'apikey',
  'authorization',
  'agreementtext',
  'privatesummary',
]);

export class IncidentProcedureError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'IncidentProcedureError';
    this.code = code;
  }
}

export class RecoveryGateError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'RecoveryGateError';
    this.code = code;
    this.details = details;
  }
}

export function assertNoSecretMaterial(value, keyPath = 'root') {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (STELLAR_SECRET_RE.test(value)) {
      throw new IncidentProcedureError(
        'SECRET_MATERIAL_DETECTED',
        `Stellar secret seed pattern detected at ${keyPath}`,
      );
    }
    return;
  }
  if (typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoSecretMaterial(value[i], `${keyPath}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    const normalized = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FORBIDDEN_FIELDS.has(normalized)) {
      throw new IncidentProcedureError(
        'SECRET_MATERIAL_DETECTED',
        `Forbidden sensitive field "${k}" detected at ${keyPath}`,
      );
    }
    assertNoSecretMaterial(v, `${keyPath}.${k}`);
  }
}

function requireNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new IncidentProcedureError('INVALID_INCIDENT_CONFIG', `${label} is required`);
  }
  return value.trim();
}

export function validateIncidentPlan(plan) {
  if (!plan || typeof plan !== 'object') {
    throw new IncidentProcedureError('INVALID_INCIDENT_CONFIG', 'Incident plan must be an object');
  }
  assertNoSecretMaterial(plan, 'incidentPlan');

  const incidentId = requireNonEmptyString(plan.incidentId, 'incidentId');
  const network = requireNonEmptyString(plan.network, 'network');
  if (network !== 'testnet' && network !== 'futurenet') {
    throw new IncidentProcedureError(
      'UNSUPPORTED_NETWORK',
      `Incident rollback procedures target testnet or futurenet only (got ${network})`,
    );
  }

  const badReleaseTag = requireNonEmptyString(plan.badReleaseTag, 'badReleaseTag');
  const rollbackTargetTag = requireNonEmptyString(plan.rollbackTargetTag, 'rollbackTargetTag');
  if (badReleaseTag === rollbackTargetTag) {
    throw new IncidentProcedureError(
      'INVALID_ROLLBACK_TARGET',
      'rollbackTargetTag must differ from badReleaseTag',
    );
  }

  // Ownership accountability (scope requirement: intake pause, reconciliation, user communication).
  const ownership = plan.ownership ?? {};
  const roles = {
    incidentCommander: requireNonEmptyString(ownership.incidentCommander, 'ownership.incidentCommander'),
    intakePauseOwner: requireNonEmptyString(ownership.intakePauseOwner, 'ownership.intakePauseOwner'),
    reconciliationOwner: requireNonEmptyString(ownership.reconciliationOwner, 'ownership.reconciliationOwner'),
    userCommsOwner: requireNonEmptyString(ownership.userCommsOwner, 'ownership.userCommsOwner'),
  };

  // Lane separation invariants: app rollback cannot alter on-chain escrow or bypass contract timelock.
  const appRollback = plan.appRollback ?? {};
  if (appRollback.databaseMigrationPolicy !== 'additive-only') {
    throw new IncidentProcedureError(
      'UNSAFE_MIGRATION_POLICY',
      'App rollback requires additive-only database migration policy (no destructive DOWN drops)',
    );
  }
  if (appRollback.mutatesOnChainEscrow === true) {
    throw new IncidentProcedureError(
      'ESCROW_SEPARATION_VIOLATION',
      'App rollback must never mutate or forfeit immutable on-chain escrow obligations',
    );
  }

  const contractUpgrade = plan.contractUpgrade ?? { involved: false };
  if (contractUpgrade.involved) {
    const delay = Number(contractUpgrade.timelockDelaySeconds ?? 0);
    if (!Number.isFinite(delay) || delay < TIMELOCK_MIN_DELAY_SECONDS) {
      throw new IncidentProcedureError(
        'TIMELOCK_SEPARATION_VIOLATION',
        `Contract upgrades remain governed by TimelockContract (${TIMELOCK_MIN_DELAY_SECONDS}s delay) and cannot be hot-swapped during app rollback`,
      );
    }
    if (
      contractUpgrade.recoveryAction !== 'guardian_cancel_queued_proposal' &&
      contractUpgrade.recoveryAction !== 'no_contract_change'
    ) {
      throw new IncidentProcedureError(
        'INVALID_CONTRACT_RECOVERY_ACTION',
        'Contract upgrade recovery must use guardian_cancel_queued_proposal or no_contract_change',
      );
    }
  }

  // Constrained intake pause invariant (PACT-047): new intake paused, exits/TTL bumps remain open.
  const intakeControls = plan.intakeControls ?? {};
  if (intakeControls.pauseNewIntake !== true) {
    throw new IncidentProcedureError(
      'INTAKE_PAUSE_REQUIRED',
      'Incident containment requires pauseNewIntake=true (PACT-047 pause_intake)',
    );
  }
  if (intakeControls.keepExitsOpen !== true || intakeControls.keepTtlMonitorActive !== true) {
    throw new IncidentProcedureError(
      'EXITS_MUST_REMAIN_OPEN',
      'Unsettled exits (disputes, refunds, releases) and TtlMonitor must remain active during intake pause',
    );
  }

  return {
    incidentId,
    network,
    badReleaseTag,
    rollbackTargetTag,
    roles,
    appRollback: {
      services: Array.isArray(appRollback.services) && appRollback.services.length > 0
        ? appRollback.services
        : ['api', 'ui', 'indexer', 'ttl-monitor'],
      databaseMigrationPolicy: 'additive-only',
      mutatesOnChainEscrow: false,
    },
    contractUpgrade: {
      involved: Boolean(contractUpgrade.involved),
      timelockDelaySeconds: contractUpgrade.involved ? Number(contractUpgrade.timelockDelaySeconds) : null,
      recoveryAction: contractUpgrade.recoveryAction ?? 'no_contract_change',
    },
    intakeControls: {
      pauseNewIntake: true,
      keepExitsOpen: true,
      keepTtlMonitorActive: true,
    },
  };
}

/**
 * Evaluates unsettled escrow obligations and canonical event reconciliation during incident recovery.
 * Fails closed (canResumeIntake=false) while any discrepancy or missing projection exists.
 */
export function evaluateRecoveryReconciliation({
  canonicalEscrowRecords,
  approvedChainEvents,
  expectedUnsettledTotalStroops,
}) {
  assertNoSecretMaterial({ canonicalEscrowRecords, approvedChainEvents }, 'reconciliation');

  const projections = rebuildPaymentProjectionFromEvents(approvedChainEvents);
  const reconciliation = reconcileUnsettledFunds(projections, canonicalEscrowRecords);

  let canonicalTotal = 0n;
  for (const rec of canonicalEscrowRecords) {
    canonicalTotal += BigInt(rec.unsettledAmount);
  }

  if (expectedUnsettledTotalStroops !== undefined) {
    const expected = BigInt(expectedUnsettledTotalStroops);
    if (canonicalTotal !== expected) {
      throw new RecoveryGateError(
        'UNSETTLED_ESCROW_MISMATCH',
        `Canonical unsettled total (${canonicalTotal}) does not match pre-incident obligation (${expected})`,
        { canonicalTotal: canonicalTotal.toString(), expected: expected.toString() },
      );
    }
  }

  return {
    clean: reconciliation.clean,
    canResumeIntake: reconciliation.clean,
    canonicalUnsettledTotalStroops: canonicalTotal.toString(),
    matchedCount: reconciliation.matched.length,
    discrepancies: reconciliation.discrepancies,
    missingInProjection: reconciliation.missingInProjection,
  };
}

export function buildUserNotice({ incidentId, network, intakePaused, exitsOpen, canResumeIntake, commsOwner }) {
  const stateLabel = intakePaused
    ? canResumeIntake
      ? 'RECOVERED_PENDING_UNPAUSE'
      : 'INTAKE_PAUSED_EXITS_OPEN'
    : 'NORMAL';

  const message = intakePaused
    ? 'New payment pact creation is temporarily paused while we complete a service rollback and ledger verification. Existing funded pacts, delivery approvals, refunds, disputes, and self-pay settlements remain available and your escrowed funds are unchanged.'
    : 'All Payment Pacts services are operating normally.';

  return {
    version: INCIDENT_PROCEDURE_VERSION,
    incidentId,
    network,
    state: stateLabel,
    intakePaused,
    exitsOpen,
    commsOwner,
    httpIntakeStatus: intakePaused ? 503 : 200,
    httpIntakeCode: intakePaused ? 'INTAKE_PAUSED' : 'OK',
    message,
  };
}

/**
 * Executes the full deterministic tabletop exercise for a failed release:
 *   1. Validate plan, ownership, and 3-lane separation
 *   2. Activate constrained intake pause (exits + TtlMonitor stay alive)
 *   3. Execute stateless app rollback plan (without mutating on-chain escrow)
 *   4. Detect pre-rollback discrepancy (blocks premature intake resume)
 *   5. Replay canonical chain events and verify unsettled escrow preservation
 *   6. Emit privacy-safe user communication and allow safe unpause
 */
export function runTabletopExercise(fixture) {
  const plan = validateIncidentPlan(fixture.incidentPlan);

  const canonicalEscrows = fixture.canonicalEscrows ?? [];
  const preIncidentTotal = fixture.expectedUnsettledTotalStroops;
  const degradedEvents = fixture.degradedChainEvents ?? [];
  const fullCanonicalEvents = fixture.reconciledChainEvents ?? [];

  // Phase 1-3: Intake pause + app rollback + contract upgrade separation
  const duringOutage = evaluateRecoveryReconciliation({
    canonicalEscrowRecords: canonicalEscrows,
    approvedChainEvents: degradedEvents,
    expectedUnsettledTotalStroops: preIncidentTotal,
  });

  if (duringOutage.canResumeIntake) {
    throw new RecoveryGateError(
      'TABLETOP_EXPECTED_DISCREPANCY',
      'Tabletop fixture must demonstrate blocking resume when projection lags canonical escrow',
    );
  }

  const outageNotice = buildUserNotice({
    incidentId: plan.incidentId,
    network: plan.network,
    intakePaused: true,
    exitsOpen: true,
    canResumeIntake: false,
    commsOwner: plan.roles.userCommsOwner,
  });

  // Phase 4-5: Backfill/replay canonical events + verify 100% unsettled fund preservation
  const postReplay = evaluateRecoveryReconciliation({
    canonicalEscrowRecords: canonicalEscrows,
    approvedChainEvents: fullCanonicalEvents,
    expectedUnsettledTotalStroops: preIncidentTotal,
  });

  const recoveredNotice = buildUserNotice({
    incidentId: plan.incidentId,
    network: plan.network,
    intakePaused: false,
    exitsOpen: true,
    canResumeIntake: postReplay.canResumeIntake,
    commsOwner: plan.roles.userCommsOwner,
  });

  return {
    version: INCIDENT_PROCEDURE_VERSION,
    ok: !duringOutage.canResumeIntake && postReplay.clean && postReplay.canResumeIntake,
    incidentId: plan.incidentId,
    network: plan.network,
    separation: {
      appRollbackTarget: plan.rollbackTargetTag,
      appServices: plan.appRollback.services,
      databaseMigrationPolicy: plan.appRollback.databaseMigrationPolicy,
      onChainEscrowsPreservedStroops: postReplay.canonicalUnsettledTotalStroops,
      contractUpgradePath: plan.contractUpgrade,
    },
    ownership: plan.roles,
    phases: [
      {
        step: 1,
        name: 'intake_pause_and_contain',
        intakePaused: true,
        exitsOpen: true,
        ttlMonitorActive: true,
        noticeState: outageNotice.state,
      },
      {
        step: 2,
        name: 'app_rollback_and_discrepancy_gate',
        rolledBackFrom: plan.badReleaseTag,
        rolledBackTo: plan.rollbackTargetTag,
        reconciliationClean: duringOutage.clean,
        canResumeIntake: duringOutage.canResumeIntake,
        blockedByDiscrepancies: duringOutage.discrepancies.length + duringOutage.missingInProjection.length,
      },
      {
        step: 3,
        name: 'canonical_replay_and_safe_resume',
        reconciliationClean: postReplay.clean,
        matchedObligations: postReplay.matchedCount,
        unsettledTotalStroops: postReplay.canonicalUnsettledTotalStroops,
        canResumeIntake: postReplay.canResumeIntake,
        finalNoticeState: recoveredNotice.state,
      },
    ],
    userNotices: {
      duringIncident: outageNotice,
      afterRecovery: recoveredNotice,
    },
  };
}

export function formatTabletopMarkdown(report) {
  const lines = [
    `# Payment Pacts Incident & Rollback Tabletop Report`,
    ``,
    `- **Incident:** \`${report.incidentId}\` (\`${report.network}\`)`,
    `- **Result:** ${report.ok ? 'PASS (safe recovery verified, unsettled funds preserved)' : 'FAIL'}`,
    `- **App Rollback:** \`${report.phases[1].rolledBackFrom}\` -> \`${report.separation.appRollbackTarget}\` (services: ${report.separation.appServices.join(', ')}; DB policy: \`${report.separation.databaseMigrationPolicy}\`)`,
    `- **On-Chain Unsettled Escrow Preserved:** \`${report.separation.onChainEscrowsPreservedStroops}\` stroops`,
    `- **Contract Upgrade Separation:** involved=\`${report.separation.contractUpgradePath.involved}\`, action=\`${report.separation.contractUpgradePath.recoveryAction}\``,
    ``,
    `## Ownership`,
    ``,
    `- **Incident Commander:** ${report.ownership.incidentCommander}`,
    `- **Intake Pause Owner:** ${report.ownership.intakePauseOwner}`,
    `- **Reconciliation Owner:** ${report.ownership.reconciliationOwner}`,
    `- **User Comms Owner:** ${report.ownership.userCommsOwner}`,
    ``,
    `## Tabletop Phases`,
    ``,
    `| Step | Phase | Outcome |`,
    `| ---: | --- | --- |`,
    `| 1 | \`${report.phases[0].name}\` | intakePaused=${report.phases[0].intakePaused}, exitsOpen=${report.phases[0].exitsOpen}, ttlMonitorActive=${report.phases[0].ttlMonitorActive} |`,
    `| 2 | \`${report.phases[1].name}\` | reconciliationClean=${report.phases[1].reconciliationClean}, canResumeIntake=${report.phases[1].canResumeIntake}, blockedByDiscrepancies=${report.phases[1].blockedByDiscrepancies} |`,
    `| 3 | \`${report.phases[2].name}\` | reconciliationClean=${report.phases[2].reconciliationClean}, matchedObligations=${report.phases[2].matchedObligations}, canResumeIntake=${report.phases[2].canResumeIntake} |`,
    ``,
    `## User Communication Notice (During Outage)`,
    ``,
    `- HTTP \`${report.userNotices.duringIncident.httpIntakeStatus}\` (\`${report.userNotices.duringIncident.httpIntakeCode}\`): ${report.userNotices.duringIncident.message}`,
  ];
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const args = { format: 'markdown', check: false };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--tabletop') args.tabletop = path.resolve(argv[++i] ?? '');
    else if (flag === '--format') args.format = argv[++i] ?? '';
    else if (flag === '--check') args.check = true;
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new IncidentProcedureError('UNKNOWN_ARGUMENT', `Unknown argument: ${flag}`);
  }
  if (args.format !== 'markdown' && args.format !== 'json') {
    throw new IncidentProcedureError('INVALID_FORMAT', `Unsupported format: ${args.format}`);
  }
  return args;
}

const isCli =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  try {
    const args = parseArgs(process.argv);
    if (args.help || !args.tabletop) {
      process.stdout.write(
        'Usage: node deploy/payment-pacts/incident-rollback.mjs --tabletop <fixture.json> [--format markdown|json] [--check]\n',
      );
      if (!args.help && !args.tabletop) process.exitCode = 2;
    } else {
      if (!fs.existsSync(args.tabletop)) {
        throw new IncidentProcedureError('FIXTURE_NOT_FOUND', `Tabletop fixture not found: ${args.tabletop}`);
      }
      const fixture = JSON.parse(fs.readFileSync(args.tabletop, 'utf8'));
      const report = runTabletopExercise(fixture);
      const rendered =
        args.format === 'json'
          ? `${JSON.stringify(report, null, 2)}\n`
          : formatTabletopMarkdown(report);
      process.stdout.write(rendered);
      if (args.check && !report.ok) {
        process.exitCode = 1;
      }
    }
  } catch (err) {
    if (err instanceof IncidentProcedureError) {
      process.stderr.write(`INCIDENT_CONFIG_ERROR [${err.code}]: ${err.message}\n`);
      process.exitCode = 2;
    } else if (err instanceof RecoveryGateError) {
      process.stderr.write(`RECOVERY_GATE_ERROR [${err.code}]: ${err.message}\n`);
      process.exitCode = 1;
    } else {
      process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    }
  }
}
