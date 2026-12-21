/**
 * Fail-closed Authenticated Snapshot Verifier (Issue #517).
 *
 * Enforces:
 * 1. Resource limits (payload size, Merkle depth, bounded nullifier tracking).
 * 2. Structural proof validation (rejects malformed proofs).
 * 3. Root authentication & domain binding (network, registry, schema, epoch, eligibility def).
 * 4. Freshness & revocation policy (rejects stale versions, expired ledgers, revoked roots).
 * 5. Holder binding & Merkle inclusion (rejects wrong holder and hostile witnesses).
 * 6. Replay protection (O(1) nullifier set scoped to boundRoot).
 */
import { computeBoundRoot, computeLeafHash, hashPair, isHex64 } from './binder.ts';
import {
  MAX_MERKLE_DEPTH,
  MAX_PROOF_BYTES,
  MAX_TRACKED_NULLIFIERS,
  type AuthenticatedSnapshot,
  type FreshnessPolicy,
  type SnapshotClaimProof,
  type SnapshotDomainBinding,
  type SnapshotVerificationResult,
} from './types.ts';

export class SnapshotClaimVerifier {
  private readonly consumedNullifiers = new Set<string>();

  /**
   * Verifies a claim proof against an authenticated on-chain snapshot and freshness policy.
   * Time complexity: O(D) where D <= MAX_MERKLE_DEPTH (32), effectively O(1).
   */
  verify(params: {
    readonly expectedDomain: SnapshotDomainBinding;
    readonly snapshot: AuthenticatedSnapshot | null;
    readonly policy: FreshnessPolicy;
    readonly proof: SnapshotClaimProof;
  }): SnapshotVerificationResult {
    const { expectedDomain, snapshot, policy, proof } = params;

    // 1. Resource limits
    const serializedSize = Buffer.byteLength(JSON.stringify(proof), 'utf8');
    if (serializedSize > MAX_PROOF_BYTES) {
      return {
        valid: false,
        code: 'RESOURCE_LIMIT_EXCEEDED',
        reason: `Proof payload (${serializedSize} bytes) exceeds MAX_PROOF_BYTES (${MAX_PROOF_BYTES}).`,
      };
    }
    if (!Array.isArray(proof.merklePath) || proof.merklePath.length > MAX_MERKLE_DEPTH) {
      return {
        valid: false,
        code: 'RESOURCE_LIMIT_EXCEEDED',
        reason: `Merkle path depth exceeds MAX_MERKLE_DEPTH (${MAX_MERKLE_DEPTH}).`,
      };
    }

    // 2. Malformed proof checks
    if (
      !Number.isInteger(proof.snapshotVersion) ||
      proof.snapshotVersion <= 0 ||
      typeof proof.holderAddress !== 'string' ||
      proof.holderAddress.trim().length < 10 ||
      !isHex64(proof.claimedBoundRoot) ||
      !isHex64(proof.stateCommitment) ||
      !isHex64(proof.leafHash) ||
      typeof proof.claimNullifier !== 'string' ||
      proof.claimNullifier.trim().length < 8
    ) {
      return {
        valid: false,
        code: 'MALFORMED_PROOF',
        reason: 'Proof contains missing or malformed fields.',
      };
    }

    for (const step of proof.merklePath) {
      if (!step || !isHex64(step.hash) || (step.position !== 'left' && step.position !== 'right')) {
        return {
          valid: false,
          code: 'MALFORMED_PROOF',
          reason: 'Merkle path contains malformed sibling entries.',
        };
      }
    }

    // 3. Snapshot existence, revocation, and freshness policy
    if (!snapshot) {
      return {
        valid: false,
        code: 'UNKNOWN_SNAPSHOT',
        reason: `Snapshot version ${proof.snapshotVersion} is not anchored.`,
      };
    }
    if (snapshot.revoked) {
      return {
        valid: false,
        code: 'SNAPSHOT_REVOKED',
        reason: `Snapshot version ${snapshot.version} has been revoked by root authority.`,
      };
    }
    if (snapshot.version < policy.minAcceptedVersion || proof.snapshotVersion !== snapshot.version) {
      return {
        valid: false,
        code: 'STALE_VERSION',
        reason: `Snapshot version ${proof.snapshotVersion} does not satisfy minimum version ${policy.minAcceptedVersion}.`,
      };
    }
    const age = policy.currentLedger - snapshot.publishedLedger;
    if (
      policy.currentLedger > snapshot.expiresAtLedger ||
      age < 0 ||
      age > policy.maxSnapshotAgeLedgers
    ) {
      return {
        valid: false,
        code: 'SNAPSHOT_EXPIRED',
        reason: `Snapshot version ${snapshot.version} is stale at ledger ${policy.currentLedger}.`,
      };
    }

    // 4. Domain binding check (network, registry, schema, epoch, eligibility definition)
    if (
      snapshot.domain.networkId !== expectedDomain.networkId ||
      snapshot.domain.registryId !== expectedDomain.registryId ||
      snapshot.domain.schemaVersion !== expectedDomain.schemaVersion ||
      snapshot.domain.epoch !== expectedDomain.epoch ||
      snapshot.domain.eligibilityDefinitionHash !== expectedDomain.eligibilityDefinitionHash
    ) {
      return {
        valid: false,
        code: 'DOMAIN_MISMATCH',
        reason: 'Anchored snapshot domain does not match expected network/registry/schema/epoch/eligibility definition.',
      };
    }

    // 5. Bound root verification
    const recomputedBoundRoot = computeBoundRoot(snapshot.domain, snapshot.merkleRoot);
    if (
      recomputedBoundRoot !== snapshot.boundRoot ||
      proof.claimedBoundRoot !== recomputedBoundRoot
    ) {
      return {
        valid: false,
        code: 'WRONG_ROOT',
        reason: 'Claimed bound root does not match authenticated snapshot root.',
      };
    }

    // 6. Holder binding (prevents witness substitution across holders)
    const expectedLeaf = computeLeafHash(proof.holderAddress, proof.stateCommitment);
    if (proof.leafHash !== expectedLeaf) {
      return {
        valid: false,
        code: 'WRONG_HOLDER',
        reason: 'Leaf commitment does not match claimed holder address and state commitment.',
      };
    }

    // 7. Merkle inclusion check (rejects hostile witnesses)
    let acc = proof.leafHash;
    for (const step of proof.merklePath) {
      acc = step.position === 'left' ? hashPair(step.hash, acc) : hashPair(acc, step.hash);
    }
    if (acc !== snapshot.merkleRoot) {
      return {
        valid: false,
        code: 'HOSTILE_WITNESS',
        reason: 'Merkle inclusion proof failed against authenticated snapshot merkleRoot.',
      };
    }

    // 8. Replay protection
    const nullifierKey = `${recomputedBoundRoot}:${proof.claimNullifier}`;
    if (this.consumedNullifiers.has(nullifierKey)) {
      return {
        valid: false,
        code: 'REPLAY_DETECTED',
        reason: 'Claim nullifier has already been consumed for this snapshot.',
      };
    }

    if (this.consumedNullifiers.size >= MAX_TRACKED_NULLIFIERS) {
      const oldest = this.consumedNullifiers.values().next().value;
      if (oldest !== undefined) this.consumedNullifiers.delete(oldest);
    }
    this.consumedNullifiers.add(nullifierKey);

    return {
      valid: true,
      snapshotVersion: snapshot.version,
      boundRoot: recomputedBoundRoot,
      holderAddress: proof.holderAddress.trim().toUpperCase(),
      claimNullifier: proof.claimNullifier,
    };
  }
}
