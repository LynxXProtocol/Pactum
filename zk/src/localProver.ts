/**
 * Browser-local proof generation (PACT-148).
 *
 * This module is the worker-side half of the local prover. It turns a consented
 * proof job into a Groth16 proof without any private witness value — the prover's
 * address, its leaf index, or its Merkle path — leaving the worker:
 *
 *   - every network request goes through `createWitnessSafeFetch`, which only allows
 *     body-less, credential-less `GET`s to URLs fixed before the witness exists
 *     (the artifact manifest, the public snapshot, and the artifacts it names);
 *   - circuit artifacts are versioned by a manifest and integrity-checked by SHA-256,
 *     so an unsupported or tampered prover fails with a named error instead of
 *     producing a proof nobody can verify;
 *   - every failure is a `LocalProofError` with a stable `code` and a message that
 *     never interpolates private values, so failures are diagnosable from logs.
 *
 * Nothing here touches DOM or Worker globals: the platform hooks are injected as
 * `LocalProverDeps`, which is what lets `test/localProver.test.ts` run the whole
 * pipeline in Node with a deterministic fake prover.
 */

import { DEFAULT_TREE_DEPTH, buildSnapshot, findLeafIndex, merklePath } from './tree.ts';
import type { PoseidonHash, ReputationEntry } from './tree.ts';
import { toCircuitInput } from './prove.ts';
import type { Groth16Proof, TrustCircuitInput } from './prove.ts';
import { PUBLIC_SIGNAL_ORDER } from './verify.ts';
import { decodeEd25519PublicKey } from './strkey.ts';

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

/** Wire protocol between the page and the prover worker. Bump on any message change. */
export const LOCAL_PROVER_PROTOCOL = 'pactum-local-prover/v1';

/** Artifact manifest schema this prover understands. */
export const ARTIFACT_MANIFEST_VERSION = 'pactum-zk-artifacts/v1';

/** Circuit builds this prover can drive, as `circuit@major`. */
export const SUPPORTED_CIRCUITS: readonly string[] = ['trust_threshold@1'];

/**
 * Version of the consent disclosure shown to the user. A consent grant made against
 * any other disclosure is refused, so changing what the user is told forces a re-ask.
 */
export const CONSENT_DISCLOSURE_VERSION = 'pact-148.local-proof-consent.v1';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type LocalProofErrorCode =
  | 'CONSENT_REQUIRED'
  | 'UNSUPPORTED_DEVICE'
  | 'MISSING_CREDENTIALS'
  | 'UNSUPPORTED_PROTOCOL'
  | 'UNSUPPORTED_ARTIFACT_VERSION'
  | 'ARTIFACT_UNAVAILABLE'
  | 'ARTIFACT_INTEGRITY'
  | 'SNAPSHOT_INVALID'
  | 'THRESHOLD_NOT_MET'
  | 'NETWORK_POLICY_VIOLATION'
  | 'CANCELLED'
  | 'PROVER_FAILED'
  | 'WORKER_FAILED';

/**
 * A local-proof failure.
 *
 * Messages are fixed templates: they may name public values (URLs, versions, roots,
 * thresholds) but never the address, score, leaf index or path being proven.
 */
export class LocalProofError extends Error {
  readonly code: LocalProofErrorCode;

  constructor(code: LocalProofErrorCode, message: string) {
    super(message);
    this.name = 'LocalProofError';
    this.code = code;
  }
}

export function isLocalProofError(value: unknown): value is LocalProofError {
  return value instanceof LocalProofError;
}

// ---------------------------------------------------------------------------
// Consent
// ---------------------------------------------------------------------------

/**
 * Proof of an explicit user decision to generate one specific proof.
 *
 * It is bound to the claim being proven (threshold + context) so a grant for one
 * verifier cannot be replayed to prove something else.
 */
export interface LocalProofConsent {
  disclosureVersion: string;
  grantedAt: number;
  threshold: number;
  contextId: string;
}

/** Grants made more than this long ago are treated as stale. */
export const CONSENT_MAX_AGE_MS = 10 * 60 * 1000;

