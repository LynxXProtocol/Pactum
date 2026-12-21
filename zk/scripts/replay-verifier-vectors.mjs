#!/usr/bin/env node
//
// Replays the verifier conformance vectors (Issue #387).
//
//   node scripts/replay-verifier-vectors.mjs [--fixture <path>] [--id VEC-SNAP-004]
//
// This is the command the integration guide tells a verifier to run: it feeds every
// documented positive and negative case through the same `SnapshotClaimVerifier` the
// backend uses and compares the outcome to the code the guide documents. Exit 0 means
// the vectors behave as documented; exit 1 means one of them did not, and prints which.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { runAll, rebuildBase } from '../src/snapshot/vector-harness.ts';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(packageRoot, '..');

const { values } = parseArgs({
  options: {
    fixture: { type: 'string' },
    id: { type: 'string' },
  },
});

const fixturePath =
  values.fixture ?? join(repoRoot, 'docs', 'payment-pacts', 'fixtures', 'verifier-vectors.json');

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));

// Fails loudly if the committed roots were not produced by the committed entries.
rebuildBase(fixture);

const outcomes = runAll(fixture).filter((o) => !values.id || o.id === values.id);

if (outcomes.length === 0) {
  console.error(`No vector matched ${values.id ?? ''} in ${fixturePath}`);
  process.exit(2);
}

let failures = 0;
for (const outcome of outcomes) {
  const status = outcome.ok ? 'ok  ' : 'FAIL';
  if (!outcome.ok) failures += 1;
  console.log(
    `${status} ${outcome.id}  expect=${outcome.expect}  actual=${outcome.actual}  ${outcome.reason}`,
  );
}

console.log(
  `\n${outcomes.length - failures}/${outcomes.length} vectors behaved as documented ` +
    `(${fixturePath}).`,
);
if (failures > 0) process.exit(1);
