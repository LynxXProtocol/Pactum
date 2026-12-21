#!/usr/bin/env node
/**
 * Destructive recovery & reconciliation rehearsal runner (PACT-155 / issue #521).
 *
 * Subcommands:
 *   node tests/payment-pacts/rehearse.mjs run [--format json|markdown]
 *   node tests/payment-pacts/rehearse.mjs generate --out tests/payment-pacts/rehearsals/rehearsal-evidence.json
 *   node tests/payment-pacts/rehearse.mjs check --file tests/payment-pacts/rehearsals/rehearsal-evidence.json
 *
 * Exit codes:
 *   0 — all destructive rehearsals and global invariants passed (and evidence matched for `check`)
 *   1 — rehearsal failure, invariant violation, or evidence drift
 *   2 — invalid CLI usage
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '../..');
const DEFAULT_EVIDENCE_PATH = resolve(__dirname, 'rehearsals/rehearsal-evidence.json');

export function renderMarkdownTimeline(report) {
  const lines = [
    '# Payment Pacts Destructive Recovery & Reconciliation Rehearsal Report',
    '',
    `- **Issue:** ${report.issueRef}`,
    `- **Schema:** \`${report.schemaVersion}\``,
    `- **Environment:** \`${report.environment}\` (\`${report.network}\`, pinned ledger \`${report.pinnedLedger}\`)`,
    `- **Overall Status:** ${report.allPassed ? 'PASS' : 'FAIL'} (${report.passedScenarios}/${report.totalScenarios} scenarios)`,
    `- **Max Confirmed Releases Per Pact:** \`${report.maxConfirmedReleasesPerPact}\` (no double release)`,
    `- **Unsettled Pacts Accounted:** \`${report.totalUnsettledPacts - report.unaccountedUnsettledPacts}/${report.totalUnsettledPacts}\``,
    `- **Evidence Digest (SHA-256):** \`${report.evidenceDigest}\``,
    '',
    '## Global Invariant Checks',
    '',
    '| Invariant | Status | Detail |',
    '| --- | --- | --- |',
    ...report.globalInvariants.map(
      (inv) => `| \`${inv.name}\` | ${inv.passed ? 'PASS' : 'FAIL'} | ${inv.detail} |`,
    ),
    '',
  ];

  for (const scenario of report.scenarios) {
    lines.push(`## Scenario: \`${scenario.scenarioId}\` — ${scenario.title}`);
    lines.push('');
    lines.push(
      `- **Status:** ${scenario.passed ? 'PASS' : 'FAIL'} · **Elapsed:** \`${scenario.elapsedSeconds}s\``,
    );
    lines.push('');
    lines.push('| Offset | Phase | Actor | Action | Outcome | Detail |');
    lines.push('| ---: | --- | --- | --- | --- | --- |');
    for (const ev of scenario.timeline) {
      lines.push(
        `| +${ev.offsetSeconds}s | \`${ev.phase}\` | \`${ev.actor}\` | \`${ev.action}\` | \`${ev.outcome}\` | ${ev.detail} |`,
      );
    }
    lines.push('');
    if (scenario.unsettledAccountability.length > 0) {
      lines.push('**Unsettled Pact Recovery Accountability:**');
      for (const acc of scenario.unsettledAccountability) {
        lines.push(
          `- \`${acc.pactId}\` (\`${acc.remainingBalance}\` stroops, status \`${acc.status}\`, owner \`${acc.ownerRole}\`): ${acc.nextAction}`,
        );
      }
      lines.push('');
    }
  }

  return `${lines.join('\n')}\n`;
}

async function loadSettlementRehearsals(customModulePath) {
  const target = customModulePath
    ? resolve(customModulePath)
    : resolve(REPO_ROOT, 'packages/settlement/dist/index.mjs');
  return import(pathToFileURL(target).href);
}

/**
 * Cross-checks the operational `deploy/payment-pacts/recovery.mjs` module
 * alongside `@pactum/settlement`'s rehearsal suite so both restore boundaries
 * stay aligned.
 */