/** Throws `CONSENT_REQUIRED` unless `consent` covers exactly this claim, now. */
export function assertConsent(
  consent: LocalProofConsent | undefined | null,
  claim: { threshold: number; contextId: string },
  now: number = Date.now(),
): void {
  if (!consent || typeof consent !== 'object') {
    throw new LocalProofError(
      'CONSENT_REQUIRED',
      'Local proof generation needs an explicit consent grant from the user',
    );
  }
  if (consent.disclosureVersion !== CONSENT_DISCLOSURE_VERSION) {
    throw new LocalProofError(
      'CONSENT_REQUIRED',
      `Consent was given for disclosure ${String(consent.disclosureVersion)}, ` +
        `but ${CONSENT_DISCLOSURE_VERSION} is current; ask the user again`,
    );
  }
  if (consent.threshold !== claim.threshold || consent.contextId !== claim.contextId) {
    throw new LocalProofError(
      'CONSENT_REQUIRED',
      'Consent was given for a different threshold or verifier context',
    );
  }
  if (
    !Number.isFinite(consent.grantedAt) ||
    consent.grantedAt > now ||
    now - consent.grantedAt > CONSENT_MAX_AGE_MS
  ) {
    throw new LocalProofError('CONSENT_REQUIRED', 'Consent grant has expired; ask the user again');
  }
}

// ---------------------------------------------------------------------------
// Device support
// ---------------------------------------------------------------------------

export interface ProvingSupport {
  supported: boolean;
  /** Names of missing platform features; empty when supported. */
  missing: string[];
}

/**
 * Feature-detects what the prover needs: a module Worker to keep proving off the UI
 * thread, WebAssembly for the witness generator, BigInt for field elements, and
 * SubtleCrypto for artifact integrity checks.
 */
export function detectProvingSupport(
  env: Record<string, unknown> = globalThis as never,
): ProvingSupport {
  const missing: string[] = [];
  const wasm = env.WebAssembly as { instantiate?: unknown } | undefined;
  if (!wasm || typeof wasm.instantiate !== 'function') missing.push('WebAssembly');
  if (typeof env.BigInt !== 'function') missing.push('BigInt');
  const crypto = env.crypto as { subtle?: { digest?: unknown } } | undefined;
  if (!crypto?.subtle || typeof crypto.subtle.digest !== 'function') missing.push('SubtleCrypto');
  if (typeof env.fetch !== 'function') missing.push('fetch');
  return { supported: missing.length === 0, missing };
}

/** Throws `UNSUPPORTED_DEVICE` naming the missing features. */
export function assertProvingSupport(support: ProvingSupport): void {
  if (!support.supported) {
    throw new LocalProofError(
      'UNSUPPORTED_DEVICE',
      `This device cannot generate proofs locally (missing: ${support.missing.join(', ')})`,
    );
  }
}

// ---------------------------------------------------------------------------
// Artifact manifest
// ---------------------------------------------------------------------------

export interface ArtifactRef {
  /** Absolute or job-relative URL of the artifact. */
  url: string;
  /** Lower-case hex SHA-256 of the artifact bytes. */
  sha256: string;
}

