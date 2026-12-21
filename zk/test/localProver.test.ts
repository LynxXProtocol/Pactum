/**
 * Browser-local proof generation (PACT-148).
 *
 * The pipeline runs here exactly as it does in the worker, against a recording
 * `fetch` that serves a deterministic fixture (a real depth-16 Poseidon snapshot over
 * `testEntries()`, a manifest, and fixed artifact bytes). The Groth16 step is a fake
 * so this suite needs no circom build; `circuit.test.ts` covers the real prover, and
 * the last block here re-runs the pipeline with real artifacts when they exist.
 *
 * "Network inspection" is the recording fetch: every test that reaches the network
 * asserts that no request URL, method, header or body carries a witness value.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';

import {
  ARTIFACT_MANIFEST_VERSION,
  CONSENT_DISCLOSURE_VERSION,
  CONSENT_MAX_AGE_MS,
  LOCAL_PROVER_PROTOCOL,
  LocalProofError,
  buildArtifactManifest,
  createWitnessSafeFetch,
  detectProvingSupport,
  parseArtifactManifest,
  runLocalProof,
  type FetchLike,
  type LocalProofJob,
  type LocalProofStage,
  type LocalProverDeps,
} from '../src/localProver.ts';
import {
  browserProverDeps,
  createProverWorkerHandler,
  subtleSha256Hex,
  type ProverRequestMessage,
  type ProverResponseMessage,
} from '../src/proverWorker.ts';
import {
  LocalProofClient,
  detectPageProvingSupport,
  grantLocalProofConsent,
  type WorkerLike,
} from '../src/localProofClient.ts';
import { toCircuitInput, type TrustCircuitInput } from '../src/prove.ts';
import {
  buildPoseidonHash,
  buildSnapshot,
  findLeafIndex,
  merklePath,
  type PoseidonHash,
  type ReputationSnapshot,
} from '../src/tree.ts';
import { verifyTrustThresholdProof } from '../src/verify.ts';
import { artifacts, circuitArtifactsPresent, testAddress, testEntries } from './helpers.ts';

const ORIGIN = 'https://zk.pactum.test';
const MANIFEST_URL = `${ORIGIN}/zk/v1/artifact-manifest.json`;
const SNAPSHOT_URL = `${ORIGIN}/api/zk/snapshot`;
const WASM_URL = `${ORIGIN}/zk/v1/trust_threshold_js/trust_threshold.wasm`;
const ZKEY_URL = `${ORIGIN}/zk/v1/trust_threshold_final.zkey`;
const NOW = 1_800_000_000_000;
const THRESHOLD = 800;
const CONTEXT_ID = '424242';

const WASM_BYTES = new TextEncoder().encode('pactum fixture witness generator v1');
const ZKEY_BYTES = new TextEncoder().encode('pactum fixture proving key v1');

const entries = testEntries();
const prover = entries.find((entry) => entry.score === 950)!;
const lowScorer = entries.find((entry) => entry.score === 799)!;

let hash: PoseidonHash;
let tree: ReputationSnapshot;
let manifest: Record<string, unknown>;
let witness: TrustCircuitInput;

interface RecordedRequest {
  url: string;
  init: RequestInit | undefined;
}

/** A `fetch` that serves the fixture and records everything it was asked for. */
function fixtureNetwork(overrides: Record<string, () => Response> = {}) {
  const requests: RecordedRequest[] = [];
  const routes: Record<string, () => Response> = {
    [MANIFEST_URL]: () => Response.json(manifest),
    [SNAPSHOT_URL]: () => Response.json({ root: tree.root.toString(), depth: tree.depth, entries }),
    [WASM_URL]: () => new Response(WASM_BYTES),
    [ZKEY_URL]: () => new Response(ZKEY_BYTES),
    ...overrides,
  };
  const fetch: FetchLike = async (url, init) => {
    requests.push({ url, init });
    const route = routes[url];
    return route ? route() : new Response('not found', { status: 404 });
  };
  return { fetch, requests };
}

/**
 * Network inspection: fails if any witness value appears anywhere in a request.
 * The witness is the address, its key limbs, and the Merkle path that would
 * identify the leaf. (`root`, `threshold` and `contextId` are public by design.)
 */
