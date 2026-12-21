import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as snarkjs from 'snarkjs';
import { buildPoseidonHash } from '../src/tree.ts';
import {
  BN254_SCALAR, holderCircuitInputV2, holderCommitmentV2, holderLeafV2,
  verifyHolderThresholdV2, type HolderWitnessV2,
} from '../src/holder-threshold-v2.ts';

const dir = process.env.HOLDER_V2_ARTIFACT_DIR;
if (!dir) throw new Error('Set HOLDER_V2_ARTIFACT_DIR to the local test artifact directory');
const fixtureWasm = join(dir, 'holder_threshold_v2_fixture_js/holder_threshold_v2_fixture.wasm');
const productionWasm = join(dir, 'holder_threshold_v2_js/holder_threshold_v2.wasm');

async function fixture(): Promise<HolderWitnessV2> {
  const hash = await buildPoseidonHash();
  const holderCommitment = holderCommitmentV2(hash, 123n, 456n);
  const leaf = holderLeafV2(hash, {
    holderCommitment, fulfilledCount: 12, breachedCount: 1, snapshotVersion: 7,
  });
  const other = holderLeafV2(hash, {
    holderCommitment: holderCommitmentV2(hash, 789n, 321n),
    fulfilledCount: 2, breachedCount: 3, snapshotVersion: 7,
  });
  const parent = hash([leaf, other]);
  const emptyParent = hash([0n, 0n]);
  const root = hash([parent, emptyParent]);
  return {
    holderSecret: 123n, salt: 456n, holderCommitment, root, snapshotVersion: 7,
    fulfilledCount: 12, breachedCount: 1, minFulfilled: 12, maxBreached: 1,
    contextId: 123456n, pathElements: [other, emptyParent], pathIndices: [0, 0],
  };
}

function raw(w: HolderWitnessV2): Record<string, string | string[]> {
  return {
    root: String(w.root), snapshotVersion: String(w.snapshotVersion),
    holderCommitment: String(w.holderCommitment), minFulfilled: String(w.minFulfilled),
    maxBreached: String(w.maxBreached), contextId: String(w.contextId),
    holderSecret: String(w.holderSecret), salt: String(w.salt),
    fulfilledCount: String(w.fulfilledCount), breachedCount: String(w.breachedCount),
    pathElements: w.pathElements.map(String), pathIndices: w.pathIndices.map(String),
  };
}

async function witness(input: object, wasm = fixtureWasm) {
  await snarkjs.wtns.calculate(input, wasm, { type: 'mem' });
}

after(async () => {
  await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
});

describe('holder threshold v2 circuit', () => {
  it('constrains membership, ranges, holder and both thresholds against hostile witnesses', async () => {
    const w = await fixture();
    await witness(raw(w));
    const mutations: Record<string, unknown>[] = [
      { fulfilledCount: '13' }, { breachedCount: '0' }, { holderSecret: '124' },
      { salt: '457' }, { holderCommitment: '1' }, { root: String(w.root + 1n) },
      { snapshotVersion: '8' }, { snapshotVersion: '0' },
      { minFulfilled: '13' }, { maxBreached: '0' },
      { fulfilledCount: String(2n ** 32n) }, { maxBreached: String(2n ** 32n) },
      { fulfilledCount: String(BN254_SCALAR - 1n) },
      { pathIndices: ['2', '0'] }, { pathIndices: ['1', '0'] },
      { pathElements: ['1', '2'] }, { holderSecret: '0' }, { salt: '0' },
    ];
    for (const mutation of mutations) {
      await assert.rejects(() => witness({ ...raw(w), ...mutation }), JSON.stringify(mutation));
    }
  });

  it('also exercises the depth-16 production circuit', async () => {
    const w = await fixture();
    const hash = await buildPoseidonHash();
    let empty = 0n;
    for (let level = 0; level < 16; level++) {
      if (level >= 2) {
        w.pathElements.push(empty);
        w.pathIndices.push(0);
        w.root = hash([w.root, empty]);
      }
      empty = hash([empty, empty]);
    }
    await witness(holderCircuitInputV2(w), productionWasm);
  });

  it('verifies a real Groth16 proof, binds policy and consumes replay state atomically', async () => {
    const w = await fixture();
    const { proof, publicSignals } = await snarkjs.groth16.fullProve(
      raw(w), fixtureWasm, join(dir, 'dev_fixture.zkey'),
    );
    const verificationKey = JSON.parse(readFileSync(join(dir, 'dev_vkey.json'), 'utf8'));
    const used = new Set<string>();
    const policy = {
      root: w.root, snapshotVersion: w.snapshotVersion, holderCommitment: w.holderCommitment,
      minFulfilled: w.minFulfilled, maxBreached: w.maxBreached, contextId: w.contextId,
      verificationKey,
      consumeNullifier: async (context: bigint, nullifier: bigint) => {
        const key = `${context}:${nullifier}`;
        if (used.has(key)) return false;
        used.add(key);
        return true;
      },
    };
    const submission = { proof, publicSignals };
    for (const change of [
      { root: w.root + 1n }, { snapshotVersion: 8 }, { holderCommitment: 1n },
      { minFulfilled: 11 }, { maxBreached: 2 }, { contextId: 9n },
    ]) {
      assert.equal((await verifyHolderThresholdV2(submission, { ...policy, ...change })).valid, false);
    }
    const changedContext = [...publicSignals];
    changedContext[6] = '9';
    assert.equal((await verifyHolderThresholdV2(
      { proof, publicSignals: changedContext }, { ...policy, contextId: 9n },
    )).valid, false);
    const changedThreshold = [...publicSignals];
    changedThreshold[4] = '11';
    assert.equal((await verifyHolderThresholdV2(
      { proof, publicSignals: changedThreshold }, { ...policy, minFulfilled: 11 },
    )).valid, false);
    const altered = [...publicSignals];
    altered[0] = String((BigInt(altered[0]) + 1n) % BN254_SCALAR);
    assert.equal((await verifyHolderThresholdV2({ proof, publicSignals: altered }, policy)).valid, false);
    assert.equal((await verifyHolderThresholdV2({ proof: {}, publicSignals }, policy)).valid, false);
    assert.equal((await verifyHolderThresholdV2({ proof, publicSignals: [...publicSignals, '0'] }, policy)).valid, false);
    const results = await Promise.all([
      verifyHolderThresholdV2(submission, policy), verifyHolderThresholdV2(submission, policy),
    ]);
    assert.equal(results.filter((r) => r.valid).length, 1);
    assert.equal(results.filter((r) => !r.valid && r.reason === 'Replay rejected').length, 1);
    const unavailable = await verifyHolderThresholdV2(submission, {
      ...policy, consumeNullifier: async () => { throw new Error('store unavailable'); },
    });
    assert.equal(unavailable.valid, false);
  });
});
