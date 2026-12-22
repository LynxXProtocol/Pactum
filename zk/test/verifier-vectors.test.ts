import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DOCUMENTED_CODES,
  fixtureBoundRoot,
  fixtureLeafHash,
  rebuildBase,
  runAll,
  runVector,
  type VectorFixture,
} from '../src/snapshot/vector-harness.ts';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = join(
  packageRoot,
  '..',
  'docs',
  'payment-pacts',
  'fixtures',
  'verifier-vectors.json',
);

const fixture: VectorFixture = JSON.parse(readFileSync(fixturePath, 'utf8'));

describe('Verifier conformance vectors (#387)', () => {
  it('committed snapshot roots are reproducible from the committed entries', () => {
    const tree = rebuildBase(fixture);
    assert.equal(tree.evidence.merkleRoot, fixture.snapshot.merkleRoot);
    assert.equal(tree.evidence.boundRoot, fixture.snapshot.boundRoot);
    assert.equal(tree.evidence.evidenceHash, fixture.snapshot.evidenceHash);
    assert.equal(fixtureBoundRoot(fixture), fixture.snapshot.boundRoot);
    assert.equal(fixtureLeafHash(fixture), fixture.proof.leafHash);
  });

  it('every vector produces the outcome the guide documents', () => {
    const outcomes = runAll(fixture);
    const failures = outcomes.filter((outcome) => !outcome.ok);
    assert.deepEqual(
      failures.map((f) => `${f.id}: expected ${f.expect}, got ${f.actual} (${f.reason})`),
      [],
    );
    assert.equal(outcomes.length, fixture.vectors.length);
  });

  it('the fixture exercises every rejection code the guide documents', () => {
    const covered = new Set(fixture.vectors.map((vector) => vector.expect));
    const missing = DOCUMENTED_CODES.filter((code) => !covered.has(code));
    assert.deepEqual(missing, [], `no vector produces: ${missing.join(', ')}`);
    assert.ok(covered.has('valid'), 'no vector covers the accepted case');
  });

  it('each negative vector changes exactly one thing about the base request', () => {
    const base = runVector(fixture, {
      id: 'probe-base',
      why: 'baseline',
      expect: 'valid',
      mutate: { kind: 'none' },
    });
    assert.equal(base.actual, 'valid', base.reason);

    for (const vector of fixture.vectors) {
      const outcome = runVector(fixture, vector);
      if (vector.mutate.kind === 'none' && (vector.submissions ?? 1) === 1) {
        assert.equal(outcome.actual, 'valid', `${vector.id} should be the untouched base`);
      } else {
        assert.notEqual(
          outcome.actual,
          'valid',
          `${vector.id} was expected to be rejected but verified`,
        );
      }
    }
  });

  it('rejects a submission count that would skip verification entirely', () => {
    for (const submissions of [0, -1, 1.5, Number.NaN]) {
      assert.throws(
        () =>
          runVector(fixture, {
            id: 'probe-submissions',
            why: 'submission count that never runs the verifier',
            expect: 'valid',
            mutate: { kind: 'none' },
            submissions,
          }),
        /expected a positive integer/,
        `submissions=${submissions} should be rejected`,
      );
    }
  });

  it('the committed fixture matches what the generator writes (no doc drift)', () => {
    // --check exits non-zero when the committed file differs from a fresh build, which
    // is what stops the guide from documenting vectors the code no longer produces.
    execFileSync(process.execPath, ['scripts/build-verifier-vectors.mjs', '--check'], {
      cwd: packageRoot,
      stdio: 'pipe',
    });
  });
});