function assertNoWitnessUploaded(requests: RecordedRequest[]): void {
  const secrets = [
    prover.address,
    witness.addrHi,
    witness.addrLo,
    ...witness.pathElements.filter((element) => element !== '0'),
  ];
  for (const { url, init } of requests) {
    assert.equal((init?.method ?? 'GET').toUpperCase(), 'GET', `non-GET request to ${url}`);
    assert.equal(init?.body ?? undefined, undefined, `request body sent to ${url}`);
    assert.equal(init?.credentials, 'omit', `credentials not omitted for ${url}`);
    const serialized = JSON.stringify({ url, init });
    for (const secret of secrets) {
      assert.ok(!serialized.includes(secret), `witness value leaked in request to ${url}`);
    }
  }
}

function fakeProve(calls: TrustCircuitInput[] = []): LocalProverDeps['prove'] {
  return async (input, wasm, zkey) => {
    calls.push(input);
    assert.deepEqual(wasm, WASM_BYTES);
    assert.deepEqual(zkey, ZKEY_BYTES);
    return {
      proof: { pi_a: ['1'], pi_b: [['2']], pi_c: ['3'], protocol: 'groth16', curve: 'bn128' },
      publicSignals: ['1', input.root, input.threshold, input.contextId],
    };
  };
}

function deps(fetch: FetchLike, overrides: Partial<LocalProverDeps> = {}): LocalProverDeps {
  return {
    fetch,
    sha256Hex: subtleSha256Hex,
    buildHash: async () => hash,
    prove: fakeProve(),
    now: () => NOW,
    ...overrides,
  };
}

function job(overrides: Partial<LocalProofJob> = {}): LocalProofJob {
  return {
    protocol: LOCAL_PROVER_PROTOCOL,
    consent: grantLocalProofConsent({ threshold: THRESHOLD, contextId: CONTEXT_ID }, NOW),
    address: prover.address,
    threshold: THRESHOLD,
    contextId: CONTEXT_ID,
    snapshotUrl: SNAPSHOT_URL,
    manifestUrl: MANIFEST_URL,
    ...overrides,
  };
}

async function rejectsWithCode(
  promise: Promise<unknown>,
  code: string,
  options: { notContaining?: string[] } = {},
): Promise<LocalProofError> {
  let caught: unknown;
  await assert.rejects(promise, (error: unknown) => {
    caught = error;
    return true;
  });
  assert.ok(caught instanceof LocalProofError, `expected LocalProofError, got ${String(caught)}`);
  assert.equal(caught.code, code, caught.message);
  for (const secret of options.notContaining ?? []) {
    assert.ok(!caught.message.includes(secret), `error message leaks a private value`);
  }
  return caught;
}

before(async () => {
  hash = await buildPoseidonHash();
  tree = buildSnapshot(hash, entries);
  manifest = {
    ...buildArtifactManifest({
      circuitVersion: '1.0.0',
      wasm: {
        url: 'trust_threshold_js/trust_threshold.wasm',
        sha256: await subtleSha256Hex(WASM_BYTES),
      },
      zkey: { url: 'trust_threshold_final.zkey', sha256: await subtleSha256Hex(ZKEY_BYTES) },
    }),
  };
  witness = toCircuitInput({
    address: prover.address,
    score: prover.score,
    threshold: THRESHOLD,
    contextId: BigInt(CONTEXT_ID),
    path: merklePath(tree, findLeafIndex(entries, prover.address)),
  });
});