export interface ArtifactManifest {
  manifestVersion: typeof ARTIFACT_MANIFEST_VERSION;
  circuit: string;
  /** Semver of the circuit build; the major must be in `SUPPORTED_CIRCUITS`. */
  circuitVersion: string;
  treeDepth: number;
  publicSignals: string[];
  wasm: ArtifactRef;
  zkey: ArtifactRef;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

function parseArtifactRef(raw: unknown, name: string): ArtifactRef {
  const ref = raw as Partial<ArtifactRef> | undefined;
  if (!ref || typeof ref.url !== 'string' || ref.url.length === 0) {
    throw new LocalProofError('ARTIFACT_INTEGRITY', `Artifact manifest is missing ${name}.url`);
  }
  if (typeof ref.sha256 !== 'string' || !SHA256_HEX.test(ref.sha256)) {
    throw new LocalProofError(
      'ARTIFACT_INTEGRITY',
      `Artifact manifest ${name}.sha256 must be 64 lower-case hex characters`,
    );
  }
  return { url: ref.url, sha256: ref.sha256 };
}

/**
 * Validates a downloaded manifest and refuses anything this prover cannot drive.
 *
 * Every check here guards a way the proof would otherwise silently come out wrong:
 * a different depth or signal layout produces proofs no verifier accepts.
 */
export function parseArtifactManifest(raw: unknown): ArtifactManifest {
  const manifest = raw as Partial<ArtifactManifest> | undefined;
  if (!manifest || typeof manifest !== 'object') {
    throw new LocalProofError('ARTIFACT_INTEGRITY', 'Artifact manifest is not a JSON object');
  }
  if (manifest.manifestVersion !== ARTIFACT_MANIFEST_VERSION) {
    throw new LocalProofError(
      'UNSUPPORTED_ARTIFACT_VERSION',
      `Artifact manifest version ${String(manifest.manifestVersion)} is not supported ` +
        `(expected ${ARTIFACT_MANIFEST_VERSION})`,
    );
  }
  const major =
    typeof manifest.circuitVersion === 'string' ? manifest.circuitVersion.split('.')[0] : undefined;
  const circuitKey = `${String(manifest.circuit)}@${String(major)}`;
  if (!SUPPORTED_CIRCUITS.includes(circuitKey)) {
    throw new LocalProofError(
      'UNSUPPORTED_ARTIFACT_VERSION',
      `Circuit ${String(manifest.circuit)} ${String(manifest.circuitVersion)} is not supported ` +
        `(supported: ${SUPPORTED_CIRCUITS.join(', ')})`,
    );
  }
  if (manifest.treeDepth !== DEFAULT_TREE_DEPTH) {
    throw new LocalProofError(
      'UNSUPPORTED_ARTIFACT_VERSION',
      `Circuit tree depth ${String(manifest.treeDepth)} does not match prover depth ${DEFAULT_TREE_DEPTH}`,
    );
  }
  if (
    !Array.isArray(manifest.publicSignals) ||
    manifest.publicSignals.join(',') !== PUBLIC_SIGNAL_ORDER.join(',')
  ) {
    throw new LocalProofError(
      'UNSUPPORTED_ARTIFACT_VERSION',
      `Circuit public signals must be [${PUBLIC_SIGNAL_ORDER.join(', ')}]`,
    );
  }
  return {
    manifestVersion: ARTIFACT_MANIFEST_VERSION,
    circuit: manifest.circuit as string,
    circuitVersion: manifest.circuitVersion as string,
    treeDepth: manifest.treeDepth,
    publicSignals: [...manifest.publicSignals],
    wasm: parseArtifactRef(manifest.wasm, 'wasm'),
    zkey: parseArtifactRef(manifest.zkey, 'zkey'),
  };
}

/**
 * Builds the manifest for a `trust_threshold` build from its artifact digests.
 * Used by `scripts/write-artifact-manifest.mjs`; the output always passes
 * `parseArtifactManifest`.
 */
export function buildArtifactManifest(input: {
  circuitVersion: string;
  wasm: ArtifactRef;
  zkey: ArtifactRef;
}): ArtifactManifest {
  return parseArtifactManifest({
    manifestVersion: ARTIFACT_MANIFEST_VERSION,
    circuit: 'trust_threshold',
    circuitVersion: input.circuitVersion,
    treeDepth: DEFAULT_TREE_DEPTH,
    publicSignals: [...PUBLIC_SIGNAL_ORDER],
    wasm: input.wasm,
    zkey: input.zkey,
  });
}

// ---------------------------------------------------------------------------
// Network guard
// ---------------------------------------------------------------------------

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface NetworkRequestRecord {
  method: string;
  url: string;
}

export interface WitnessSafeFetch {
  fetch: FetchLike;
  /** Allows a URL that was fixed before any witness value existed. */
  allow(url: string): void;
  /** Every request the prover made, for diagnostics and network-inspection tests. */
  readonly requests: readonly NetworkRequestRecord[];
}

/**
 * Wraps `fetch` so the prover can only download, never upload.
 *
 * Allowed: `GET` with no body, credentials omitted, to a URL on the allowlist.
 * Everything else is refused with `NETWORK_POLICY_VIOLATION` before it reaches the
 * network. URLs are compared exactly, so a query string carrying a witness value
 * does not match an allowlisted URL.
 */
export function createWitnessSafeFetch(
  baseFetch: FetchLike,
  initialAllowlist: string[] = [],
): WitnessSafeFetch {
  const allowlist = new Set(initialAllowlist);
  const requests: NetworkRequestRecord[] = [];

  const guarded: FetchLike = async (url, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET') {
      throw new LocalProofError(
        'NETWORK_POLICY_VIOLATION',
        `Local prover refused a ${method} request: only downloads are allowed`,
      );
    }
    if (init?.body !== undefined && init.body !== null) {
      throw new LocalProofError(
        'NETWORK_POLICY_VIOLATION',
        'Local prover refused a request with a body',
      );
    }
    if (!allowlist.has(url)) {
      throw new LocalProofError(
        'NETWORK_POLICY_VIOLATION',
        'Local prover refused a request to a URL that was not fixed before proving',
      );
    }
    requests.push({ method, url });
    return baseFetch(url, {
      method: 'GET',
      credentials: 'omit',
      cache: init?.cache,
      signal: init?.signal,
    });
  };

