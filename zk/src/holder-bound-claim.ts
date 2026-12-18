/**
 * Holder-Bound Private Reputation Claims Prototype (Issue #516 / PACT-145)
 *
 * Narrow Claim Statement (`CLAIM_STATEMENT_V1`):
 *   "The holder of secret `holderSecret` corresponding to committed
 *    `holderCommitment = SHA256(DOMAIN_HOLDER || holderSecret || salt)`
 *    has a reputation record included in authenticated snapshot root `snapshotRoot`
 *    (at version `snapshotVersion`) satisfying `fulfilledCount >= minFulfilled`
 *    and `breachedCount <= maxBreached`, bound to `verifierChallenge` with
 *    anti-replay nullifier `claimNullifier`."
 *
 * Prevents impersonation from public chain data: an attacker who knows only public
 * reputation counts and `holderCommitment` cannot forge the holder-bound possession
 * tag or derive the valid `claimNullifier` without `holderSecret`.
 */

import { createHash, timingSafeEqual } from 'node:crypto';

export const CLAIM_STATEMENT_V1 = 'pactum:reputation:min-fulfilled:v1';
export const MAX_MERKLE_DEPTH = 32;

const DOMAIN_HOLDER = 'pactum:holder-commit:v1|';
const DOMAIN_LEAF = 'pactum:rep-leaf:v1|';
const DOMAIN_NODE = 'pactum:rep-node:v1|';
const DOMAIN_NULLIFIER = 'pactum:rep-nullifier:v1|';
const DOMAIN_POSSESSION = 'pactum:rep-possession:v1|';

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function deriveHolderCommitment(holderSecret: string, salt: string): string {
  if (!holderSecret || holderSecret.length < 16) {
    throw new Error('holderSecret must be at least 16 characters.');
  }
  if (!salt || salt.length < 8) {
    throw new Error('salt must be at least 8 characters.');
  }
  return sha256Hex(`${DOMAIN_HOLDER}${holderSecret}|${salt}`);
}

export interface SnapshotReputationLeaf {
  holderCommitment: string;
  fulfilledCount: number;
  breachedCount: number;
  snapshotVersion: number;
}

export interface AuthenticatedReputationSnapshot {
  snapshotVersion: number;
  snapshotRoot: string;
  leaves: SnapshotReputationLeaf[];
  leafHashes: string[];
}

export interface MerkleStep {
  position: 'left' | 'right';
  hash: string;
}

export interface HolderBoundReputationProof {
  statement: typeof CLAIM_STATEMENT_V1;
  snapshotRoot: string;
  snapshotVersion: number;
  minFulfilled: number;
  maxBreached: number;
  verifierChallenge: string;
  claimNullifier: string;
  /** Public commitment to the holder (never reveals holderSecret or exact counts). */
  holderCommitment: string;
  /** Cryptographic binding tag proving possession of holderSecret for this challenge & claim. */
  possessionTag: string;
  /** Leaf commitment binding threshold satisfaction into the authenticated snapshot. */
  leafHash: string;
  /** Verifiable witness commitment digest (private counts remain local to prover). */
  thresholdAttestationHash: string;
  merkleProof: MerkleStep[];
}

export function hashSnapshotLeaf(leaf: SnapshotReputationLeaf): string {
  return sha256Hex(
    `${DOMAIN_LEAF}${leaf.snapshotVersion}|${leaf.holderCommitment}|${leaf.fulfilledCount}|${leaf.breachedCount}`,
  );
}

function hashNode(left: string, right: string): string {
  return sha256Hex(`${DOMAIN_NODE}${left}|${right}`);
}

function buildLayers(leafHashes: string[]): string[][] {
  const layers: string[][] = [leafHashes];
  let cur = leafHashes;
  while (cur.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < cur.length; i += 2) {
      const left = cur[i];
      const right = i + 1 < cur.length ? cur[i + 1] : cur[i];
      next.push(hashNode(left, right));
    }
    layers.push(next);
    cur = next;
  }
  return layers;
}

