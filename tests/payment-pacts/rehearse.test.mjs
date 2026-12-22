import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crossCheckDeployRecoveryModule, renderMarkdownTimeline } from './rehearse.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const EVIDENCE_PATH = resolve(__dirname, 'rehearsals/rehearsal-evidence.json');
const SETTLEMENT_MODULE_PATH = process.env.SETTLEMENT_MODULE_PATH
  ? resolve(process.env.SETTLEMENT_MODULE_PATH)
  : resolve(REPO_ROOT, 'packages/settlement/dist/index.mjs');

async function loadBuiltSettlementModule() {
  if (!existsSync(SETTLEMENT_MODULE_PATH)) {
    if (process.env.CI) {
      throw new Error(
        `Built @pactum/settlement bundle missing at ${SETTLEMENT_MODULE_PATH} in CI; run \`npm --workspace packages/settlement run build\` first.`,
      );
    }
    return null;
  }
  return import(pathToFileURL(SETTLEMENT_MODULE_PATH).href);
}

describe('Payment Pacts destructive rehearsal evidence & recovery cross-check (PACT-155 / #521)', () => {
  it('cross-checks deploy/payment-pacts/recovery.mjs cleanly', async () => {
    const res = await crossCheckDeployRecoveryModule();
    assert.equal(res.reconciliationClean, true);
    assert.equal(res.matchedCount, 2);
    assert.match(res.manifestSha256, /^[0-9a-f]{64}$/);
  });

  it('committed rehearsal-evidence.json satisfies all global invariants and renders incident markdown cleanly', () => {
    const raw = readFileSync(EVIDENCE_PATH, 'utf8');
    const report = JSON.parse(raw);

    assert.equal(report.schemaVersion, 'pact-155.v1');
    assert.equal(report.allPassed, true);
    assert.equal(report.totalScenarios, 5);
    assert.equal(report.passedScenarios, 5);
    assert.equal(report.maxConfirmedReleasesPerPact, 1);
    assert.equal(report.unaccountedUnsettledPacts, 0);
    assert.equal(
      report.globalInvariants.every((inv) => inv.passed === true),
      true,
    );

    const ids = report.scenarios.map((s) => s.scenarioId);
    assert.deepEqual(ids, [
      'killed_workers',
      'provider_outage',
      'lost_response',
      'restore',
      'resolver_absence',
    ]);

    // Secret hygiene check on raw committed JSON text
    assert.equal(/\bS[A-Z2-7]{55}\b/.test(raw), false);
    assert.equal(/\bwhsec_[A-Za-z0-9]{6,}\b/.test(raw), false);

    const markdown = renderMarkdownTimeline(report);
    assert.match(markdown, /Scenario: `killed_workers`/);
    assert.match(markdown, /Scenario: `provider_outage`/);
    assert.match(markdown, /Scenario: `lost_response`/);
    assert.match(markdown, /Scenario: `restore`/);
    assert.match(markdown, /Scenario: `resolver_absence`/);
  });

  it('executes all five built @pactum/settlement rehearsals deterministically and verifies negative invariant guards', async (t) => {
    const mod = await loadBuiltSettlementModule();
    if (!mod) {
      t.skip(
        `Built bundle not present locally at ${SETTLEMENT_MODULE_PATH}; set SETTLEMENT_MODULE_PATH or build @pactum/settlement.`,
      );
      return;
    }

    const first = await mod.runDestructiveRecoveryRehearsals();
    const second = await mod.runDestructiveRecoveryRehearsals();
    const committed = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));

    assert.equal(first.allPassed, true);
    assert.equal(first.totalScenarios, 5);
    assert.equal(first.passedScenarios, 5);
    assert.equal(first.maxConfirmedReleasesPerPact, 1);
    assert.equal(first.unaccountedUnsettledPacts, 0);
    assert.equal(first.evidenceDigest, second.evidenceDigest);
    assert.deepEqual(first, committed);

    // Individual scenario assertions
    const killed = await mod.runKilledWorkerRehearsal();
    assert.equal(killed.passed, true);
    assert.equal(killed.metrics.submitCalls, 1);
    assert.equal(killed.metrics.leaseAttempts, 2);

    const outage = await mod.runProviderOutageRehearsal();
    assert.equal(outage.passed, true);
    assert.equal(outage.unsettledAccountability.length, 1);

    const lost = await mod.runLostResponseRehearsal();
    assert.equal(lost.passed, true);
    assert.equal(lost.metrics.pactBBlockedFromDoublePay, true);

    const restored = await mod.runRestoreAndReconciliationRehearsal();
    assert.equal(restored.passed, true);
    assert.equal(restored.metrics.reconciliationClean, true);
    assert.equal(restored.metrics.strayDepositIsolated, true);

    const resolver = await mod.runResolverAbsenceRehearsal();
    assert.equal(resolver.passed, true);
    assert.equal(resolver.boundaryRejections.length, 5);

    // Negative invariant guards fail closed
    const doubleReleaseChecks = mod.verifyRehearsalInvariants([
      {
        ...killed,
        pacts: [{ ...killed.pacts[0], confirmedReleaseCount: 2 }],
      },
    ]);
    assert.equal(doubleReleaseChecks.find((c) => c.name === 'no_double_release')?.passed, false);

    const audit = mod.auditUnsettledPactAccountability(
      [
        {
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
        },
      ],
      [],
    );
    assert.equal(audit.allAccounted, false);
    assert.deepEqual(audit.unaccountedPactIds, ['pact-orphan-1']);

    // Secret hygiene fails closed
    assert.throws(() =>
      mod.assertNoSecretMaterialInReport({
        detail: 'leaked SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      }),
    );
    assert.throws(() =>
      mod.assertNoSecretMaterialInReport({
        detail: 'token whsec_1234567890abcdef',
      }),
    );
    assert.throws(() =>
      mod.assertNoSecretMaterialInReport({
        nested: { privateKey: 'not-allowed' },
      }),
    );
  });
});