  return {
    fetch: guarded,
    allow: (url: string) => {
      allowlist.add(url);
    },
    requests,
  };
}

// ---------------------------------------------------------------------------
// Job + pipeline
// ---------------------------------------------------------------------------

/** What the page asks the worker to prove. `address` is private and stays in the worker. */
export interface LocalProofJob {
  protocol: typeof LOCAL_PROVER_PROTOCOL;
  consent: LocalProofConsent;
  /** The connected wallet's `G...` address. Private input. */
  address: string;
  threshold: number;
  /** Decimal string; bigint does not survive every structured-clone implementation. */
  contextId: string;
  /** Public, address-free snapshot URL: `{ root, depth, entries[] }`. */
  snapshotUrl: string;
  /** Artifact manifest URL. Artifact URLs inside it resolve against it. */
  manifestUrl: string;
}

export type LocalProofStage =
  | 'consent-checked'
  | 'manifest-loaded'
  | 'snapshot-loaded'
  | 'witness-built'
  | 'artifacts-loaded'
  | 'proving'
  | 'done';

export interface LocalProofDiagnostics {
  protocol: string;
  manifestVersion: string;
  circuit: string;
  circuitVersion: string;
  snapshotRoot: string;
  /** Public request log: methods and URLs only. Contains no witness values. */
  requests: NetworkRequestRecord[];
  durationMs: number;
}

export interface LocalProofResult {
  proof: Groth16Proof;
  publicSignals: string[];
  diagnostics: LocalProofDiagnostics;
}

export interface LocalProverDeps {
  fetch: FetchLike;
  /** Lower-case hex SHA-256. */
  sha256Hex: (bytes: Uint8Array) => Promise<string>;
  buildHash: () => Promise<PoseidonHash>;
  prove: (
    input: TrustCircuitInput,
    wasm: Uint8Array,
    zkey: Uint8Array,
  ) => Promise<{ proof: Groth16Proof; publicSignals: string[] }>;
  now?: () => number;
}

function checkCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new LocalProofError('CANCELLED', 'Local proof generation was cancelled');
  }
}

function resolveUrl(url: string, base: string): string {
  try {
    return new URL(url, base).toString();
  } catch {
    return url;
  }
}

async function download(
  net: WitnessSafeFetch,
  url: string,
  what: string,
  signal?: AbortSignal,
): Promise<Response> {
  let response: Response;
  try {
    response = await net.fetch(url, { signal });
  } catch (error) {
    if (isLocalProofError(error)) throw error;
    checkCancelled(signal);
    throw new LocalProofError('ARTIFACT_UNAVAILABLE', `Could not download ${what} from ${url}`);
  }
  if (!response.ok) {
    throw new LocalProofError(
      'ARTIFACT_UNAVAILABLE',
      `Could not download ${what} from ${url} (HTTP ${response.status})`,
    );
  }
  return response;
}

