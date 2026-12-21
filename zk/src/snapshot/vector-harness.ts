/**
 * Replay harness for the verifier conformance vectors (Issue #387).
 *
 * The vectors live in `docs/payment-pacts/fixtures/verifier-vectors.json` so a third
 * party integrating against Pactum can read the exact request that produces each
 * documented rejection without reading this package's source. This module turns those
 * vectors into `SnapshotClaimVerifier.verify` calls, which is what lets the guide, the
 * fixture, and the verifier itself be checked against each other in CI:
 *
 *   - `docs/payment-pacts/generate-verifier-vectors.mjs` writes the fixture;
 *   - `docs/payment-pacts/replay-verifier-vectors.mjs` replays it for a human;
 *   - `test/verifier-vectors.test.ts` asserts every vector still produces the code the
 *     guide documents.
 *
 * Every vector is expressed as a mutation of one base request rather than a full copy,
 * so a reader can see the single field each rejection turns on. `rebuildBase` recomputes
 * the base tree from its entries, so nobody has to trust the committed root values.
 */
import { buildReproducibleSnapshot, computeBoundRoot, computeLeafHash, sha256Hex } from './binder.ts';
import { SnapshotClaimVerifier } from './verifier.ts';
import type {
  AuthenticatedSnapshot,
  FreshnessPolicy,
  MerkleSibling,
  SnapshotClaimProof,
  SnapshotDomainBinding,
  SnapshotLeafEntry,
} from './types.ts';

/** Schema tag of the committed vector fixture. */
export const VECTOR_SCHEMA = 'pactum-verifier-vectors/v1';

/**
 * Every rejection code the verifier can emit, in the order the guide documents them.
 * The fixture must contain a vector for each one; `test/verifier-vectors.test.ts`
 * enforces that so a code cannot be added to the verifier without a documented,
 * replayable example.
 */
export const DOCUMENTED_CODES = [
  'MALFORMED_PROOF',
  'UNKNOWN_SNAPSHOT',
  'SNAPSHOT_REVOKED',
  'STALE_VERSION',
  'SNAPSHOT_EXPIRED',
  'DOMAIN_MISMATCH',
  'WRONG_ROOT',
  'WRONG_HOLDER',
  'HOSTILE_WITNESS',
  'REPLAY_DETECTED',
  'RESOURCE_LIMIT_EXCEEDED',
] as const;

export type DocumentedCode = (typeof DOCUMENTED_CODES)[number];

/** The single edit a vector applies to the base request. */
export type VectorMutation =
  | { kind: 'none' }
  | { kind: 'tamperLeafHash' }
  | { kind: 'wrongClaimedBoundRoot' }
  | { kind: 'substituteMerklePath'; holder: string }
  | { kind: 'revokeSnapshot' }
  | { kind: 'raiseMinAcceptedVersion'; minAcceptedVersion: number }
  | { kind: 'advanceLedger'; currentLedger: number }
  | { kind: 'switchNetwork'; networkId: string }
  | { kind: 'detachSnapshot' }
  | { kind: 'malformedNullifier' }
  | { kind: 'padNullifier'; length: number }
  | { kind: 'oversizedMerklePath'; depth: number };

export interface VerifierVector {
  readonly id: string;
  /** What the vector proves, in one sentence, for the guide's table. */
  readonly why: string;
  /** `valid`, or the rejection code the guide documents for this case. */
  readonly expect: 'valid' | DocumentedCode;
  readonly mutate: VectorMutation;
  /** How many times to submit the same proof. 2 exercises replay protection. */
  readonly submissions?: number;
}

export interface VectorFixture {
  readonly schema: typeof VECTOR_SCHEMA;
  readonly description: string;
  readonly entries: readonly SnapshotLeafEntry[];
  readonly domain: SnapshotDomainBinding;
  readonly snapshot: AuthenticatedSnapshot;
  readonly policy: FreshnessPolicy;
  readonly proof: SnapshotClaimProof;
  readonly vectors: readonly VerifierVector[];
}

export interface VectorRequest {
  readonly expectedDomain: SnapshotDomainBinding;
  readonly snapshot: AuthenticatedSnapshot | null;
  readonly policy: FreshnessPolicy;
  readonly proof: SnapshotClaimProof;
}

export interface VectorOutcome {
  readonly id: string;
  readonly expect: 'valid' | DocumentedCode;
  readonly actual: 'valid' | DocumentedCode;
  readonly reason: string;
  readonly ok: boolean;
}

/**
 * Rebuilds the base tree from the fixture's entries and checks that the committed
 * `merkleRoot`, `boundRoot` and `evidenceHash` are the ones those entries produce.
 * A fixture whose roots were hand-edited fails here instead of silently verifying.
 */
export function rebuildBase(fixture: VectorFixture) {
  const tree = buildReproducibleSnapshot(fixture.domain, fixture.snapshot.version, fixture.entries);
  if (
    tree.evidence.merkleRoot !== fixture.snapshot.merkleRoot ||
    tree.evidence.boundRoot !== fixture.snapshot.boundRoot ||
    tree.evidence.evidenceHash !== fixture.snapshot.evidenceHash
  ) {
    throw new Error(
      'Vector fixture base tree does not match its committed snapshot roots; ' +
        'regenerate it with `npm run build:vectors` in zk/.',
    );
  }
  return tree;
}

