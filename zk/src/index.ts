/**
 * `@pactum/zk-reputation` — zero-knowledge Trust Score threshold proofs.
 *
 * See docs/zk-reputation-proofs.md for the proof-generation flow, the security
 * properties this does and does not provide, and the trusted-setup caveat.
 */

export {
  trustScore,
  MAX_TRUST_SCORE,
  LEGACY_TRUST_SCORE_MODEL,
  type ReputationCounts,
} from './score.ts';
export { decodeEd25519PublicKey, addressToLimbs } from './strkey.ts';
export {
  DEFAULT_TREE_DEPTH,
  EMPTY_LEAF,
  buildPoseidonHash,
  buildSnapshot,
  findLeafIndex,
  leafForEntry,
  merklePath,
  sortEntries,
  type MerklePath,
  type PoseidonHash,
  type ReputationEntry,
  type ReputationSnapshot,
} from './tree.ts';
export {
  generateTrustThresholdProof,
  toCircuitInput,
  type CircuitArtifact,
  type Groth16Proof,
  type TrustCircuitInput,
  type TrustProof,
  type TrustProofRequest,
} from './prove.ts';
export {
  ARTIFACT_MANIFEST_VERSION,
  buildArtifactManifest,
  CONSENT_DISCLOSURE_VERSION,
  CONSENT_MAX_AGE_MS,
  LOCAL_PROVER_PROTOCOL,
  LocalProofError,
  SUPPORTED_CIRCUITS,
  assertConsent,
  createWitnessSafeFetch,
  detectProvingSupport,
  isLocalProofError,
  parseArtifactManifest,
  runLocalProof,
  type ArtifactManifest,
  type ArtifactRef,
  type LocalProofConsent,
  type LocalProofDiagnostics,
  type LocalProofErrorCode,
  type LocalProofJob,
  type LocalProofResult,
  type LocalProofStage,
  type LocalProverDeps,
  type NetworkRequestRecord,
  type ProvingSupport,
} from './localProver.ts';
export {
  browserProverDeps,
  createProverWorkerHandler,
  subtleSha256Hex,
  toWireError,
  type ProverRequestMessage,
  type ProverResponseMessage,
} from './proverWorker.ts';
export {
  LocalProofClient,
  detectPageProvingSupport,
  grantLocalProofConsent,
  type LocalProofClientOptions,
  type LocalProofRequest,
  type WorkerLike,
} from './localProofClient.ts';
export {
  parsePublicSignals,
  verifyTrustThresholdProof,
  PUBLIC_SIGNAL_ORDER,
  type PublicSignals,
  type VerificationKey,
  type VerificationResult,
  type VerifyRequest,
} from './verify.ts';
export {
  BN254_FIELD_MODULUS,
  MAX_PROVABLE_THRESHOLD,
  ReplayGuard,
  proofFingerprint,
  strictSignalError,
  verifyTrustThresholdProofStrict,
  type AcceptedRoot,
  type ReplayGuardOptions,
  type StrictVerifyRequest,
} from './replayPolicy.ts';

export {
  HOLDER_THRESHOLD_V2,
  HOLDER_THRESHOLD_DEPTH,
  HOLDER_THRESHOLD_SIGNALS,
  deriveHolderContextV2,
  holderCommitmentV2,
  holderLeafV2,
  holderCircuitInputV2,
  proveHolderThresholdV2,
  verifyHolderThresholdV2,
  type HolderContextV2,
  type HolderLeafV2,
  type HolderWitnessV2,
  type HolderVerifierPolicyV2,
  type HolderVerificationV2,
} from './holder-threshold-v2.ts';
