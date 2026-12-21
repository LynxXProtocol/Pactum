/**
 * Domain-separated root binder and reproducible snapshot evidence builder (Issue #517).
 *
 * Complexity:
 * - `computeBoundRoot`: O(1) time and space (fixed-field canonical SHA-256).
 * - `buildReproducibleSnapshot`: O(M log M) to sort entries + O(M) Merkle tree construction.
 */
import crypto from 'node:crypto';
import {
  MAX_MERKLE_DEPTH,
  SNAPSHOT_DOMAIN_TAG,
  type MerkleSibling,
  type ReproducibleSnapshotEvidence,
  type SnapshotDomainBinding,
  type SnapshotLeafEntry,
} from './types.ts';

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function isHex64(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/**
 * Computes the domain-separated leaf hash binding a holder address to their state commitment.
 * Prevents witness substitution across holders.
 */
export function computeLeafHash(holderAddress: string, stateCommitment: string): string {
  const normalizedHolder = holderAddress.trim().toUpperCase();
  return sha256Hex(`pactum:leaf:v1:${normalizedHolder}:${stateCommitment}`);
}

export function hashPair(left: string, right: string): string {
  return sha256Hex(`pactum:node:v1:${left}:${right}`);
}

/**
 * Binds `merkleRoot` cryptographically to network, registry, schema, epoch, and
 * eligibility definition so a root can never be replayed across domains or policies.
 */
export function computeBoundRoot(domain: SnapshotDomainBinding, merkleRoot: string): string {
  const canonical = [
    SNAPSHOT_DOMAIN_TAG,
    domain.networkId.trim(),
    domain.registryId.trim(),
    String(domain.schemaVersion),
    String(domain.epoch),
    domain.eligibilityDefinitionHash.trim().toLowerCase(),
    merkleRoot.trim().toLowerCase(),
  ].join('|');
  return sha256Hex(canonical);
}

export interface BuiltSnapshotTree {
  readonly evidence: ReproducibleSnapshotEvidence;
  readonly leaves: readonly string[];
  readonly getProofPath: (holderAddress: string) => readonly MerkleSibling[] | null;
}

/**
 * Builds a deterministic, reproducible Merkle snapshot and evidence hash from entries.
 * Entries are canonically sorted by normalized `holderAddress`.
 */
export function buildReproducibleSnapshot(
  domain: SnapshotDomainBinding,
  version: number,
  entries: readonly SnapshotLeafEntry[],
): BuiltSnapshotTree {
  if (entries.length === 0) {
    const emptyRoot = sha256Hex('pactum:empty-tree:v1');
    const boundRoot = computeBoundRoot(domain, emptyRoot);
    const evidenceHash = sha256Hex(`${boundRoot}|v${version}|0`);
    return {
      evidence: {
        domain,
        version,
        entryCount: 0,
        merkleRoot: emptyRoot,
        boundRoot,
        evidenceHash,
      },
      leaves: [],
      getProofPath: () => null,
    };
  }

  const sorted = [...entries]
    .map((e) => ({
      holderAddress: e.holderAddress.trim().toUpperCase(),
      stateCommitment: e.stateCommitment.trim().toLowerCase(),
    }))
    .sort((a, b) => a.holderAddress.localeCompare(b.holderAddress));

  const leaves = sorted.map((e) => computeLeafHash(e.holderAddress, e.stateCommitment));
  const holderToIndex = new Map<string, number>();
  sorted.forEach((e, idx) => holderToIndex.set(e.holderAddress, idx));

  // Build Merkle layers bottom-up
  const layers: string[][] = [leaves];
  let current = leaves;
  while (current.length > 1) {
    if (layers.length > MAX_MERKLE_DEPTH) {
      throw new Error(`Tree depth exceeds MAX_MERKLE_DEPTH (${MAX_MERKLE_DEPTH}).`);
    }
    const next: string[] = [];
    for (let i = 0; i < current.length; i += 2) {
      const left = current[i];
      const right = i + 1 < current.length ? current[i + 1] : left;
      next.push(hashPair(left, right));
    }
    layers.push(next);
    current = next;
  }

  const merkleRoot = current[0];
  const boundRoot = computeBoundRoot(domain, merkleRoot);
  const evidenceHash = sha256Hex(`${boundRoot}|v${version}|${sorted.length}|${leaves.join(',')}`);

  const getProofPath = (holderAddress: string): readonly MerkleSibling[] | null => {
    const idx = holderToIndex.get(holderAddress.trim().toUpperCase());
    if (idx === undefined) return null;

    const path: MerkleSibling[] = [];
    let cursor = idx;
    for (let level = 0; level < layers.length - 1; level++) {
      const layer = layers[level];
      const isRight = cursor % 2 === 1;
      const siblingIdx = isRight ? cursor - 1 : cursor + 1;
      const siblingHash = siblingIdx < layer.length ? layer[siblingIdx] : layer[cursor];
      path.push({ hash: siblingHash, position: isRight ? 'left' : 'right' });
      cursor = Math.floor(cursor / 2);
    }
    return path;
  };

  return {
    evidence: {
      domain,
      version,
      entryCount: sorted.length,
      merkleRoot,
      boundRoot,
      evidenceHash,
    },
    leaves,
    getProofPath,
  };
}
