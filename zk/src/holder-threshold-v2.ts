import * as snarkjs from 'snarkjs';
import type { CircuitArtifact, Groth16Proof } from './prove.ts';
import type { PoseidonHash } from './tree.ts';

export const HOLDER_THRESHOLD_V2 = 'pactum:holder-threshold:poseidon:v2' as const;
export const HOLDER_THRESHOLD_DEPTH = 16;
export const HOLDER_THRESHOLD_SIGNALS = [
  'claimNullifier', 'root', 'snapshotVersion', 'holderCommitment',
  'minFulfilled', 'maxBreached', 'contextId',
] as const;
export const BN254_SCALAR =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const U32_MAX = 0xffff_ffff;

function field(value: bigint, label: string): bigint {
  if (typeof value !== 'bigint' || value < 0n || value >= BN254_SCALAR) {
    throw new Error(`Invalid field: ${label}`);
  }
  return value;
}

function u32(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > U32_MAX) {
    throw new Error(`Invalid u32: ${label}`);
  }
  return value;
}

export function holderCommitmentV2(hash: PoseidonHash, secret: bigint, salt: bigint): bigint {
  if (field(secret, 'secret') === 0n || field(salt, 'salt') === 0n) {
    throw new Error('Secret and salt must be nonzero');
  }
  return hash([14701n, secret, salt]);
}

export interface HolderLeafV2 {
  holderCommitment: bigint;
  fulfilledCount: number;
  breachedCount: number;
  snapshotVersion: number;
}

export function holderLeafV2(hash: PoseidonHash, leaf: HolderLeafV2): bigint {
  if (u32(leaf.snapshotVersion, 'snapshotVersion') === 0) throw new Error('Invalid snapshot version');
  return hash([
    14702n, field(leaf.holderCommitment, 'holderCommitment'),
    BigInt(u32(leaf.fulfilledCount, 'fulfilledCount')),
    BigInt(u32(leaf.breachedCount, 'breachedCount')), BigInt(leaf.snapshotVersion),
  ]);
}

export interface HolderWitnessV2 extends HolderLeafV2 {
  holderSecret: bigint;
  salt: bigint;
  root: bigint;
  minFulfilled: number;
  maxBreached: number;
  contextId: bigint;
  pathElements: bigint[];
  pathIndices: number[];
}

/** Local only. The returned object contains private witness data. */
export function holderCircuitInputV2(w: HolderWitnessV2): Record<string, string | string[]> {
  if (u32(w.snapshotVersion, 'snapshotVersion') === 0) throw new Error('Invalid snapshot version');
  if (w.pathElements.length !== HOLDER_THRESHOLD_DEPTH || w.pathIndices.length !== HOLDER_THRESHOLD_DEPTH ||
      w.pathIndices.some((i) => i !== 0 && i !== 1)) throw new Error('Invalid Merkle path');
  if (field(w.holderSecret, 'secret') === 0n || field(w.salt, 'salt') === 0n) {
    throw new Error('Secret and salt must be nonzero');
  }
  return {
    root: field(w.root, 'root').toString(), snapshotVersion: String(w.snapshotVersion),
    holderCommitment: field(w.holderCommitment, 'holderCommitment').toString(),
    minFulfilled: String(u32(w.minFulfilled, 'minFulfilled')),
    maxBreached: String(u32(w.maxBreached, 'maxBreached')),
    contextId: field(w.contextId, 'contextId').toString(),
    holderSecret: w.holderSecret.toString(), salt: w.salt.toString(),
    fulfilledCount: String(u32(w.fulfilledCount, 'fulfilledCount')),
    breachedCount: String(u32(w.breachedCount, 'breachedCount')),
    pathElements: w.pathElements.map((x) => field(x, 'pathElement').toString()),
    pathIndices: w.pathIndices.map(String),
  };
}

export async function proveHolderThresholdV2(
  witness: HolderWitnessV2,
  artifacts: { wasm: CircuitArtifact; zkey: CircuitArtifact },
): Promise<{ proof: Groth16Proof; publicSignals: string[] }> {
  return snarkjs.groth16.fullProve(holderCircuitInputV2(witness), artifacts.wasm, artifacts.zkey);
}

export interface HolderVerifierPolicyV2 {
  /** Loaded from an authenticated, fresh snapshot authority, never from the proof. */
  root: bigint;
  snapshotVersion: number;
  holderCommitment: bigint;
  minFulfilled: number;
  maxBreached: number;
  /** Derived by the verifier from its network, registry, policy and fresh session. */
  contextId: bigint;
  /** Trusted, pinned v2 verification key. Never accept a key from the prover. */
  verificationKey: object;
  /** Atomically consume (contextId, nullifier); false means already used. */
  consumeNullifier: (contextId: bigint, nullifier: bigint) => Promise<boolean>;
}