async function downloadVerified(
  net: WitnessSafeFetch,
  ref: ArtifactRef,
  what: string,
  deps: LocalProverDeps,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const response = await download(net, ref.url, what, signal);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = await deps.sha256Hex(bytes);
  if (digest !== ref.sha256) {
    throw new LocalProofError(
      'ARTIFACT_INTEGRITY',
      `${what} from ${ref.url} has SHA-256 ${digest}, manifest pins ${ref.sha256}`,
    );
  }
  return bytes;
}

interface PublicSnapshot {
  root: string;
  depth: number;
  entries: ReputationEntry[];
}

function parseSnapshot(raw: unknown): PublicSnapshot {
  const snapshot = raw as Partial<PublicSnapshot> | undefined;
  if (
    !snapshot ||
    typeof snapshot.root !== 'string' ||
    !/^\d+$/.test(snapshot.root) ||
    !Array.isArray(snapshot.entries)
  ) {
    throw new LocalProofError(
      'SNAPSHOT_INVALID',
      'Reputation snapshot must be { root: decimal string, depth, entries[] }',
    );
  }
  if (snapshot.depth !== DEFAULT_TREE_DEPTH) {
    throw new LocalProofError(
      'SNAPSHOT_INVALID',
      `Snapshot depth ${String(snapshot.depth)} does not match circuit depth ${DEFAULT_TREE_DEPTH}`,
    );
  }
  for (const entry of snapshot.entries) {
    if (
      !entry ||
      typeof entry.address !== 'string' ||
      !Number.isInteger(entry.score) ||
      entry.score < 0
    ) {
      throw new LocalProofError('SNAPSHOT_INVALID', 'Snapshot contains a malformed entry');
    }
  }
  return { root: snapshot.root, depth: snapshot.depth, entries: snapshot.entries };
}

function validateJobShape(job: LocalProofJob): void {
  if (job?.protocol !== LOCAL_PROVER_PROTOCOL) {
    throw new LocalProofError(
      'UNSUPPORTED_PROTOCOL',
      `Prover protocol ${String(job?.protocol)} is not supported (expected ${LOCAL_PROVER_PROTOCOL})`,
    );
  }
  if (!Number.isInteger(job.threshold) || job.threshold < 0) {
    throw new LocalProofError('PROVER_FAILED', 'Threshold must be a non-negative integer');
  }
  if (typeof job.contextId !== 'string' || !/^\d+$/.test(job.contextId)) {
    throw new LocalProofError('PROVER_FAILED', 'contextId must be a decimal string');
  }
}

function assertCredentials(address: string | undefined): void {
  if (typeof address !== 'string' || address.length === 0) {
    throw new LocalProofError(
      'MISSING_CREDENTIALS',
      'Connect a Stellar wallet before generating a reputation proof',
    );
  }
  try {
    decodeEd25519PublicKey(address);
  } catch {
    // Do not echo the value: it is the private input.
    throw new LocalProofError(
      'MISSING_CREDENTIALS',
      'Connected account is not a valid Stellar ed25519 public key',
    );
  }
}

/**
 * Runs one proof job end to end, inside the worker.
 *
 * Stage order is chosen so the cheap, user-actionable failures (consent, wallet,
 * versions, not in snapshot, below threshold) surface before the multi-megabyte
 * proving key is downloaded or a proof is attempted.
 */
