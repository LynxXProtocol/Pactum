import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveHolderCommitment,
  buildAuthenticatedSnapshot,
  proveHolderBoundReputationClaim,
  verifyHolderBoundReputationClaim,
  MAX_MERKLE_DEPTH,
} from '../src/holder-bound-claim.ts';

describe('Holder-Bound Private Reputation Claims (#516 / PACT-145)', () => {
  const aliceSecret = 'alice-private-holder-secret-2026';
  const aliceSalt = 'salt-alice-01';
  const bobSecret = 'bob-private-holder-secret-2026';
  const bobSalt = 'salt-bob-02';

  const aliceCommit = deriveHolderCommitment(aliceSecret, aliceSalt);
  const bobCommit = deriveHolderCommitment(bobSecret, bobSalt);

  const snapshot = buildAuthenticatedSnapshot(5, [
    { holderCommitment: aliceCommit, fulfilledCount: 12, breachedCount: 0, snapshotVersion: 5 },
    { holderCommitment: bobCommit, fulfilledCount: 2, breachedCount: 1, snapshotVersion: 5 },
  ]);

  it('verifies a valid holder-bound proof and rejects replay, wrong root, stale version, wrong holder, and depth overflow', () => {
    const challenge = 'verifier-nonce-2026-06-15';
    const proof = proveHolderBoundReputationClaim({
      snapshot,
      holderSecret: aliceSecret,
      salt: aliceSalt,
      minFulfilled: 10,
      maxBreached: 0,
      verifierChallenge: challenge,
    });

    const usedNullifiers = new Set<string>();
    const ok = verifyHolderBoundReputationClaim(proof, {
      trustedSnapshotRoot: snapshot.snapshotRoot,
      minAcceptedSnapshotVersion: 5,
      expectedChallenge: challenge,
      expectedMinFulfilled: 10,
      expectedMaxBreached: 0,
      usedNullifiers,
      expectedHolderCommitment: aliceCommit,
    });
    assert.equal(ok.valid, true);

    // Replay rejected
    const replay = verifyHolderBoundReputationClaim(proof, {
      trustedSnapshotRoot: snapshot.snapshotRoot,
      minAcceptedSnapshotVersion: 5,
      expectedChallenge: challenge,
      expectedMinFulfilled: 10,
      expectedMaxBreached: 0,
      usedNullifiers,
    });
    assert.equal(replay.valid, false);
    assert.match(replay.reason || '', /Replay/);

    // Wrong root rejected
    const wrongRoot = verifyHolderBoundReputationClaim(proof, {
      trustedSnapshotRoot: '0'.repeat(64),
      minAcceptedSnapshotVersion: 5,
      expectedChallenge: challenge,
      expectedMinFulfilled: 10,
      expectedMaxBreached: 0,
    });
    assert.equal(wrongRoot.valid, false);

    // Stale snapshot version rejected
    const stale = verifyHolderBoundReputationClaim(proof, {
      trustedSnapshotRoot: snapshot.snapshotRoot,
      minAcceptedSnapshotVersion: 6,
      expectedChallenge: challenge,
      expectedMinFulfilled: 10,
      expectedMaxBreached: 0,
    });
    assert.equal(stale.valid, false);
    assert.match(stale.reason || '', /Stale/);

    // Wrong holder rejected
    const wrongHolder = verifyHolderBoundReputationClaim(proof, {
      trustedSnapshotRoot: snapshot.snapshotRoot,
      minAcceptedSnapshotVersion: 5,
      expectedChallenge: challenge,
      expectedMinFulfilled: 10,
      expectedMaxBreached: 0,
      expectedHolderCommitment: bobCommit,
    });
    assert.equal(wrongHolder.valid, false);

    // Malformed / resource-limit Merkle depth rejected
    const deepProof = {
      ...proof,
      merkleProof: Array.from({ length: MAX_MERKLE_DEPTH + 1 }, () => ({
        position: 'left' as const,
        hash: 'a'.repeat(64),
      })),
    };
    const tooDeep = verifyHolderBoundReputationClaim(deepProof, {
      trustedSnapshotRoot: snapshot.snapshotRoot,
      minAcceptedSnapshotVersion: 5,
      expectedChallenge: challenge,
      expectedMinFulfilled: 10,
      expectedMaxBreached: 0,
    });
    assert.equal(tooDeep.valid, false);
    assert.match(tooDeep.reason || '', /depth limit/);
  });

  it('rejects hostile witnesses (threshold not met or impersonation without holderSecret)', () => {
    // Bob does not meet minFulfilled=10
    assert.throws(
      () =>
        proveHolderBoundReputationClaim({
          snapshot,
          holderSecret: bobSecret,
          salt: bobSalt,
          minFulfilled: 10,
          maxBreached: 0,
          verifierChallenge: 'challenge-hostile-1',
        }),
      /Threshold not satisfied/,
    );

    // Attacker without Alice's holderSecret cannot generate a valid proof for Alice
    assert.throws(
      () =>
        proveHolderBoundReputationClaim({
          snapshot,
          holderSecret: 'attacker-wrong-secret-0000',
          salt: aliceSalt,
          minFulfilled: 10,
          maxBreached: 0,
          verifierChallenge: 'challenge-impersonate-1',
        }),
      /Holder commitment not found/,
    );
  });
});

