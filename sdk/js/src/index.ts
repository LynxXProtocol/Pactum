/**
 * @pactum/sdk — TypeScript client for the Pactum commitment registry.
 *
 * @example
 * import { PactumClient, CommitmentStatus } from '@pactum/sdk';
 *
 * const client = new PactumClient({ network: 'testnet' });
 *
 * const id = await client.createCommitment({ issuer, issuerSecret, counterparty, termsHash, dueAt });
 * await client.attest({ caller, callerSecret, id, outcome: CommitmentStatus.Fulfilled });
 * await client.dispute({ caller, callerSecret, id });
 * await client.resolveDispute({ arbitrator, arbitratorSecret, id, finalOutcome: CommitmentStatus.Breached });
 * const rep  = await client.getReputation(address);
 * const cmmt = await client.getCommitment(id);
 */

export { PactumClient } from './client.js';
export {
  validatePreparedTransaction,
  type AllowedAuthTarget,
  type PreparedTransactionValidationOptions,
} from './transaction.js';
export { PactBridgeBindings, RegistryBindings } from './payments/index.js';
export { CommitmentStatus } from './types.js';
export type {
  Commitment,
  CommitmentStatus as CommitmentStatusType,
  CreateCommitmentParams,
  AttestParams,
  DisputeParams,
  PactumClientConfig,
  Reputation,
  ResolveDisputeParams,
  Network,
} from './types.js';
export type { PactPaymentLifecycleV1, PactPaymentState } from './types.js';
export type {
  ContractCall,
  PactBridgeBindingMap,
  RegistryBindingMap,
} from './payments/index.js';

/** Canonical deployed contract address and deployment manifest helpers. */
export {
  DEFAULT_CONTRACT_ID,
  DEPLOYMENT_MANIFESTS,
  resolveDeployment,
  resolveNetwork,
} from './networks.js';
export type {
  ArtifactReviewMetadata,
  ContractManifestEntry,
  ManifestNetwork,
  NetworkDeploymentManifest,
  ResolveDeploymentOptions,
  ResolvedContractDeployment,
  ResolvedNetwork,
} from './networks.js';

// Zero-Trust State Proof Verifier
export {
  verifyPactumStateProof,
  verifyPactumBatchedStateProof,
  computeLeafHash,
  computeMerkleRoot,
  computeMerkleRootFromLeaves,
  computeHeaderHash,
  computeAggregationLeaf,
  addressToBytes32,
  bytesToHex,
  hexToBytes,
  normalizeHex32,
  BATCH_PROOF_VERSION,
} from './verifier/stateProofVerifier.js';

export type {
  PactumStateProof,
  PactumBatchedStateProof,
  BatchedProofEntry,
  ScoreData,
  MerkleProofNode,
  HeaderProof,
  VerificationResult,
  BatchVerificationResult,
} from './verifier/stateProofVerifier.js';

export {
  PaidHistoryClient, PaidHistoryError, parsePaidHistoryProfile, parsePublicCompletionReceipt,
  type PaidHistoryProfileV1, type PublicCompletionReceiptV1, type PaidHistoryErrorCode, type PaidHistoryFreshnessV1,
} from './paidHistory.js';

export {
  describePaidHistoryType,
  describeReceiptHistoryType,
  getPublicReceiptExplorerLinks,
  getPublicReceiptExplorerUrl,
  type PaidHistoryType,
  type PublicReceiptExplorerLinks,
  type PublicReceiptKind,
} from './payments/index.js';

export {
  evaluatePaidHistoryForConsumer,
  inspectPaidHistoryForConsumer,
  inspectPublicReceiptForConsumer,
  TESTNET_REPUTATION_FIXTURES,
  type ReputationConsumerDecision,
  type ReputationConsumerPolicy,
  type ReputationConsumerStatus,
  type ReputationEvidenceType,
  type ReputationSampleSize,
} from './payments/reputation-example.js';