function applyMutation(
  fixture: VectorFixture,
  mutation: VectorMutation,
  tree: ReturnType<typeof buildReproducibleSnapshot>,
): VectorRequest {
  let expectedDomain = fixture.domain;
  let snapshot: AuthenticatedSnapshot | null = fixture.snapshot;
  let policy = fixture.policy;
  let proof: SnapshotClaimProof = fixture.proof;

  switch (mutation.kind) {
    case 'none':
      break;
    case 'tamperLeafHash':
      // A holder that rewrites its own leaf hash to claim someone else's reputation.
      proof = { ...proof, leafHash: sha256Hex('pactum:forged-leaf:v1') };
      break;
    case 'wrongClaimedBoundRoot':
      // A proof lifted from a different snapshot, re-pointed at this one's domain.
      proof = { ...proof, claimedBoundRoot: sha256Hex('pactum:foreign-snapshot-binding:v1') };
      break;
    case 'substituteMerklePath': {
      // A real inclusion path, but for a different holder: the classic hostile witness.
      const other = tree.getProofPath(mutation.holder);
      if (!other) throw new Error(`Vector mutation references unknown holder ${mutation.holder}`);
      proof = { ...proof, merklePath: [...other] as MerkleSibling[] };
      break;
    }
    case 'revokeSnapshot':
      snapshot = { ...fixture.snapshot, revoked: true };
      break;
    case 'raiseMinAcceptedVersion':
      policy = { ...policy, minAcceptedVersion: mutation.minAcceptedVersion };
      break;
    case 'advanceLedger':
      policy = { ...policy, currentLedger: mutation.currentLedger };
      break;
    case 'switchNetwork':
      expectedDomain = { ...expectedDomain, networkId: mutation.networkId };
      break;
    case 'detachSnapshot':
      // The verifier has no anchored root for this version (wrong network, unknown
      // registry, or a version the contract never accepted).
      snapshot = null;
      break;
    case 'malformedNullifier':
      proof = { ...proof, claimNullifier: 'short' };
      break;
    case 'padNullifier':
      // Oversized payload: rejected on size before any hashing work is paid.
      proof = { ...proof, claimNullifier: 'x'.repeat(mutation.length) };
      break;
    case 'oversizedMerklePath':
      proof = {
        ...proof,
        merklePath: Array.from({ length: mutation.depth }, () => ({
          hash: sha256Hex('pactum:padding-sibling:v1'),
          position: 'right' as const,
        })),
      };
      break;
    default: {
      const unreachable: never = mutation;
      throw new Error(`Unhandled vector mutation ${JSON.stringify(unreachable)}`);
    }
  }

  return { expectedDomain, snapshot, policy, proof };
}

/**
 * Replays one vector. A fresh verifier is created per vector so a consumed nullifier
 * from an earlier vector cannot leak into this one; `submissions` replays against the
 * same instance on purpose, which is how replay protection is exercised.
 */
export function runVector(fixture: VectorFixture, vector: VerifierVector): VectorOutcome {
  const tree = rebuildBase(fixture);
  const request = applyMutation(fixture, vector.mutate, tree);
  const verifier = new SnapshotClaimVerifier();

  const submissions = vector.submissions ?? 1;
  if (!Number.isInteger(submissions) || submissions < 1) {
    // A zero or non-integer count would run no verification at all and then report the
    // uninitialised outcome as 'valid', so reject it before the loop.
    throw new Error(
      `Vector ${vector.id} has submissions ${String(vector.submissions)}; expected a positive integer`
    );
  }
  let last: { valid: boolean; code?: string; reason?: string } = { valid: false };

  for (let i = 0; i < submissions; i += 1) {
    const result = verifier.verify(request);
    last = result.valid
      ? { valid: true, reason: `accepted snapshot version ${result.snapshotVersion}` }
      : { valid: false, code: result.code, reason: result.reason };
  }

  const actual = (last.valid ? 'valid' : (last.code as DocumentedCode)) ?? 'valid';
  return {
    id: vector.id,
    expect: vector.expect,
    actual,
    reason: last.reason ?? '',
    ok: actual === vector.expect,
  };
}

/** Replays every vector in a fixture. */
export function runAll(fixture: VectorFixture): VectorOutcome[] {
  return fixture.vectors.map((vector) => runVector(fixture, vector));
}

/** Bound root of the fixture snapshot, for cross-checks against the on-chain value. */
export function fixtureBoundRoot(fixture: VectorFixture): string {
  return computeBoundRoot(fixture.domain, fixture.snapshot.merkleRoot);
}

/** Leaf hash of the base proof's holder, for cross-checks against the snapshot leaves. */
export function fixtureLeafHash(fixture: VectorFixture): string {
  return computeLeafHash(fixture.proof.holderAddress, fixture.proof.stateCommitment);
}
