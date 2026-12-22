import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { performance } from 'node:perf_hooks';

import {
  CONSENT_DISCLOSURE_VERSION,
  LOCAL_PROVER_PROTOCOL,
  LocalProofError,
  buildArtifactManifest,
  runLocalProof,
} from '../src/localProver.ts';
import { buildSnapshot } from '../src/tree.ts';
import { LocalProofClient, type WorkerLike } from '../src/localProofClient.ts';
import { testEntries } from './helpers.ts';

const PILOT_MANIFEST_MAX_BYTES = 65_536;
const PILOT_WASM_MAX_BYTES = 16_777_216;
const PILOT_ZKEY_MAX_BYTES = 67_108_864;
const PILOT_STAGE_PREP_P95_MS = 50;

describe('ZK local prover workload & responsiveness budgets (PACT-140 / #464)', () => {
  const entries = testEntries();
  const prover = entries.find((entry) => entry.score === 950)!;
  const wasmBytes = new TextEncoder().encode('pactum-zk-wasm-budget-fixture-v1');
  const zkeyBytes = new TextEncoder().encode('pactum-zk-zkey-budget-fixture-v1');

  const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
    const digest = await crypto.webcrypto.subtle.digest('SHA-256', bytes);
    return Buffer.from(digest).toString('hex');
  };

  const fakeHash = (inputs: bigint[]) =>
    inputs.reduce(
      (acc, v, idx) =>
        (acc * 131n + v + BigInt(idx + 1)) %
        21888242871839275222246405745257275088548364400416034343698204186575808495617n,
      7n,
    );

  it('keeps local proof stage preparation and artifact payloads within pilot budgets', async () => {
    const manifest = buildArtifactManifest({
      circuitVersion: '1.0.0',
      wasm: {
        url: 'https://zk.pactum.test/trust_threshold.wasm',
        sha256: await sha256Hex(wasmBytes),
      },
      zkey: {
        url: 'https://zk.pactum.test/trust_threshold.zkey',
        sha256: await sha256Hex(zkeyBytes),
      },
    });
    const manifestBytes = Buffer.byteLength(JSON.stringify(manifest));
    assert.ok(manifestBytes <= PILOT_MANIFEST_MAX_BYTES);
    assert.ok(wasmBytes.byteLength <= PILOT_WASM_MAX_BYTES);
    assert.ok(zkeyBytes.byteLength <= PILOT_ZKEY_MAX_BYTES);

    const tree = buildSnapshot(fakeHash, entries);
    const fetchStub = async (url: string): Promise<Response> => {
      if (url.endsWith('manifest.json')) return Response.json(manifest);
      if (url.endsWith('snapshot')) {
        return Response.json({ root: tree.root.toString(), depth: tree.depth, entries });
      }
      if (url.endsWith('.wasm')) return new Response(wasmBytes);
      if (url.endsWith('.zkey')) return new Response(zkeyBytes);
      return new Response('not found', { status: 404 });
    };

    const now = 1_800_000_000_000;
    const job = {
      protocol: LOCAL_PROVER_PROTOCOL,
      address: prover.address,
      threshold: 800,
      contextId: '424242',
      consent: {
        disclosureVersion: CONSENT_DISCLOSURE_VERSION,
        grantedAt: now,
        threshold: 800,
        contextId: '424242',
      },
      manifestUrl: 'https://zk.pactum.test/manifest.json',
      snapshotUrl: 'https://zk.pactum.test/snapshot',
    };

    const measureP95 = async (): Promise<number> => {
      const samples: number[] = [];
      // Warm up the runtime, then measure enough samples for a meaningful p95.
      const warmupRuns = 5;
      const measuredRuns = 100;
      for (let i = 0; i < warmupRuns + measuredRuns; i += 1) {
        const t0 = performance.now();
        const result = await runLocalProof(job, {
          fetch: fetchStub,
          sha256Hex,
          buildHash: async () => fakeHash,
          now: () => now,
          prove: async () => ({
            proof: {
              pi_a: ['1', '2', '1'],
              pi_b: [
                ['1', '2'],
                ['3', '4'],
                ['1', '0'],
              ],
              pi_c: ['5', '6', '1'],
              protocol: 'groth16',
              curve: 'bn128',
            },
            publicSignals: ['1', tree.root.toString(), '800', '424242'],
          }),
        });
        const elapsed = performance.now() - t0;
        if (i >= warmupRuns) samples.push(elapsed);
        assert.equal(result.diagnostics.requests.length, 4);
      }

      samples.sort((a, b) => a - b);
      return samples[Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1)]!;
    };
    // A median across batches limits the effect of transient CI scheduling delays.
    const batches = [await measureP95(), await measureP95(), await measureP95()].sort((a, b) => a - b);
    const p95 = batches[1]!;

    assert.ok(p95 < PILOT_STAGE_PREP_P95_MS, `ZK prep p95 ${p95.toFixed(2)}ms exceeded budget`);
  });

  it('aborts cleanly on AbortSignal and degrades safely when worker runs out of memory', async () => {
    const now = 1_800_000_000_000;
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      () =>
        runLocalProof(
          {
            protocol: LOCAL_PROVER_PROTOCOL,
            address: prover.address,
            threshold: 800,
            contextId: '424242',
            consent: {
              disclosureVersion: CONSENT_DISCLOSURE_VERSION,
              grantedAt: now,
              threshold: 800,
              contextId: '424242',
            },
            manifestUrl: 'https://zk.pactum.test/manifest.json',
            snapshotUrl: 'https://zk.pactum.test/snapshot',
          },
          {
            fetch: async () => {
              throw new Error('fetch must not run after abort');
            },
            sha256Hex,
            buildHash: async () => fakeHash,
            now: () => now,
            prove: async () => {
              throw new Error('prove must not run after abort');
            },
          },
          { signal: controller.signal },
        ),
      (err: unknown) => err instanceof LocalProofError && err.code === 'CANCELLED',
    );

    let terminated = false;
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage() {
        queueMicrotask(() => worker.onerror?.(new Error('worker memory limit exceeded')));
      },
      terminate() {
        terminated = true;
      },
    };
    const client = new LocalProofClient({
      createWorker: () => worker,
      manifestUrl: 'https://zk.pactum.test/manifest.json',
      snapshotUrl: 'https://zk.pactum.test/snapshot',
      detectSupport: () => ({ supported: true, missing: [] }),
      now: () => now,
    });

    await assert.rejects(
      () =>
        client.prove({
          address: prover.address,
          threshold: 800,
          contextId: '424242',
          consent: {
            disclosureVersion: CONSENT_DISCLOSURE_VERSION,
            grantedAt: now,
            threshold: 800,
            contextId: '424242',
          },
        }),
      (err: unknown) => err instanceof LocalProofError && err.code === 'WORKER_FAILED',
    );
    assert.equal(terminated, true);
  });
});