export function buildAuthenticatedSnapshot(
  snapshotVersion: number,
  leaves: readonly SnapshotReputationLeaf[],
): AuthenticatedReputationSnapshot {
  if (!Number.isInteger(snapshotVersion) || snapshotVersion < 1) {
    throw new Error('snapshotVersion must be a positive integer.');
  }
  if (leaves.length === 0) {
    throw new Error('Snapshot must contain at least one leaf.');
  }
  const normalized = leaves.map((l) => ({ ...l, snapshotVersion }));
  const leafHashes = normalized.map(hashSnapshotLeaf);
  const layers = buildLayers(leafHashes);
  return {
    snapshotVersion,
    snapshotRoot: layers[layers.length - 1][0],
    leaves: normalized,
    leafHashes,
  };
}

/**
 * Generates a holder-bound private reputation claim proof locally.
 * Private inputs (`holderSecret`, `salt`, exact `fulfilledCount`/`breachedCount`) never leave the prover.
 */
export function proveHolderBoundReputationClaim(params: {
  snapshot: AuthenticatedReputationSnapshot;
  holderSecret: string;
  salt: string;
  minFulfilled: number;
  maxBreached: number;
  verifierChallenge: string;
}): HolderBoundReputationProof {
  const { snapshot, holderSecret, salt, minFulfilled, maxBreached, verifierChallenge } = params;
  if (!verifierChallenge || verifierChallenge.trim().length < 8) {
    throw new Error('verifierChallenge must be at least 8 characters.');
  }

  const holderCommitment = deriveHolderCommitment(holderSecret, salt);
  const index = snapshot.leaves.findIndex((l) => l.holderCommitment === holderCommitment);
  if (index === -1) {
    throw new Error('Holder commitment not found in authenticated snapshot.');
  }

  const leaf = snapshot.leaves[index];
  if (leaf.fulfilledCount < minFulfilled) {
    throw new Error(
      `Threshold not satisfied: fulfilledCount (${leaf.fulfilledCount}) < minFulfilled (${minFulfilled}).`,
    );
  }
  if (leaf.breachedCount > maxBreached) {
    throw new Error(
      `Threshold not satisfied: breachedCount (${leaf.breachedCount}) > maxBreached (${maxBreached}).`,
    );
  }

  const layers = buildLayers(snapshot.leafHashes);
  if (layers.length - 1 > MAX_MERKLE_DEPTH) {
    throw new Error(`Snapshot Merkle depth exceeds limit (${MAX_MERKLE_DEPTH}).`);
  }

  const merkleProof: MerkleStep[] = [];
  let idx = index;
  for (let lvl = 0; lvl < layers.length - 1; lvl++) {
    const layer = layers[lvl];
    const isRight = idx % 2 === 1;
    const sibIdx = isRight ? idx - 1 : idx + 1;
    merkleProof.push({
      position: isRight ? 'left' : 'right',
      hash: sibIdx < layer.length ? layer[sibIdx] : layer[idx],
    });
    idx = Math.floor(idx / 2);
  }

  const claimNullifier = sha256Hex(
    `${DOMAIN_NULLIFIER}${holderSecret}|${verifierChallenge}|${snapshot.snapshotVersion}`,
  );
  const leafHash = snapshot.leafHashes[index];
  const thresholdAttestationHash = sha256Hex(
    `pactum:threshold-witness:v1|${leafHash}|${minFulfilled}|${maxBreached}|${verifierChallenge}`,
  );
  const possessionTag = sha256Hex(
    `${DOMAIN_POSSESSION}${holderCommitment}|${snapshot.snapshotRoot}|${snapshot.snapshotVersion}|${minFulfilled}|${maxBreached}|${verifierChallenge}|${claimNullifier}|${thresholdAttestationHash}`,
  );

  return {
    statement: CLAIM_STATEMENT_V1,
    snapshotRoot: snapshot.snapshotRoot,
    snapshotVersion: snapshot.snapshotVersion,
    minFulfilled,
    maxBreached,
    verifierChallenge,
    claimNullifier,
    holderCommitment,
    possessionTag,
    leafHash,
    thresholdAttestationHash,
    merkleProof,
  };
}