describe('runLocalProof — happy path and network inspection', () => {
  it('proves from public downloads only and uploads no witness value', async () => {
    const network = fixtureNetwork();
    const calls: TrustCircuitInput[] = [];
    const stages: LocalProofStage[] = [];

    const result = await runLocalProof(job(), deps(network.fetch, { prove: fakeProve(calls) }), {
      onStage: (stage) => stages.push(stage),
    });

    // The witness handed to the prover is the real one, built locally.
    assert.deepEqual(calls, [witness]);
    assert.deepEqual(result.publicSignals, ['1', tree.root.toString(), '800', CONTEXT_ID]);
    assert.deepEqual(stages, [
      'consent-checked',
      'manifest-loaded',
      'snapshot-loaded',
      'witness-built',
      'artifacts-loaded',
      'proving',
      'done',
    ]);

    // Exactly four downloads, all fixed before the address was used.
    assert.deepEqual(
      network.requests.map((request) => request.url).sort(),
      [MANIFEST_URL, SNAPSHOT_URL, WASM_URL, ZKEY_URL].sort(),
    );
    assertNoWitnessUploaded(network.requests);

    // Diagnostics are useful but carry nothing private.
    assert.equal(result.diagnostics.circuitVersion, '1.0.0');
    assert.equal(result.diagnostics.manifestVersion, ARTIFACT_MANIFEST_VERSION);
    assert.equal(result.diagnostics.snapshotRoot, tree.root.toString());
    assert.equal(result.diagnostics.requests.length, 4);
    const diagnostics = JSON.stringify(result.diagnostics);
    assert.ok(!diagnostics.includes(prover.address));
    assert.ok(!diagnostics.includes(witness.addrHi));
  });
});

describe('runLocalProof — consent', () => {
  const cases: [string, Partial<LocalProofJob>][] = [
    ['no consent', { consent: undefined as never }],
    [
      'an outdated disclosure',
      {
        consent: {
          ...grantLocalProofConsent({ threshold: 800, contextId: CONTEXT_ID }, NOW),
          disclosureVersion: 'pact-148.local-proof-consent.v0',
        },
      },
    ],
    [
      'a different threshold',
      { consent: grantLocalProofConsent({ threshold: 700, contextId: CONTEXT_ID }, NOW) },
    ],
    [
      'a different context',
      { consent: grantLocalProofConsent({ threshold: 800, contextId: '1' }, NOW) },
    ],
    [
      'an expired grant',
      {
        consent: grantLocalProofConsent(
          { threshold: 800, contextId: CONTEXT_ID },
          NOW - CONSENT_MAX_AGE_MS - 1,
        ),
      },
    ],
    [
      'a grant from the future',
      { consent: grantLocalProofConsent({ threshold: 800, contextId: CONTEXT_ID }, NOW + 1) },
    ],
  ];

  for (const [name, override] of cases) {
    it(`refuses ${name} before touching the network`, async () => {
      const network = fixtureNetwork();
      await rejectsWithCode(runLocalProof(job(override), deps(network.fetch)), 'CONSENT_REQUIRED');
      assert.equal(network.requests.length, 0);
    });
  }

  it('names the disclosure version the user must accept', () => {
    assert.equal(CONSENT_DISCLOSURE_VERSION, 'pact-148.local-proof-consent.v1');
  });
});

describe('runLocalProof — missing credentials', () => {
  it('fails clearly with no connected wallet', async () => {
    const network = fixtureNetwork();
    await rejectsWithCode(
      runLocalProof(job({ address: '' }), deps(network.fetch)),
      'MISSING_CREDENTIALS',
    );
    assert.equal(network.requests.length, 0);
  });

  it('fails clearly on a malformed address without echoing it', async () => {
    const bogus = 'GNOTAREALKEY';
    await rejectsWithCode(
      runLocalProof(job({ address: bogus }), deps(fixtureNetwork().fetch)),
      'MISSING_CREDENTIALS',
      { notContaining: [bogus] },
    );
  });

  it('fails clearly when the account is not in the snapshot, without naming it', async () => {
    const outsider = testAddress(99);
    const network = fixtureNetwork();
    await rejectsWithCode(
      runLocalProof(job({ address: outsider }), deps(network.fetch)),
      'MISSING_CREDENTIALS',
      { notContaining: [outsider] },
    );
    // The proving key is never downloaded for a job that cannot succeed.
    assert.ok(!network.requests.some((request) => request.url === ZKEY_URL));
  });
});

describe('runLocalProof — threshold', () => {
  it('refuses a score that does not clear the threshold, without revealing it', async () => {
    const network = fixtureNetwork();
    await rejectsWithCode(
      runLocalProof(job({ address: lowScorer.address }), deps(network.fetch)),
      'THRESHOLD_NOT_MET',
      { notContaining: [lowScorer.address, String(lowScorer.score)] },
    );
    assert.ok(!network.requests.some((request) => request.url === ZKEY_URL));
  });
});

