/**
 * Types for Authenticated Versioned Reputation Snapshots (Issue #517).
 *
 * Binds every reputation root to network, registry, schema, epoch, and
 * eligibility definition so proofs cannot be replayed across domains or stale epochs.
 */

export const SNAPSHOT_DOMAIN_TAG = 'pactum:reputation-snapshot:v1' as const;
export const MAX_MERKLE_DEPTH = 32;
export const MAX_PROOF_BYTES = 8_192;
export const MAX_TRACKED_NULLIFIERS = 10_000;

export interface SnapshotDomainBinding {
  readonly networkId: string;
  readonly registryId: string;
  readonly schemaVersion: number;
  readonly epoch: number;
  /** SHA-256 hex digest of the canonical eligibility definition (e.g. pact-005.v1). */
  readonly eligibilityDefinitionHash: string;
}

export interface SnapshotLeafEntry {
  readonly holderAddress: string;
  /** Canonical commitment to the holder's eligible state (never private terms). */
  readonly stateCommitment: string;
}

export interface ReproducibleSnapshotEvidence {
  readonly domain: SnapshotDomainBinding;
  readonly version: number;
  readonly entryCount: number;
  readonly merkleRoot: string;
  /** Domain-separated root binding merkleRoot to all domain parameters. */
  readonly boundRoot: string;
  /** Reproducible SHA-256 hash of sorted leaf commitments + domain metadata. */
  readonly evidenceHash: string;
}

export interface AuthenticatedSnapshot {
  readonly version: number;
  readonly domain: SnapshotDomainBinding;
  readonly merkleRoot: string;
  readonly boundRoot: string;
  readonly evidenceHash: string;
  readonly publishedLedger: number;
  readonly expiresAtLedger: number;
  readonly revoked: boolean;
  readonly rootAuthority: string;
}

export interface FreshnessPolicy {
  readonly currentLedger: number;
  readonly minAcceptedVersion: number;
  readonly maxSnapshotAgeLedgers: number;
}

export interface MerkleSibling {
  readonly hash: string;
  readonly position: 'left' | 'right';
}

export interface SnapshotClaimProof {
  readonly snapshotVersion: number;
  readonly claimedBoundRoot: string;
  readonly holderAddress: string;
  readonly stateCommitment: string;
  readonly leafHash: string;
  readonly merklePath: readonly MerkleSibling[];
  /** Unique per-presentation nullifier preventing replay against the same boundRoot. */
  readonly claimNullifier: string;
}

export type SnapshotVerificationErrorCode =
  | 'RESOURCE_LIMIT_EXCEEDED'
  | 'MALFORMED_PROOF'
  | 'UNKNOWN_SNAPSHOT'
  | 'SNAPSHOT_REVOKED'
  | 'STALE_VERSION'
  | 'SNAPSHOT_EXPIRED'
  | 'DOMAIN_MISMATCH'
  | 'WRONG_ROOT'
  | 'WRONG_HOLDER'
  | 'HOSTILE_WITNESS'
  | 'REPLAY_DETECTED';

export type SnapshotVerificationResult =
  | {
      readonly valid: true;
      readonly snapshotVersion: number;
      readonly boundRoot: string;
      readonly holderAddress: string;
      readonly claimNullifier: string;
    }
  | {
      readonly valid: false;
      readonly code: SnapshotVerificationErrorCode;
      readonly reason: string;
    };
