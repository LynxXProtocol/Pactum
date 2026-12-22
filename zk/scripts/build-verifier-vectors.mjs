#!/usr/bin/env node
//
// Writes docs/payment-pacts/fixtures/verifier-vectors.json (Issue #387).
//
// The vectors are the executable half of the verifier integration guide: each one is a
// mutation of a single base request that must produce the rejection code the guide
// documents. Everything here is deterministic (no clock, no randomness), so the file
// can be committed and diffed. Regenerate with `npm run build:vectors` in zk/ after any
// change to the verifier, the binder, or the vector list.
//
// Usage: node scripts/build-verifier-vectors.mjs [--check]
//   --check  exit 1 if the committed fixture differs from what this script would write
//            (used by test/verifier-vectors.test.ts so the guide cannot drift).

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildReproducibleSnapshot, computeLeafHash, sha256Hex } from '../src/snapshot/binder.ts';
import { VECTOR_SCHEMA, runAll } from '../src/snapshot/vector-harness.ts';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(packageRoot, '..');
const outputPath = join(repoRoot, 'docs', 'payment-pacts', 'fixtures', 'verifier-vectors.json');

// One snapshot, one holder, one proof — every vector edits exactly one thing about it.
const HOLDER_ALICE = 'GALICEPRIMARYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HOLDER_BOB = 'GBOBPRIMARYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HOLDER_CAROL = 'GCAROLPRIMARYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const DOMAIN = {
  networkId: 'stellar-testnet',
  registryId: 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E',
  schemaVersion: 1,
  epoch: 42,
  eligibilityDefinitionHash: sha256Hex('pact-005.v1:min3:distinct2:cap2'),
};

const ENTRIES = [
  { holderAddress: HOLDER_BOB, stateCommitment: sha256Hex('bob:eligible:v1') },
  { holderAddress: HOLDER_ALICE, stateCommitment: sha256Hex('alice:eligible:v1') },
  { holderAddress: HOLDER_CAROL, stateCommitment: sha256Hex('carol:eligible:v1') },
];

const VERSION = 2;
const tree = buildReproducibleSnapshot(DOMAIN, VERSION, ENTRIES);
const aliceCommitment = sha256Hex('alice:eligible:v1');
const alicePath = tree.getProofPath(HOLDER_ALICE);
if (!alicePath) throw new Error('base fixture is missing an inclusion path for the claiming holder');