describe('runLocalProof — artifact versioning and integrity', () => {
  const manifestCases: [string, (m: Record<string, unknown>) => Record<string, unknown>, string][] =
    [
      [
        'an unknown manifest schema',
        (m) => ({ ...m, manifestVersion: 'pactum-zk-artifacts/v2' }),
        'UNSUPPORTED_ARTIFACT_VERSION',
      ],
      [
        'an unsupported circuit major',
        (m) => ({ ...m, circuitVersion: '2.0.0' }),
        'UNSUPPORTED_ARTIFACT_VERSION',
      ],
      [
        'a different circuit',
        (m) => ({ ...m, circuit: 'fraud_proof' }),
        'UNSUPPORTED_ARTIFACT_VERSION',
      ],
      ['a different tree depth', (m) => ({ ...m, treeDepth: 20 }), 'UNSUPPORTED_ARTIFACT_VERSION'],
      [
        'a different public-signal layout',
        (m) => ({ ...m, publicSignals: ['root', 'threshold', 'contextId', 'aboveThreshold'] }),
        'UNSUPPORTED_ARTIFACT_VERSION',
      ],
      [
        'a missing digest',
        (m) => ({ ...m, zkey: { url: 'trust_threshold_final.zkey' } }),
        'ARTIFACT_INTEGRITY',
      ],
    ];

  for (const [name, mutate, code] of manifestCases) {
    it(`refuses ${name}`, async () => {
      const network = fixtureNetwork({ [MANIFEST_URL]: () => Response.json(mutate(manifest)) });
      await rejectsWithCode(runLocalProof(job(), deps(network.fetch)), code);
      assert.ok(!network.requests.some((request) => request.url === ZKEY_URL));
    });
  }

  it('accepts a compatible minor/patch circuit release', () => {
    assert.equal(
      parseArtifactManifest({ ...manifest, circuitVersion: '1.4.2' }).circuitVersion,
      '1.4.2',
    );
  });

  it('refuses a proving key whose bytes do not match the manifest', async () => {
    const network = fixtureNetwork({
      [ZKEY_URL]: () => new Response(new TextEncoder().encode('tampered')),
    });
    const calls: TrustCircuitInput[] = [];
    const error = await rejectsWithCode(
      runLocalProof(job(), deps(network.fetch, { prove: fakeProve(calls) })),
      'ARTIFACT_INTEGRITY',
    );
    assert.match(error.message, /trust_threshold_final\.zkey/);
    assert.equal(calls.length, 0);
  });

  it('reports an unreachable artifact with its URL and status', async () => {
    const network = fixtureNetwork({ [WASM_URL]: () => new Response('gone', { status: 503 }) });
    const error = await rejectsWithCode(
      runLocalProof(job(), deps(network.fetch)),
      'ARTIFACT_UNAVAILABLE',
    );
    assert.match(error.message, /HTTP 503/);
  });

  it('refuses a snapshot whose entries do not rebuild to its published root', async () => {
    const network = fixtureNetwork({
      [SNAPSHOT_URL]: () => Response.json({ root: '12345', depth: 16, entries }),
    });
    await rejectsWithCode(runLocalProof(job(), deps(network.fetch)), 'SNAPSHOT_INVALID');
  });

  it('refuses a snapshot at the wrong depth', async () => {
    const network = fixtureNetwork({
      [SNAPSHOT_URL]: () => Response.json({ root: tree.root.toString(), depth: 8, entries }),
    });
    await rejectsWithCode(runLocalProof(job(), deps(network.fetch)), 'SNAPSHOT_INVALID');
  });

  it('refuses an unknown worker protocol version', async () => {
    await rejectsWithCode(
      runLocalProof(
        job({ protocol: 'pactum-local-prover/v0' as never }),
        deps(fixtureNetwork().fetch),
      ),
      'UNSUPPORTED_PROTOCOL',
    );
  });
});

describe('runLocalProof — prover failures stay private', () => {
  it('replaces a prover error that quotes the witness with a fixed message', async () => {
    const network = fixtureNetwork();
    await rejectsWithCode(
      runLocalProof(
        job(),
        deps(network.fetch, {
          prove: async (input) => {
            throw new Error(`Assert failed for addrHi=${input.addrHi}`);
          },
        }),
      ),
      'PROVER_FAILED',
      { notContaining: [witness.addrHi, prover.address] },
    );
  });
});

