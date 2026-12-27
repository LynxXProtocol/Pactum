import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BN254_SCALAR, deriveHolderContextV2, holderCircuitInputV2, holderCommitmentV2, holderLeafV2,
  verifyHolderThresholdV2,
} from '../src/holder-threshold-v2.ts';
import { buildPoseidonHash } from '../src/tree.ts';

describe('holder threshold v2', () => {
  it('rejects invalid local witness values before proving', async () => {
    const hash = await buildPoseidonHash();
    const holder = holderCommitmentV2(hash, 123n, 456n);
    assert.notEqual(holder, holderCommitmentV2(hash, 124n, 456n));
    assert.throws(() => holderCommitmentV2(hash, 0n, 456n));
    assert.throws(() => holderCommitmentV2(hash, BN254_SCALAR, 456n));
    assert.throws(() => holderLeafV2(hash, {
      holderCommitment: holder, fulfilledCount: -1, breachedCount: 0, snapshotVersion: 1,
    }));
    assert.throws(() => holderCircuitInputV2({
      holderSecret: 123n, salt: 456n, holderCommitment: holder, root: 1n,
      fulfilledCount: 3, breachedCount: 0, snapshotVersion: 1,
      minFulfilled: 2, maxBreached: 0, contextId: 1n,
      pathElements: Array(16).fill(0n), pathIndices: Array(16).fill(2),
    }), /Merkle path/);
  });

  it('binds context to the network, registry, policy and session', async () => {
    const context = {
      network: 'testnet', registry: 'registry', eligibility: 'fulfilled-v1',
      sessionNonce: 'test-nonce-123', root: 1n, snapshotVersion: 7,
      minFulfilled: 10, maxBreached: 2,
    };
    const id = await deriveHolderContextV2(context);
    assert.equal(await deriveHolderContextV2(context), id);
    for (const change of [
      { network: 'other' }, { registry: 'other' }, { eligibility: 'other' },
      { sessionNonce: 'other' }, { root: 2n }, { snapshotVersion: 8 },
      { minFulfilled: 11 }, { maxBreached: 3 },
    ]) assert.notEqual(await deriveHolderContextV2({ ...context, ...change }), id);
  });

  it('rejects malformed submissions without consuming a nullifier', async () => {
    let consumed = false;
    const result = await verifyHolderThresholdV2({ proof: {}, publicSignals: [] }, {
      root: 1n, snapshotVersion: 1, holderCommitment: 2n, minFulfilled: 3,
      maxBreached: 0, contextId: 4n, verificationKey: {},
      consumeNullifier: async () => { consumed = true; return true; },
    });
    assert.equal(result.valid, false);
    assert.equal(consumed, false);
  });
});
