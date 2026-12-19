/**
 * Strict proof verification and replay policy (PACT-149, issue #468).
 *
 * `verifyTrustThresholdProof` checks that a Groth16 proof is valid for the
 * public signals the verifier cares about. That is necessary but not
 * sufficient for an authorization decision:
 *
 * - A valid proof can be **replayed**: presented again later, or by someone
 *   who captured it, for the same right. Proofs must be single-use.
 * - A proof against an **obsolete snapshot root** must stop working once the
 *   snapshot it was made against expires, even if it was valid when issued.
 * - Public signals are field elements; values outside the BN254 scalar
 *   field, non-canonical encodings, or a threshold outside the score range
 *   are malformed and must fail closed before any pairing check.
 *
 * This module layers that policy on top of the base verifier. Everything
 * fails closed with a reason string that never echoes proof material.
 */

import {
  parsePublicSignals,
  verifyTrustThresholdProof,
  type PublicSignals,
  type VerificationResult,
  type VerifyRequest,
} from './verify.ts';

/** BN254 (alt_bn128) scalar field modulus; public signals must be below it. */
export const BN254_FIELD_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

/** Highest threshold that can ever be meaningful (Trust Score ceiling). */
export const MAX_PROVABLE_THRESHOLD = 1000n;

/** A snapshot root the verifier accepts, and when it stops being accepted. */
export interface AcceptedRoot {
  root: bigint;
  /** Epoch milliseconds after which proofs against this root are obsolete. */
  expiresAt: number;
}

export interface ReplayGuardOptions {
  /** How long a consumed proof fingerprint is remembered. */
  ttlMs: number;
  /** Hard cap on remembered fingerprints; oldest are evicted first. */
  maxEntries?: number;
  /** Clock injection for tests. */
  now?: () => number;
}

interface ReplayEntry {
  audience: string;
  recordedAt: number;
}

/**
 * Single-use proof registry. A proof fingerprint may be recorded exactly
 * once within the TTL window; a second presentation is a replay, whoever
 * presents it and whichever audience they present it to.
 */
export class ReplayGuard {
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #now: () => number;
  readonly #seen = new Map<string, ReplayEntry>();

  constructor(options: ReplayGuardOptions) {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) {
      throw new RangeError('ReplayGuard ttlMs must be a positive number');
    }
    this.#ttlMs = options.ttlMs;
    this.#maxEntries = options.maxEntries ?? 100_000;
    this.#now = options.now ?? Date.now;
  }

  /** Number of live (unexpired) fingerprints currently remembered. */
  get size(): number {
    this.#prune();
    return this.#seen.size;
  }

  /** True if this fingerprint was already consumed and has not expired. */
  has(fingerprint: string): boolean {
    this.#prune();
    return this.#seen.has(fingerprint);
  }

  /**
   * Record a consumed proof. Returns `false` (and records nothing new) if
   * the fingerprint is a replay of a live entry.
   */
  checkAndRecord(fingerprint: string, audience: string): boolean {
    this.#prune();
    if (this.#seen.has(fingerprint)) return false;
    this.#seen.set(fingerprint, { audience, recordedAt: this.#now() });
    while (this.#seen.size > this.#maxEntries) {
      const oldest = this.#seen.keys().next().value;
      if (oldest === undefined) break;
      this.#seen.delete(oldest);
    }
    return true;
  }

  #prune(): void {
    const cutoff = this.#now() - this.#ttlMs;
    for (const [fingerprint, entry] of this.#seen) {
      if (entry.recordedAt <= cutoff) this.#seen.delete(fingerprint);
    }
  }
}

/**
 * Canonical fingerprint of a proof + public signals, for replay detection.
 * SHA-256 over the canonical JSON encoding; the fingerprint reveals nothing
 * about the private witness.
 */