describe('createWitnessSafeFetch', () => {
  it('only allows body-less GETs to allowlisted URLs, with credentials omitted', async () => {
    const network = fixtureNetwork();
    const net = createWitnessSafeFetch(network.fetch, [SNAPSHOT_URL]);

    await rejectsWithCode(net.fetch(SNAPSHOT_URL, { method: 'POST' }), 'NETWORK_POLICY_VIOLATION');
    await rejectsWithCode(
      net.fetch(SNAPSHOT_URL, { body: prover.address }),
      'NETWORK_POLICY_VIOLATION',
    );
    await rejectsWithCode(
      net.fetch(`${SNAPSHOT_URL}?address=${prover.address}`),
      'NETWORK_POLICY_VIOLATION',
      { notContaining: [prover.address] },
    );
    assert.equal(network.requests.length, 0, 'refused requests must not reach the network');

    await net.fetch(SNAPSHOT_URL, { headers: { 'x-address': prover.address } });
    assert.equal(network.requests.length, 1);
    assert.equal(network.requests[0].init?.credentials, 'omit');
    assert.equal(
      JSON.stringify(network.requests[0]).includes(prover.address),
      false,
      'headers are dropped',
    );
  });

  it('refuses a job whose configured URLs identify the prover', async () => {
    const network = fixtureNetwork();
    await rejectsWithCode(
      runLocalProof(
        job({ snapshotUrl: `${SNAPSHOT_URL}?for=${prover.address}` }),
        deps(network.fetch),
      ),
      'NETWORK_POLICY_VIOLATION',
      { notContaining: [prover.address] },
    );
    assert.equal(network.requests.length, 0);
  });
});

describe('device support', () => {
  it('reports every missing capability by name', () => {
    assert.deepEqual(detectProvingSupport({}), {
      supported: false,
      missing: ['WebAssembly', 'BigInt', 'SubtleCrypto', 'fetch'],
    });
    const capable = { WebAssembly, BigInt, crypto: globalThis.crypto, fetch: globalThis.fetch };
    assert.deepEqual(detectPageProvingSupport(capable).missing, ['Worker']);
    assert.deepEqual(detectPageProvingSupport({ ...capable, Worker: class {} }).missing, []);
  });

  it('accepts the current runtime', () => {
    assert.equal(detectProvingSupport().supported, true);
  });
});

// ---------------------------------------------------------------------------
// Worker protocol + page client
// ---------------------------------------------------------------------------

/**
 * An in-process stand-in for `new Worker(...)`, wired to the real handler. Messages
 * are structured-cloned in both directions, as they are across a real worker.
 */
function inProcessWorker(handlerDeps: LocalProverDeps) {
  const handle = createProverWorkerHandler(handlerDeps);
  const posted: ProverRequestMessage[] = [];
  const state = { terminated: false };
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      if (state.terminated) return;
      const copy = structuredClone(message);
      posted.push(copy);
      void handle(copy, (response) => {
        if (!state.terminated) worker.onmessage?.({ data: structuredClone(response) });
      });
    },
    terminate() {
      state.terminated = true;
    },
  };
  return { worker, posted, state };
}

function client(
  createWorker: () => WorkerLike,
  overrides: Partial<ConstructorParameters<typeof LocalProofClient>[0]> = {},
) {
  return new LocalProofClient({
    createWorker,
    snapshotUrl: SNAPSHOT_URL,
    manifestUrl: MANIFEST_URL,
    detectSupport: () => ({ supported: true, missing: [] }),
    now: () => NOW,
    ...overrides,
  });
}

const consentNow = () =>
  grantLocalProofConsent({ threshold: THRESHOLD, contextId: BigInt(CONTEXT_ID) }, NOW);