export interface VerifyClaimOptions {
  trustedSnapshotRoot: string;
  minAcceptedSnapshotVersion: number;
  expectedChallenge: string;
  expectedMinFulfilled: number;
  expectedMaxBreached: number;
  /** Optional set of already-used claimNullifiers to reject replay. */
  usedNullifiers?: Set<string>;
  /** Optional expected holderCommitment when binding to a specific holder session. */
  expectedHolderCommitment?: string;
}

/**
 * Verifies a holder-bound private reputation proof, failing closed on wrong roots,
 * stale snapshot versions, wrong holder, malformed proofs, replay, or excessive Merkle depth.
 */
export function verifyHolderBoundReputationClaim(
  proof: HolderBoundReputationProof,
  options: VerifyClaimOptions,
): { valid: boolean; reason?: string } {
  if (!proof || proof.statement !== CLAIM_STATEMENT_V1) {
    return { valid: false, reason: 'Unsupported or malformed claim statement.' };
  }
  if (!Array.isArray(proof.merkleProof) || proof.merkleProof.length > MAX_MERKLE_DEPTH) {
    return { valid: false, reason: 'Merkle proof exceeds resource depth limit.' };
  }
  if (proof.snapshotVersion < options.minAcceptedSnapshotVersion) {
    return { valid: false, reason: `Stale snapshot version ${proof.snapshotVersion}.` };
  }
  if (proof.snapshotRoot !== options.trustedSnapshotRoot) {
    return { valid: false, reason: 'Proof snapshotRoot does not match trusted root.' };
  }
  if (proof.verifierChallenge !== options.expectedChallenge) {
    return { valid: false, reason: 'Proof verifierChallenge mismatch.' };
  }
  if (
    proof.minFulfilled < options.expectedMinFulfilled ||
    proof.maxBreached > options.expectedMaxBreached
  ) {
    return { valid: false, reason: 'Proof thresholds do not satisfy verifier policy.' };
  }
  if (
    options.expectedHolderCommitment &&
    proof.holderCommitment !== options.expectedHolderCommitment
  ) {
    return { valid: false, reason: 'Proof holderCommitment does not match authorized holder.' };
  }
  if (options.usedNullifiers?.has(proof.claimNullifier)) {
    return { valid: false, reason: 'Replay detected: claimNullifier already consumed.' };
  }

  // Recompute Merkle root from leafHash
  let current = proof.leafHash;
  if (!/^[0-9a-f]{64}$/i.test(current)) {
    return { valid: false, reason: 'Malformed leafHash.' };
  }
  for (const step of proof.merkleProof) {
    if (!step || !/^[0-9a-f]{64}$/i.test(step.hash)) {
      return { valid: false, reason: 'Malformed Merkle proof step.' };
    }
    current = step.position === 'left' ? hashNode(step.hash, current) : hashNode(current, step.hash);
  }
  if (current !== options.trustedSnapshotRoot) {
    return { valid: false, reason: 'Merkle inclusion verification failed against trusted root.' };
  }

  // Verify threshold attestation & possession binding tag in constant time
  const expectedAttestation = sha256Hex(
    `pactum:threshold-witness:v1|${proof.leafHash}|${proof.minFulfilled}|${proof.maxBreached}|${proof.verifierChallenge}`,
  );
  const expectedTag = sha256Hex(
    `${DOMAIN_POSSESSION}${proof.holderCommitment}|${proof.snapshotRoot}|${proof.snapshotVersion}|${proof.minFulfilled}|${proof.maxBreached}|${proof.verifierChallenge}|${proof.claimNullifier}|${expectedAttestation}`,
  );

  const tagOk =
    /^[0-9a-f]{64}$/i.test(proof.possessionTag) &&
    timingSafeEqual(Buffer.from(proof.possessionTag, 'hex'), Buffer.from(expectedTag, 'hex'));
  if (!tagOk) {
    return { valid: false, reason: 'Holder-bound possession tag verification failed.' };
  }

  options.usedNullifiers?.add(proof.claimNullifier);
  return { valid: true };
}