export async function proofFingerprint(
  proof: unknown,
  publicSignals: string[],
): Promise<string> {
  const canonical = JSON.stringify({ proof, publicSignals });
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonical),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Strict public-signal validation: canonical decimal encodings, every value
 * inside the BN254 scalar field, `aboveThreshold` boolean, and the
 * threshold inside the provable score range. Returns a reason or null.
 */
export function strictSignalError(publicSignals: string[]): string | null {
  let signals: PublicSignals;
  try {
    signals = parsePublicSignals(publicSignals);
  } catch (error) {
    return (error as Error).message;
  }
  for (const raw of publicSignals) {
    if (!/^(0|[1-9][0-9]*)$/.test(raw)) {
      return 'Public signals must be canonical decimal field elements';
    }
  }
  for (const value of [
    signals.aboveThreshold,
    signals.root,
    signals.threshold,
    signals.contextId,
  ]) {
    if (value < 0n || value >= BN254_FIELD_MODULUS) {
      return 'Public signal outside the BN254 scalar field';
    }
  }
  if (signals.aboveThreshold !== 0n && signals.aboveThreshold !== 1n) {
    return 'aboveThreshold must be boolean';
  }
  if (signals.threshold > MAX_PROVABLE_THRESHOLD) {
    return 'Proven threshold is outside the provable score range';
  }
  return null;
}

export interface StrictVerifyRequest extends Omit<VerifyRequest, 'expectedRoot'> {
  /**
   * Roots currently accepted, each with its own expiry. A proof against a
   * root that is absent or expired is obsolete and rejected. (Supersedes
   * the single `expectedRoot` of the base verifier.)
   */
  acceptedRoots: AcceptedRoot[];
  /** Audience this proof is being presented to (recorded with the replay entry). */
  audience: string;
  /** Single-use registry; a successfully verified proof is consumed. */
  replayGuard: ReplayGuard;
  /** Clock injection for tests (epoch milliseconds). */
  now?: () => number;
  /**
   * Verification function injection for tests; defaults to the base
   * verifier (which performs the Groth16 pairing check).
   */
  verifyFn?: (request: VerifyRequest) => Promise<VerificationResult>;
}

/**
 * Verify a threshold proof under the strict policy: canonical in-field
 * signals, a live (non-obsolete) snapshot root, the expected context /
 * audience binding, the Groth16 check, and single-use replay protection.
 *
 * The proof is consumed only after every check passes, so a rejected
 * presentation does not burn a legitimate proof.
 */
export async function verifyTrustThresholdProofStrict(
  request: StrictVerifyRequest,
): Promise<VerificationResult> {
  const now = (request.now ?? Date.now)();

  const signalError = strictSignalError(request.publicSignals);
  if (signalError) return { valid: false, reason: signalError };

  const signals = parsePublicSignals(request.publicSignals);

  const accepted = request.acceptedRoots.find((r) => r.root === signals.root);
  if (!accepted) {
    return { valid: false, reason: 'Proof is against an unknown snapshot root' };
  }
  if (accepted.expiresAt <= now) {
    return { valid: false, reason: 'Proof is against an obsolete snapshot root' };
  }
  if (!request.audience) {
    return { valid: false, reason: 'An audience is required to verify a proof' };
  }

  const fingerprint = await proofFingerprint(request.proof, request.publicSignals);
  if (request.replayGuard.has(fingerprint)) {
    return { valid: false, reason: 'Proof has already been used (replay)' };
  }

  const verify = request.verifyFn ?? verifyTrustThresholdProof;
  const result = await verify({
    proof: request.proof,
    publicSignals: request.publicSignals,
    verificationKey: request.verificationKey,
    expectedRoot: signals.root,
    minThreshold: request.minThreshold,
    expectedContextId: request.expectedContextId,
  });
  if (!result.valid) return result;

  if (!request.replayGuard.checkAndRecord(fingerprint, request.audience)) {
    return { valid: false, reason: 'Proof has already been used (replay)' };
  }
  return result;
}
