import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReproducibleSnapshot,
  computeBoundRoot,
  computeLeafHash,
  sha256Hex,
} from './binder.ts';
import { SnapshotClaimVerifier } from './verifier.ts';
import {
  MAX_MERKLE_DEPTH,
  type AuthenticatedSnapshot,
  type FreshnessPolicy,
  type SnapshotClaimProof,
  type SnapshotDomainBinding,
} from './types.ts';

const HOLDER_ALICE = 'GALICEPRIMARYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HOLDER_BOB = 'GBOBPRIMARYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HOLDER_CAROL = 'GCAROLPRIMARYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const AUTHORITY = 'GAUTHORITYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const DOMAIN: SnapshotDomainBinding = {
  networkId: 'stellar-testnet',
  registryId: 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E',
  schemaVersion: 1,
  epoch: 42,
  eligibilityDefinitionHash: sha256Hex('pact-005.v1:min3:distinct2:cap2'),
};

const POLICY: FreshnessPolicy = {
  currentLedger: 1_050,
  minAcceptedVersion: 2,
  maxSnapshotAgeLedgers: 100,
};

function buildFixture() {
  const entries = [
    { holderAddress: HOLDER_BOB, stateCommitment: sha256Hex('bob:eligible:v1') },
    { holderAddress: HOLDER_ALICE, stateCommitment: sha256Hex('alice:eligible:v1') },
    { holderAddress: HOLDER_CAROL, stateCommitment: sha256Hex('carol:eligible:v1') },
  ];
  const tree = buildReproducibleSnapshot(DOMAIN, 2, entries);
  const snapshot: AuthenticatedSnapshot = {
    version: 2,
    domain: DOMAIN,
    merkleRoot: tree.evidence.merkleRoot,
    boundRoot: tree.evidence.boundRoot,
    evidenceHash: tree.evidence.evidenceHash,
    publishedLedger: 1_000,
    expiresAtLedger: 1_100,
    revoked: false,
    rootAuthority: AUTHORITY,
  };
  const aliceCommitment = sha256Hex('alice:eligible:v1');
  const aliceProof: SnapshotClaimProof = {
    snapshotVersion: 2,
    claimedBoundRoot: snapshot.boundRoot,
    holderAddress: HOLDER_ALICE,
    stateCommitment: aliceCommitment,
    leafHash: computeLeafHash(HOLDER_ALICE, aliceCommitment),
    merklePath: tree.getProofPath(HOLDER_ALICE)!,
    claimNullifier: 'nullifier-alice-001',
  };
  return { entries, tree, snapshot, aliceProof };
}