export async function runLocalProof(
  job: LocalProofJob,
  deps: LocalProverDeps,
  options: { signal?: AbortSignal; onStage?: (stage: LocalProofStage) => void } = {},
): Promise<LocalProofResult> {
  const { signal, onStage } = options;
  const now = deps.now ?? Date.now;
  const started = now();

  validateJobShape(job);
  assertConsent(job.consent, { threshold: job.threshold, contextId: job.contextId }, now());
  assertCredentials(job.address);
  checkCancelled(signal);
  onStage?.('consent-checked');

  // Both URLs are fixed by the page; refuse any that smuggle the address out.
  for (const url of [job.manifestUrl, job.snapshotUrl]) {
    if (typeof url !== 'string' || url.length === 0) {
      throw new LocalProofError(
        'ARTIFACT_UNAVAILABLE',
        'Snapshot or manifest URL is not configured',
      );
    }
    if (url.toUpperCase().includes(job.address.toUpperCase())) {
      throw new LocalProofError(
        'NETWORK_POLICY_VIOLATION',
        'Snapshot and manifest URLs must not identify the prover',
      );
    }
  }
  const net = createWitnessSafeFetch(deps.fetch, [job.manifestUrl, job.snapshotUrl]);

  const manifestResponse = await download(net, job.manifestUrl, 'artifact manifest', signal);
  let manifestJson: unknown;
  try {
    manifestJson = await manifestResponse.json();
  } catch {
    throw new LocalProofError('ARTIFACT_INTEGRITY', 'Artifact manifest is not valid JSON');
  }
  const manifest = parseArtifactManifest(manifestJson);
  const wasmRef = { ...manifest.wasm, url: resolveUrl(manifest.wasm.url, job.manifestUrl) };
  const zkeyRef = { ...manifest.zkey, url: resolveUrl(manifest.zkey.url, job.manifestUrl) };
  net.allow(wasmRef.url);
  net.allow(zkeyRef.url);
  checkCancelled(signal);
  onStage?.('manifest-loaded');

  const snapshotResponse = await download(net, job.snapshotUrl, 'reputation snapshot', signal);
  let snapshotJson: unknown;
  try {
    snapshotJson = await snapshotResponse.json();
  } catch {
    throw new LocalProofError('SNAPSHOT_INVALID', 'Reputation snapshot is not valid JSON');
  }
  const snapshotData = parseSnapshot(snapshotJson);
  checkCancelled(signal);
  onStage?.('snapshot-loaded');

  const index = findLeafIndex(snapshotData.entries, job.address);
  if (index === -1) {
    throw new LocalProofError(
      'MISSING_CREDENTIALS',
      `Connected account has no entry in reputation snapshot ${snapshotData.root}`,
    );
  }
  const score = snapshotData.entries.find((entry) => entry.address === job.address)!.score;
  if (!(score > job.threshold)) {
    throw new LocalProofError(
      'THRESHOLD_NOT_MET',
      `Trust Score in snapshot ${snapshotData.root} does not exceed threshold ${job.threshold}`,
    );
  }

  const hash = await deps.buildHash();
  checkCancelled(signal);
  const tree = buildSnapshot(hash, snapshotData.entries);
  if (tree.root.toString() !== snapshotData.root) {
    throw new LocalProofError(
      'SNAPSHOT_INVALID',
      `Snapshot entries rebuild to a different root than the published ${snapshotData.root}`,
    );
  }
  const input = toCircuitInput({
    address: job.address,
    score,
    threshold: job.threshold,
    contextId: BigInt(job.contextId),
    path: merklePath(tree, index),
  });
  checkCancelled(signal);
  onStage?.('witness-built');

  const [wasm, zkey] = await Promise.all([
    downloadVerified(net, wasmRef, 'witness generator (wasm)', deps, signal),
    downloadVerified(net, zkeyRef, 'proving key (zkey)', deps, signal),
  ]);
  checkCancelled(signal);
  onStage?.('artifacts-loaded');

  onStage?.('proving');
  let output: { proof: Groth16Proof; publicSignals: string[] };
  try {
    output = await deps.prove(input, wasm, zkey);
  } catch {
    checkCancelled(signal);
    // snarkjs errors can quote witness values; report a fixed message instead.
    throw new LocalProofError(
      'PROVER_FAILED',
      `Groth16 proving failed for circuit ${manifest.circuit} ${manifest.circuitVersion}`,
    );
  }
  checkCancelled(signal);

  if (output.publicSignals.length !== PUBLIC_SIGNAL_ORDER.length) {
    throw new LocalProofError(
      'PROVER_FAILED',
      `Prover emitted ${output.publicSignals.length} public signals, expected ${PUBLIC_SIGNAL_ORDER.length}`,
    );
  }
  onStage?.('done');

  return {
    proof: output.proof,
    publicSignals: output.publicSignals,
    diagnostics: {
      protocol: LOCAL_PROVER_PROTOCOL,
      manifestVersion: manifest.manifestVersion,
      circuit: manifest.circuit,
      circuitVersion: manifest.circuitVersion,
      snapshotRoot: snapshotData.root,
      requests: net.requests.map((request) => ({ ...request })),
      durationMs: now() - started,
    },
  };
}
