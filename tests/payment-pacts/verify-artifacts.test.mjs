import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ArtifactError,
  DEFAULT_ARTIFACT_PATH,
  DEFAULT_EVIDENCE_PATH,
  REPO_ROOT,
  runArtifactVerification,
  verifyEvidenceFile,
} from './verify-artifacts.mjs';
import {
  HarnessConfigError,
  assertConservation,
  assertNoSecretMaterial,
  evaluateConservation,
} from './local-host-provider.mjs';

const SCRIPT = fileURLToPath(new URL('./verify-artifacts.mjs', import.meta.url));

function copyArtifact(mutator) {
  const artifact = JSON.parse(fs.readFileSync(DEFAULT_ARTIFACT_PATH, 'utf8'));
  mutator(artifact);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pact051-artifact-'));
  const file = path.join(dir, 'artifact.json');
  fs.writeFileSync(file, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  return { file, dir };
}

describe('PACT-051 authorization and conservation against pinned artifacts', () => {
  it('reproduces committed evidence deterministically and verifies all roles', () => {
    const first = runArtifactVerification();
    const second = runArtifactVerification();
    assert.deepEqual(first, second);
    assert.equal(first.schemaVersion, 'pact-051.v1');
    assert.equal(first.summary.allPassed, true);
    assert.equal(first.summary.allConserved, true);
    assert.equal(first.summary.totalScenarios, 5);
    assert.equal(first.summary.passedScenarios, 5);
    assert.ok(first.summary.totalSteps >= 70);
    assert.ok(first.summary.acceptedSteps > 0);
    assert.ok(first.summary.rejectedSteps > 0);
    assert.deepEqual(first.summary.rolesExercised, [
      'admin',
      'buyer',
      'escrow',
      'outsider',
      'resolver',
      'seller',
    ]);
    assert.equal(first.artifactHashes.contracts.registry.contractId.startsWith('C'), true);
    assert.equal(first.artifactHashes.contracts.registry.codeHashStatus, 'pending-pact-045');
    assert.match(first.artifactHashes.contracts.registry.abiFileSha256, /^[0-9a-f]{64}$/);
    assert.match(first.artifactHashes.fixtures.dataSha256, /^[0-9a-f]{64}$/);
    assert.match(first.evidenceDigest, /^[0-9a-f]{64}$/);

    const committed = verifyEvidenceFile({ filePath: DEFAULT_EVIDENCE_PATH });
    assert.deepEqual(committed, first);
  });

  it('records before/after state, balances, and digests for every transition', () => {
    const report = runArtifactVerification();
    for (const scenario of report.scenarios) {
      assert.equal(scenario.passed, true, scenario.scenarioId);
      for (const transition of scenario.transitions) {
        assert.ok(transition.stateBefore, `${scenario.scenarioId}#${transition.index} stateBefore`);
        assert.ok(transition.stateAfter, `${scenario.scenarioId}#${transition.index} stateAfter`);
        assert.ok(transition.balancesBefore, `${scenario.scenarioId}#${transition.index} balancesBefore`);
        assert.ok(transition.balancesAfter, `${scenario.scenarioId}#${transition.index} balancesAfter`);
        assert.match(transition.evidenceDigest, /^[0-9a-f]{64}$/);
        assert.equal(transition.conservation, true);
        assert.equal(transition.matchesExpectation, true);
        if (transition.outcome === 'rejected') {
          assert.equal(transition.atomic, true);
          assert.equal(transition.error.name.length > 0, true);
        }
      }
    }
  });

  it('covers authorization failures for buyer, seller, resolver, admin, outsider, and escrow roles', () => {
    const report = runArtifactVerification();
    const allTransitions = report.scenarios.flatMap((s) => s.transitions);
    const has = (predicate) => allTransitions.some(predicate);

    assert.equal(
      has(
        (t) =>
          t.method === 'attest' &&
          t.actorRole === 'resolver' &&
          t.outcome === 'rejected' &&
          t.error.name === 'Unauthorized',
      ),
      true,
    );
    assert.equal(
      has(
        (t) =>
          t.method === 'resolve_dispute' &&
          t.actorRole === 'buyer' &&
          t.outcome === 'rejected' &&
          t.error.name === 'NotArbitrator',
      ),
      true,
    );
    assert.equal(
      has(
        (t) =>
          t.method === 'mark_funded' &&
          t.actorRole === 'outsider' &&
          t.outcome === 'rejected' &&
          t.error.name === 'BindingMismatch',
      ),
      true,
    );
    assert.equal(
      has(
        (t) =>
          t.method === 'release' &&
          t.actorRole === 'seller' &&
          t.outcome === 'rejected' &&
          t.error.name === 'AuthRequired',
      ),
      true,
    );
    assert.equal(
      has(
        (t) =>
          t.method === 'split' &&
          t.actorRole === 'resolver' &&
          t.outcome === 'rejected' &&
          t.error.name === 'InvalidSplit',
      ),
      true,
    );
    assert.equal(
      has(
        (t) =>
          t.method === 'bind_escrow_v2' &&
          t.actorRole !== 'admin' &&
          t.outcome === 'rejected' &&
          t.error.name === 'AuthRequired',
      ),
      true,
    );
  });

  it('fails closed on artifact hash drift and interface mismatch', () => {
    const cases = [
      {
        label: 'ABI file hash mismatch',
        mutate(artifact) {
          artifact.pinnedContracts.registry.abiFileSha256 = '0'.repeat(64);
        },
        code: 'ARTIFACT_HASH_MISMATCH',
      },
      {
        label: 'contract ID mismatch with testnet manifest',
        mutate(artifact) {
          artifact.pinnedContracts.registry.contractId =
            'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
        },
        code: 'CONTRACT_ID_MISMATCH',
      },
      {
        label: 'fixture data hash mismatch',
        mutate(artifact) {
          artifact.fixtures.dataSha256 = 'f'.repeat(64);
        },
        code: 'ARTIFACT_HASH_MISMATCH',
      },
    ];

    for (const testCase of cases) {
      const { file, dir } = copyArtifact(testCase.mutate);
      try {
        assert.throws(
          () => runArtifactVerification({ artifactPath: file }),
          (error) => error instanceof ArtifactError && error.code === testCase.code,
          testCase.label,
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('fails closed on conservation violations and secret material', () => {
    assert.equal(
      evaluateConservation({
        credited: '100',
        released: '60',
        refunded: '20',
        fees: '10',
        remaining: '20',
      }).conserved,
      false,
    );
    assert.equal(
      evaluateConservation({
        credited: '100',
        released: '60',
        refunded: '20',
        fees: '10',
        remaining: '10',
      }).conserved,
      true,
    );
    assert.throws(
      () =>
        assertConservation({
          credited: '25000000',
          released: '25000000',
          refunded: '1',
          fees: '0',
          remaining: '0',
        }),
      (error) =>
        error instanceof HarnessConfigError && error.code === 'CONSERVATION_VIOLATION',
    );

    assert.throws(
      () => assertNoSecretMaterial({ note: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }),
      (error) => error instanceof HarnessConfigError && error.code === 'SECRET_MATERIAL_DETECTED',
    );
    assert.throws(
      () => assertNoSecretMaterial({ privateKey: 'not-allowed' }),
      (error) => error instanceof HarnessConfigError && error.code === 'SECRET_MATERIAL_DETECTED',
    );

    const evidenceText = fs.readFileSync(DEFAULT_EVIDENCE_PATH, 'utf8');
    assert.equal(/S[A-Z2-7]{55}/.test(evidenceText), false);
    assert.equal(/"(secret|seed|privateKey|private_key|mnemonic|password|token)"/i.test(evidenceText), false);
  });

  it('returns deterministic CLI exit codes for run, usage, and evidence drift', () => {
    const okRun = spawnSync(process.execPath, [SCRIPT, 'run', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(okRun.status, 0, okRun.stderr);
    const parsed = JSON.parse(okRun.stdout);
    assert.equal(parsed.summary.allPassed, true);

    const badUsage = spawnSync(process.execPath, [SCRIPT, 'bogus'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(badUsage.status, 2);

    const missingEvidence = path.join(os.tmpdir(), `pact051-missing-${process.pid}.json`);
    const missing = spawnSync(process.execPath, [SCRIPT, 'check', '--file', missingEvidence], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /EVIDENCE_MISSING/);
  });
});