const fixture = {
  schema: VECTOR_SCHEMA,
  description:
    'Verifier conformance vectors for the authenticated reputation snapshot layer, ' +
    'replayed by zk/src/snapshot/vector-harness.ts. Each vector mutates one field of the ' +
    'base request and must produce the rejection code named in `expect`.',
  entries: ENTRIES,
  domain: DOMAIN,
  snapshot: {
    version: VERSION,
    domain: DOMAIN,
    merkleRoot: tree.evidence.merkleRoot,
    boundRoot: tree.evidence.boundRoot,
    evidenceHash: tree.evidence.evidenceHash,
    publishedLedger: 1000,
    expiresAtLedger: 1100,
    revoked: false,
    rootAuthority: 'GBDV7QJ5ZQ5VQZQ5VQZQ5VQZQ5VQZQ5VQZQ5VQZQ5VQZQ5VQZQ5VQZQ',
  },
  policy: {
    currentLedger: 1050,
    minAcceptedVersion: 2,
    maxSnapshotAgeLedgers: 100,
  },
  proof: {
    snapshotVersion: VERSION,
    claimedBoundRoot: tree.evidence.boundRoot,
    holderAddress: HOLDER_ALICE,
    stateCommitment: aliceCommitment,
    leafHash: computeLeafHash(HOLDER_ALICE, aliceCommitment),
    merklePath: [...alicePath],
    claimNullifier: 'nullifier-alice-001',
  },
  vectors: [
    {
      id: 'VEC-SNAP-001',
      why: 'A holder with a real inclusion path against the anchored root is accepted.',
      expect: 'valid',
      mutate: { kind: 'none' },
    },
    {
      id: 'VEC-SNAP-002',
      why: 'A proof whose leaf hash does not commit to the claimed holder is rejected.',
      expect: 'WRONG_HOLDER',
      mutate: { kind: 'tamperLeafHash' },
    },
    {
      id: 'VEC-SNAP-003',
      why: 'A proof re-pointed at a root the verifier did not authenticate is rejected.',
      expect: 'WRONG_ROOT',
      mutate: { kind: 'wrongClaimedBoundRoot' },
    },
    {
      id: 'VEC-SNAP-004',
      why: "A valid path belonging to another holder (hostile witness) is rejected.",
      expect: 'HOSTILE_WITNESS',
      mutate: { kind: 'substituteMerklePath', holder: HOLDER_CAROL },
    },
    {
      id: 'VEC-SNAP-005',
      why: 'A revoked snapshot version stops verifying immediately, even inside its window.',
      expect: 'SNAPSHOT_REVOKED',
      mutate: { kind: 'revokeSnapshot' },
    },
    {
      id: 'VEC-SNAP-006',
      why: 'A version below the verifier floor is rejected even though the proof is valid.',
      expect: 'STALE_VERSION',
      mutate: { kind: 'raiseMinAcceptedVersion', minAcceptedVersion: 3 },
    },
    {
      id: 'VEC-SNAP-007',
      why: 'A snapshot past its expiry ledger is rejected.',
      expect: 'SNAPSHOT_EXPIRED',
      mutate: { kind: 'advanceLedger', currentLedger: 1200 },
    },
    {
      id: 'VEC-SNAP-008',
      why: 'The same snapshot root presented under another network does not verify.',
      expect: 'DOMAIN_MISMATCH',
      mutate: { kind: 'switchNetwork', networkId: 'stellar-mainnet' },
    },
    {
      id: 'VEC-SNAP-009',
      why: 'A version the verifier has no anchored snapshot for is rejected, not assumed fresh.',
      expect: 'UNKNOWN_SNAPSHOT',
      mutate: { kind: 'detachSnapshot' },
    },
    {
      id: 'VEC-SNAP-010',
      why: 'A structurally invalid proof is rejected before any hashing is attempted.',
      expect: 'MALFORMED_PROOF',
      mutate: { kind: 'malformedNullifier' },
    },
    {
      id: 'VEC-SNAP-011',
      why: 'An oversized nullifier is rejected on payload size, before any hashing.',
      expect: 'RESOURCE_LIMIT_EXCEEDED',
      mutate: { kind: 'padNullifier', length: 9000 },
    },
    {
      id: 'VEC-SNAP-012',
      why: 'A Merkle path deeper than the verifier accepts is rejected on depth alone.',
      expect: 'RESOURCE_LIMIT_EXCEEDED',
      mutate: { kind: 'oversizedMerklePath', depth: 40 },
    },
    {
      id: 'VEC-SNAP-013',
      why: 'Resubmitting the same proof consumes the nullifier and is rejected as a replay.',
      expect: 'REPLAY_DETECTED',
      mutate: { kind: 'none' },
      submissions: 2,
    },
  ],
};

// Replay before writing: a fixture committed with a vector that does not do what it
// claims is worse than no fixture, so the generator refuses to write one.
const outcomes = runAll(fixture);
const failures = outcomes.filter((o) => !o.ok);
if (failures.length > 0) {
  for (const failure of failures) {
    console.error(
      `${failure.id}: expected ${failure.expect}, got ${failure.actual} — ${failure.reason}`,
    );
  }
  process.exit(1);
}

const serialized = `${JSON.stringify(fixture, null, 2)}\n`;
const check = process.argv.includes('--check');

if (check) {
  let committed = '';
  try {
    committed = readFileSync(outputPath, 'utf8');
  } catch {
    console.error(`Missing ${outputPath} — run \`npm run build:vectors\`.`);
    process.exit(1);
  }
  if (committed !== serialized) {
    console.error(
      `${outputPath} is out of date — run \`npm run build:vectors\` and commit the result.`,
    );
    process.exit(1);
  }
  console.log(`${outputPath} is up to date (${fixture.vectors.length} vectors).`);
  process.exit(0);
}

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, serialized);
console.log(`Wrote ${outputPath}`);
console.log(`  merkleRoot  ${fixture.snapshot.merkleRoot}`);
console.log(`  boundRoot   ${fixture.snapshot.boundRoot}`);
console.log(`  evidenceHash ${fixture.snapshot.evidenceHash}`);
console.log(`  ${fixture.vectors.length} vectors, all replaying to their expected outcome.`);