describe('createProverWorkerHandler', () => {
  it('stops a job between stages on cancel and never calls the prover', async () => {
    const network = fixtureNetwork();
    const calls: TrustCircuitInput[] = [];
    const handle = createProverWorkerHandler(deps(network.fetch, { prove: fakeProve(calls) }));
    const responses: ProverResponseMessage[] = [];

    await handle({ type: 'prove', id: 'a', job: job() }, (response) => {
      responses.push(response);
      if (response.type === 'progress' && response.stage === 'snapshot-loaded') {
        void handle({ type: 'cancel', id: 'a' }, () => {});
      }
    });

    const last = responses.at(-1)!;
    assert.equal(last.type, 'error');
    assert.equal(last.type === 'error' && last.code, 'CANCELLED');
    assert.equal(calls.length, 0);
    assert.ok(!network.requests.some((request) => request.url === ZKEY_URL));
  });

  it('maps unexpected exceptions to a generic, non-leaking error', async () => {
    const handle = createProverWorkerHandler(
      deps(fixtureNetwork().fetch, {
        buildHash: async () => {
          throw new Error(`boom ${prover.address}`);
        },
      }),
    );
    const responses: ProverResponseMessage[] = [];
    await handle({ type: 'prove', id: 'b', job: job() }, (response) => responses.push(response));
    const last = responses.at(-1)!;
    assert.deepEqual(last, {
      type: 'error',
      id: 'b',
      code: 'PROVER_FAILED',
      message: 'Local prover failed unexpectedly',
    });
  });
});

describe('LocalProofClient', () => {
  it('proves end to end through a worker and terminates it afterwards', async () => {
    const network = fixtureNetwork();
    const harness = inProcessWorker(deps(network.fetch));
    const stages: LocalProofStage[] = [];

    const result = await client(() => harness.worker).prove({
      address: prover.address,
      threshold: THRESHOLD,
      contextId: BigInt(CONTEXT_ID),
      consent: consentNow(),
      onProgress: (stage) => stages.push(stage),
    });

    assert.equal(result.publicSignals[1], tree.root.toString());
    assert.equal(stages.at(-1), 'done');
    assert.equal(harness.state.terminated, true);
    assertNoWitnessUploaded(network.requests);
  });

  it('does not start a worker without consent', async () => {
    let started = 0;
    await rejectsWithCode(
      client(() => {
        started += 1;
        return inProcessWorker(deps(fixtureNetwork().fetch)).worker;
      }).prove({
        address: prover.address,
        threshold: THRESHOLD,
        contextId: CONTEXT_ID,
        consent: null,
      }),
      'CONSENT_REQUIRED',
    );
    assert.equal(started, 0);
  });

  it('treats a consent grant as single-use', async () => {
    const proofClient = client(() => inProcessWorker(deps(fixtureNetwork().fetch)).worker);
    const consent = consentNow();
    const request = {
      address: prover.address,
      threshold: THRESHOLD,
      contextId: CONTEXT_ID,
      consent,
    };
    await proofClient.prove(request);
    await rejectsWithCode(proofClient.prove(request), 'CONSENT_REQUIRED');
  });

  it('fails clearly on an unsupported device without starting a worker', async () => {
    let started = 0;
    const error = await rejectsWithCode(
      client(
        () => {
          started += 1;
          return inProcessWorker(deps(fixtureNetwork().fetch)).worker;
        },
        { detectSupport: () => ({ supported: false, missing: ['WebAssembly', 'Worker'] }) },
      ).prove({
        address: prover.address,
        threshold: THRESHOLD,
        contextId: CONTEXT_ID,
        consent: consentNow(),
      }),
      'UNSUPPORTED_DEVICE',
    );
    assert.match(error.message, /WebAssembly, Worker/);
    assert.equal(started, 0);
  });

  it('fails clearly with no connected wallet', async () => {
    await rejectsWithCode(
      client(() => inProcessWorker(deps(fixtureNetwork().fetch)).worker).prove({
        address: null,
        threshold: THRESHOLD,
        contextId: CONTEXT_ID,
        consent: consentNow(),
      }),
      'MISSING_CREDENTIALS',
    );
  });

  it('fails clearly when local proving is not configured', async () => {
    await rejectsWithCode(
      client(() => inProcessWorker(deps(fixtureNetwork().fetch)).worker, {
        manifestUrl: undefined,
      }).prove({
        address: prover.address,
        threshold: THRESHOLD,
        contextId: CONTEXT_ID,
        consent: consentNow(),
      }),
      'ARTIFACT_UNAVAILABLE',
    );
  });

  it('cancels mid-proof: rejects immediately, signals the worker, and terminates it', async () => {
    let releaseProver!: () => void;
    const proverStarted = new Promise<void>((resolve) => {
      releaseProver = resolve;
    });
    const harness = inProcessWorker(
      deps(fixtureNetwork().fetch, {
        // Models snarkjs: once proving starts it cannot be interrupted cooperatively.
        prove: () => {
          releaseProver();
          return new Promise(() => {});
        },
      }),
    );
    const controller = new AbortController();
    const pending = client(() => harness.worker).prove({
      address: prover.address,
      threshold: THRESHOLD,
      contextId: CONTEXT_ID,
      consent: consentNow(),
      signal: controller.signal,
    });

    await proverStarted;
    controller.abort();

    await rejectsWithCode(pending, 'CANCELLED');
    assert.equal(harness.state.terminated, true);
    assert.equal(harness.posted.at(-1)?.type, 'cancel');
  });

  it('does not start a worker for an already-cancelled request', async () => {
    let started = 0;
    const controller = new AbortController();
    controller.abort();
    await rejectsWithCode(
      client(() => {
        started += 1;
        return inProcessWorker(deps(fixtureNetwork().fetch)).worker;
      }).prove({
        address: prover.address,
        threshold: THRESHOLD,
        contextId: CONTEXT_ID,
        consent: consentNow(),
        signal: controller.signal,
      }),
      'CANCELLED',
    );
    assert.equal(started, 0);
  });

  it('reports a crashed worker (e.g. out of memory) as WORKER_FAILED', async () => {
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage() {
        queueMicrotask(() => worker.onerror?.(new Error('out of memory')));
      },
      terminate() {},
    };
    await rejectsWithCode(
      client(() => worker).prove({
        address: prover.address,
        threshold: THRESHOLD,
        contextId: CONTEXT_ID,
        consent: consentNow(),
      }),
      'WORKER_FAILED',
    );
  });

  it('relays worker-side failure codes unchanged', async () => {
    const network = fixtureNetwork({
      [MANIFEST_URL]: () => Response.json({ ...manifest, manifestVersion: 'x' }),
    });
    await rejectsWithCode(
      client(() => inProcessWorker(deps(network.fetch)).worker).prove({
        address: prover.address,
        threshold: THRESHOLD,
        contextId: CONTEXT_ID,
        consent: consentNow(),
      }),
      'UNSUPPORTED_ARTIFACT_VERSION',
    );
  });
});