export async function crossCheckDeployRecoveryModule() {
  const recoveryUrl = pathToFileURL(resolve(REPO_ROOT, 'deploy/payment-pacts/recovery.mjs')).href;
  const {
    createBackupManifest,
    verifyAndRestoreBackup,
    rebuildPaymentProjectionFromEvents,
    reconcileUnsettledFunds,
  } = await import(recoveryUrl);

  const dbSnapshotJson = JSON.stringify({
    checkpointLedger: 6292302,
    pacts: ['pact-rehearsal-restore-settled-001', 'pact-rehearsal-restore-unsettled-002'],
  });
  const encryptedEvidenceBlobs = [
    {
      blobId: 'ev-rehearsal-001',
      encryptionKeyId: 'kms-key-staging-evidence-v1',
      ciphertext: 'enc:v1:synthetic-ciphertext-blob-0001',
    },
  ];
  const keyDependencies = [
    { keyId: 'kms-key-staging-evidence-v1', provider: 'aws-kms', version: '1' },
  ];

  const manifest = createBackupManifest({
    backupId: 'bkp-staging-rehearsal-001',
    environment: 'isolated-staging',
    dbSnapshotJson,
    encryptedEvidenceBlobs,
    keyDependencies,
    createdAtIso: '2026-12-19T00:00:00.000Z',
  });

  const restored = verifyAndRestoreBackup({
    manifest,
    dbSnapshotJson,
    encryptedEvidenceBlobs,
    availableKeyIds: ['kms-key-staging-evidence-v1'],
  });

  const events = [
    {
      eventId: 'ev-001',
      ledger: 6292303,
      pactId: 'pact-rehearsal-restore-settled-001',
      asset: 'XLM',
      type: 'pact.funded',
      amount: '100000000',
      approvedSource: true,
    },
    {
      eventId: 'ev-004',
      ledger: 6292305,
      pactId: 'pact-rehearsal-restore-settled-001',
      asset: 'XLM',
      type: 'pact.settled',
      amount: '100000000',
      approvedSource: true,
    },
    {
      eventId: 'ev-004',
      ledger: 6292305,
      pactId: 'pact-rehearsal-restore-settled-001',
      asset: 'XLM',
      type: 'pact.settled',
      amount: '100000000',
      approvedSource: true,
    },
    {
      eventId: 'ev-002',
      ledger: 6292304,
      pactId: 'pact-rehearsal-restore-unsettled-002',
      asset: 'XLM',
      type: 'pact.funded',
      amount: '80000000',
      approvedSource: true,
    },
  ];

  const projections = rebuildPaymentProjectionFromEvents(events);
  const reconciliation = reconcileUnsettledFunds(projections, [
    { pactId: 'pact-rehearsal-restore-settled-001', unsettledAmount: '0' },
    { pactId: 'pact-rehearsal-restore-unsettled-002', unsettledAmount: '80000000' },
  ]);

  if (!restored.restored || !reconciliation.clean) {
    throw new Error('deploy/payment-pacts/recovery.mjs cross-check failed reconciliation.');
  }

  return {
    backupId: manifest.backupId,
    manifestSha256: manifest.manifestSha256,
    reconciliationClean: reconciliation.clean,
    matchedCount: reconciliation.matched.length,
  };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {
    command,
    format: 'json',
    out: DEFAULT_EVIDENCE_PATH,
    file: DEFAULT_EVIDENCE_PATH,
    module: null,
  };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--format' && rest[i + 1]) {
      opts.format = rest[++i];
    } else if (arg === '--out' && rest[i + 1]) {
      opts.out = resolve(rest[++i]);
    } else if (arg === '--file' && rest[i + 1]) {
      opts.file = resolve(rest[++i]);
    } else if (arg === '--module' && rest[i + 1]) {
      opts.module = resolve(rest[++i]);
    } else {
      return { error: `Unknown argument: ${arg}` };
    }
  }
  return opts;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error || !['run', 'generate', 'check'].includes(args.command)) {
    console.error(
      args.error ??
        'Usage: node tests/payment-pacts/rehearse.mjs <run|generate|check> [--format json|markdown] [--out <path>] [--file <path>]',
    );
    process.exit(2);
  }

  const { runDestructiveRecoveryRehearsals } = await loadSettlementRehearsals(args.module);
  const report = await runDestructiveRecoveryRehearsals();
  const deployCrossCheck = await crossCheckDeployRecoveryModule();

  if (!report.allPassed) {
    console.error('FAIL: one or more destructive recovery rehearsals or invariants failed.');
    console.error(JSON.stringify(report.globalInvariants, null, 2));
    process.exit(1);
  }

  const canonical = `${JSON.stringify(report, null, 2)}\n`;

  if (args.command === 'run') {
    if (args.format === 'markdown') {
      process.stdout.write(renderMarkdownTimeline(report));
    } else if (args.format === 'json') {
      process.stdout.write(canonical);
    } else {
      console.error(`Unsupported format: ${args.format}`);
      process.exit(2);
    }
    return;
  }

  if (args.command === 'generate') {
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, canonical, 'utf8');
    console.log(
      `Generated rehearsal evidence at ${args.out} (digest=${report.evidenceDigest}, deployRecoveryClean=${deployCrossCheck.reconciliationClean})`,
    );
    return;
  }

  if (args.command === 'check') {
    let existing;
    try {
      existing = readFileSync(args.file, 'utf8');
    } catch {
      console.error(`FAIL: missing rehearsal evidence file at ${args.file}`);
      process.exit(1);
    }
    if (existing.replace(/\r\n/g, '\n') !== canonical) {
      console.error(
        `FAIL: rehearsal evidence at ${args.file} drifted from canonical output (expected digest ${report.evidenceDigest}).`,
      );
      process.exit(1);
    }
    console.log(
      `OK: all ${report.passedScenarios}/${report.totalScenarios} destructive rehearsals passed and match ${args.file} (digest=${report.evidenceDigest}, deployRecoveryClean=${deployCrossCheck.reconciliationClean}).`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