const BN254_BASE =
  21888242871839275222246405745257275088696311157297823662689037894645226208583n;

function canonicalDecimal(value: unknown, modulus: bigint): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value) &&
    BigInt(value) < modulus;
}

function validProofShape(value: unknown): value is Groth16Proof {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<Groth16Proof>;
  const row = (x: unknown): boolean => Array.isArray(x) && x.length === 3 &&
    x.every((v) => canonicalDecimal(v, BN254_BASE));
  return p.protocol === 'groth16' && p.curve === 'bn128' &&
    row(p.pi_a) && row(p.pi_c) && Array.isArray(p.pi_b) && p.pi_b.length === 3 &&
    p.pi_b.every((r) => Array.isArray(r) && r.length === 2 &&
      r.every((v) => canonicalDecimal(v, BN254_BASE)));
}

export type HolderVerificationV2 =
  | { valid: true; nullifier: bigint }
  | { valid: false; reason: string };

/**
 * Verify against caller-owned authority and session policy. Consumption must
 * be atomic in a shared durable store when multiple verifier instances exist.
 */
export async function verifyHolderThresholdV2(
  submission: { proof: unknown; publicSignals: unknown },
  policy: HolderVerifierPolicyV2,
): Promise<HolderVerificationV2> {
  const reject = (reason: string): HolderVerificationV2 => ({ valid: false, reason });
  try {
    const key = policy.verificationKey as {
      protocol?: unknown; curve?: unknown; nPublic?: unknown; IC?: unknown;
    };
    if (!key || key.protocol !== 'groth16' || key.curve !== 'bn128' ||
        key.nPublic !== HOLDER_THRESHOLD_SIGNALS.length || !Array.isArray(key.IC) ||
        key.IC.length !== HOLDER_THRESHOLD_SIGNALS.length + 1) {
      return reject('Invalid verification key');
    }
    field(policy.root, 'root');
    field(policy.holderCommitment, 'holderCommitment');
    field(policy.contextId, 'contextId');
    if (!u32(policy.snapshotVersion, 'snapshotVersion')) return reject('Invalid policy');
    u32(policy.minFulfilled, 'minFulfilled');
    u32(policy.maxBreached, 'maxBreached');
    if (!submission || !validProofShape(submission.proof) ||
        !Array.isArray(submission.publicSignals) ||
        submission.publicSignals.length !== HOLDER_THRESHOLD_SIGNALS.length ||
        !submission.publicSignals.every((v) => canonicalDecimal(v, BN254_SCALAR))) {
      return reject('Malformed proof');
    }
    const [nullifier, root, version, holder, min, max, context] =
      (submission.publicSignals as string[]).map(BigInt);
    if (root !== policy.root || version !== BigInt(policy.snapshotVersion) ||
        holder !== policy.holderCommitment || min !== BigInt(policy.minFulfilled) ||
        max !== BigInt(policy.maxBreached) || context !== policy.contextId) {
      return reject('Claim does not match trusted policy');
    }
    if (!await snarkjs.groth16.verify(policy.verificationKey, submission.publicSignals, submission.proof)) {
      return reject('Invalid proof');
    }
    if (!await policy.consumeNullifier(context, nullifier)) return reject('Replay rejected');
    return { valid: true, nullifier };
  } catch {
    return reject('Verification or replay store unavailable');
  }
}

export interface HolderContextV2 {
  network: string;
  registry: string;
  eligibility: string;
  sessionNonce: string;
  root: bigint;
  snapshotVersion: number;
  minFulfilled: number;
  maxBreached: number;
}

/** Derive from verifier-owned values. The nonce must be fresh and unpredictable. */
export async function deriveHolderContextV2(context: HolderContextV2): Promise<bigint> {
  for (const value of [context.network, context.registry, context.eligibility, context.sessionNonce]) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 256) {
      throw new Error('Invalid context component');
    }
  }
  if (!u32(context.snapshotVersion, 'snapshotVersion')) throw new Error('Invalid snapshot version');
  const encoded = JSON.stringify([
    HOLDER_THRESHOLD_V2, context.network, context.registry, context.eligibility,
    field(context.root, 'root').toString(), context.snapshotVersion,
    u32(context.minFulfilled, 'minFulfilled'), u32(context.maxBreached, 'maxBreached'),
    context.sessionNonce,
  ]);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(encoded));
  // The first 248 bits fit in the BN254 scalar field without reduction.
  return BigInt('0x' + Array.from(new Uint8Array(digest).slice(0, 31),
    (byte) => byte.toString(16).padStart(2, '0')).join(''));
}