describe(
  'runLocalProof with real circuit artifacts',
  { skip: circuitArtifactsPresent() ? false : 'run `npm run build:circuit` first' },
  () => {
    after(async () => {
      const curve = (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128;
      await curve?.terminate();
    });

    it('produces a proof the off-chain verifier accepts, with no witness uploaded', async () => {
      const wasm = new Uint8Array(readFileSync(artifacts.wasm));
      const zkey = new Uint8Array(readFileSync(artifacts.zkey));
      const realManifest = buildArtifactManifest({
        circuitVersion: '1.0.0',
        wasm: { url: WASM_URL, sha256: await subtleSha256Hex(wasm) },
        zkey: { url: ZKEY_URL, sha256: await subtleSha256Hex(zkey) },
      });
      const network = fixtureNetwork({
        [MANIFEST_URL]: () => Response.json(realManifest),
        [WASM_URL]: () => new Response(wasm),
        [ZKEY_URL]: () => new Response(zkey),
      });

      const result = await runLocalProof(job(), {
        ...browserProverDeps(),
        fetch: network.fetch,
        now: () => NOW,
      });
      assertNoWitnessUploaded(network.requests);

      const verification = await verifyTrustThresholdProof({
        proof: result.proof,
        publicSignals: result.publicSignals,
        verificationKey: JSON.parse(readFileSync(artifacts.vkey, 'utf8')),
        expectedRoot: tree.root,
        minThreshold: BigInt(THRESHOLD),
        expectedContextId: BigInt(CONTEXT_ID),
      });
      assert.equal(verification.valid, true, verification.valid ? '' : verification.reason);
    });
  },
);