describe('Authenticated Versioned Reputation Snapshots — Adversarial & Invariant Tests (#517)', () => {
  it('produces reproducible merkleRoot, boundRoot, and evidenceHash independent of input order', () => {
    const { entries, tree } = buildFixture();
    const reversed = buildReproducibleSnapshot(DOMAIN, 2, [...entries].reverse());
    assert.equal(tree.evidence.merkleRoot, reversed.evidence.merkleRoot);
    assert.equal(tree.evidence.boundRoot, reversed.evidence.boundRoot);
    assert.equal(tree.evidence.evidenceHash, reversed.evidence.evidenceHash);
  });

  it('verifies a valid claim proof and rejects replay with the same nullifier', () => {
    const { snapshot, aliceProof } = buildFixture();
    const verifier = new SnapshotClaimVerifier();

    const first = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot,
      policy: POLICY,
      proof: aliceProof,
    });
    assert.equal(first.valid, true);

    const replay = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot,
      policy: POLICY,
      proof: aliceProof,
    });
    assert.equal(replay.valid, false);
    if (!replay.valid) assert.equal(replay.code, 'REPLAY_DETECTED');
  });

  it('rejects hostile witness (tampered Merkle sibling)', () => {
    const { snapshot, aliceProof } = buildFixture();
    const verifier = new SnapshotClaimVerifier();

    const hostileProof: SnapshotClaimProof = {
      ...aliceProof,
      merklePath: [
        { ...aliceProof.merklePath[0], hash: 'f'.repeat(64) },
        ...aliceProof.merklePath.slice(1),
      ],
    };
    const res = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot,
      policy: POLICY,
      proof: hostileProof,
    });
    assert.equal(res.valid, false);
    if (!res.valid) assert.equal(res.code, 'HOSTILE_WITNESS');
  });

  it('rejects wrong root and cross-domain replay (network, registry, schema, epoch, eligibility)', () => {
    const { snapshot, aliceProof } = buildFixture();
    const verifier = new SnapshotClaimVerifier();

    // Wrong claimed bound root
    const wrongRoot = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot,
      policy: POLICY,
      proof: { ...aliceProof, claimedBoundRoot: '0'.repeat(64) },
    });
    assert.equal(wrongRoot.valid, false);
    if (!wrongRoot.valid) assert.equal(wrongRoot.code, 'WRONG_ROOT');

    // Cross-domain: verifier expects mainnet while snapshot is testnet
    const wrongDomain = verifier.verify({
      expectedDomain: { ...DOMAIN, networkId: 'stellar-mainnet' },
      snapshot,
      policy: POLICY,
      proof: aliceProof,
    });
    assert.equal(wrongDomain.valid, false);
    if (!wrongDomain.valid) assert.equal(wrongDomain.code, 'DOMAIN_MISMATCH');

    // Changing eligibility definition changes boundRoot
    const otherBoundRoot = computeBoundRoot(
      { ...DOMAIN, eligibilityDefinitionHash: sha256Hex('different-eligibility') },
      snapshot.merkleRoot,
    );
    assert.notEqual(otherBoundRoot, snapshot.boundRoot);
  });

  it('rejects stale versions, expired snapshots, and revoked snapshots', () => {
    const { snapshot, aliceProof } = buildFixture();
    const verifier = new SnapshotClaimVerifier();

    const staleVersion = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot,
      policy: { ...POLICY, minAcceptedVersion: 3 },
      proof: aliceProof,
    });
    assert.equal(staleVersion.valid, false);
    if (!staleVersion.valid) assert.equal(staleVersion.code, 'STALE_VERSION');

    const expired = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot,
      policy: { ...POLICY, currentLedger: 1_101 },
      proof: aliceProof,
    });
    assert.equal(expired.valid, false);
    if (!expired.valid) assert.equal(expired.code, 'SNAPSHOT_EXPIRED');

    const revoked = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot: { ...snapshot, revoked: true },
      policy: POLICY,
      proof: aliceProof,
    });
    assert.equal(revoked.valid, false);
    if (!revoked.valid) assert.equal(revoked.code, 'SNAPSHOT_REVOKED');
  });

  it('rejects wrong holder (witness substitution)', () => {
    const { snapshot, aliceProof } = buildFixture();
    const verifier = new SnapshotClaimVerifier();

    const substituted = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot,
      policy: POLICY,
      proof: { ...aliceProof, holderAddress: HOLDER_BOB },
    });
    assert.equal(substituted.valid, false);
    if (!substituted.valid) assert.equal(substituted.code, 'WRONG_HOLDER');
  });

  it('rejects malformed proofs and resource-limit violations', () => {
    const { snapshot, aliceProof } = buildFixture();
    const verifier = new SnapshotClaimVerifier();

    const malformed = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot,
      policy: POLICY,
      proof: { ...aliceProof, claimedBoundRoot: 'not-a-hex-digest' },
    });
    assert.equal(malformed.valid, false);
    if (!malformed.valid) assert.equal(malformed.code, 'MALFORMED_PROOF');

    const tooDeep = verifier.verify({
      expectedDomain: DOMAIN,
      snapshot,
      policy: POLICY,
      proof: {
        ...aliceProof,
        merklePath: Array.from({ length: MAX_MERKLE_DEPTH + 1 }, () => ({
          hash: 'a'.repeat(64),
          position: 'left' as const,
        })),
      },
    });
    assert.equal(tooDeep.valid, false);
    if (!tooDeep.valid) assert.equal(tooDeep.code, 'RESOURCE_LIMIT_EXCEEDED');
  });
});
