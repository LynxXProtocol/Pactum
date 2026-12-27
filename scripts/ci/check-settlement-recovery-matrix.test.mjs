import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ERRORS_TS_REL,
  MATRIX_JSON_REL,
  MATRIX_MD_REL,
  diagnoseFailedTransaction,
  repoRootFromModule,
  validateSettlementRecoveryMatrix,
} from './check-settlement-recovery-matrix.mjs';

describe('settlement failure & recovery matrix verifier (PACT-050 / #369)', () => {
  it('passes 100% parity against packages/settlement/src/errors.ts and diagnoses all 5 failed-tx fixtures', () => {
    const result = validateSettlementRecoveryMatrix(repoRootFromModule());
    assert.equal(result.ok, true, `Unexpected errors: ${result.errors.join('; ')}`);
    assert.equal(result.codeCount, 90);
    assert.equal(result.diagnoses.length, 5);
    assert.ok(result.providerCases > 0, 'Expected explicit provider_intervention cases');
    assert.ok(result.resolverCases > 0, 'Expected explicit resolver_intervention cases');

    const byId = new Map(result.diagnoses.map((d) => [d.fixtureId, d]));
    assert.equal(byId.get('tx-fail-001')?.intervention, 'self_service');
    assert.equal(byId.get('tx-fail-002')?.intervention, 'issuer_intervention');
    assert.equal(byId.get('tx-fail-003')?.intervention, 'provider_intervention');
    assert.equal(byId.get('tx-fail-003')?.requiresProviderOrResolver, true);
    assert.equal(byId.get('tx-fail-004')?.intervention, 'self_service');
    assert.equal(byId.get('tx-fail-005')?.intervention, 'resolver_intervention');
    assert.equal(byId.get('tx-fail-005')?.requiresProviderOrResolver, true);
  });

  it('fails closed when a fixture contains an unknown settlement error code', () => {
    const matrix = JSON.parse(
      fs.readFileSync(path.join(repoRootFromModule(), MATRIX_JSON_REL), 'utf8'),
    );
    const bad = diagnoseFailedTransaction(
      { fixtureId: 'tx-unknown', observedError: { code: 'NOT_A_REAL_CODE' } },
      matrix,
    );
    assert.equal(bad.ok, false);
    assert.match(bad.error, /No recovery matrix entry found/);
  });

  it('detects missing error codes and secret-shaped leakage in isolated temp copies', () => {
    const root = repoRootFromModule();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pact-050-matrix-'));
    try {
      // Copy required files into temp root
      for (const rel of [ERRORS_TS_REL, MATRIX_JSON_REL, MATRIX_MD_REL]) {
        const dest = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(root, rel), dest);
      }
      // Copy referenced sourceModule placeholders and linked docs
      const matrix = JSON.parse(fs.readFileSync(path.join(tmp, MATRIX_JSON_REL), 'utf8'));
      for (const entry of matrix.entries) {
        const srcDest = path.join(tmp, entry.sourceModule);
        fs.mkdirSync(path.dirname(srcDest), { recursive: true });
        if (!fs.existsSync(srcDest)) fs.writeFileSync(srcDest, '// fixture\n');
      }
      for (const relDoc of [
        'docs/payment-pacts/support-lookup.md',
        'docs/payment-pacts/recovery-rehearsals.md',
      ]) {
        const dest = path.join(tmp, relDoc);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, '# stub\n');
      }

      // Drop one error code from JSON -> must fail parity
      const tampered = { ...matrix, entries: matrix.entries.slice(1) };
      fs.writeFileSync(path.join(tmp, MATRIX_JSON_REL), JSON.stringify(tampered, null, 2));
      const parityFailure = validateSettlementRecoveryMatrix(tmp);
      assert.equal(parityFailure.ok, false);
      assert.ok(
        parityFailure.errors.some((e) => e.includes('is missing from')),
        `Expected missing-code error, got: ${parityFailure.errors.join('; ')}`,
      );

      // Restore JSON, inject a fake Stellar secret seed into MD -> must fail secret hygiene
      fs.writeFileSync(path.join(tmp, MATRIX_JSON_REL), JSON.stringify(matrix, null, 2));
      const fakeSeed = `S${'A'.repeat(55)}`;
      fs.appendFileSync(path.join(tmp, MATRIX_MD_REL), `\nLeaked seed: ${fakeSeed}\n`);
      const secretFailure = validateSettlementRecoveryMatrix(tmp);
      assert.equal(secretFailure.ok, false);
      assert.ok(
        secretFailure.errors.some((e) => e.includes('Secret hygiene violation')),
        `Expected secret-hygiene error, got: ${secretFailure.errors.join('; ')}`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
