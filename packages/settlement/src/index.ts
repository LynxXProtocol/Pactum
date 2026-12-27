/**
 * @pactum/settlement
 *
 * Deterministic, fail-closed domain logic for the Payment Pacts settlement
 * layer: immutable delivery revisions bound to buyer approval (PACT-034 /
 * issue #409) and delivery-deadline escalation (PACT-040 / issue #410).
 *
 * The package holds no network, database or wallet assumptions. Callers inject
 * a pact reader, a policy reader and a clock, which is what makes every rule
 * here reproducible against a fixed testnet fixture.
 */
export {
  assetKey,
  FixedClock,
  type AssetRef,
  type Clock,
  type DeliveryApproval,
  type DeliveryRevision,
  type DeliverySubmission,
  type FundingState,
  type Network,
  type PactLifecycle,
  type PactReader,
  type PactSnapshot,
  type PolicyReader,
  type Remedy,
  type SettlementApprovalState,
  type SettlementPolicy,
} from './types.js';

export {
  isSettlementError,
  SettlementError,
  type SettlementErrorCode,
  type SettlementErrorDetails,
} from './errors.js';

export {
  canonicalJson,
  digestCanonical,
  digestPayload,
  isHexDigest,
  sha256Hex,
  toBytes,
} from './canonical.js';

export {
  assertFundedAndOpen,
  assertFundsPreserved,
  assertPerPactFundsConservation,
  assertRevalidated,
  assertReviewExpired,
  assertReviewExpiryValid,
  assertSupportedAsset,
  assertSupportedNetwork,
  resolveAcceptedPolicy,
  type PactFundsLedgerState,
} from './guards.js';

export {
  DeadlineEscalation,
  offeredRemedies,
  type DeadlineAssessment,
  type DeadlineEscalationDeps,
  type DeliveryStateReader,
  type Escalation,
  type EscalationDeliveryState,
  type EscalationEligibility,
  type EscalationEvent,
  type OpenEscalationInput,
  type OpenEscalationResult,
  type WithdrawEscalationInput,
} from './escalation.js';

export {
  BuyerSilenceEscalation,
  resolveResolutionAction,
  type BuyerSilenceAssessment,
  type BuyerSilenceEvent,
  type EscalationResolutionAction,
  type ResolveSilenceInput,
  type ResolveSilenceResult,
} from './escalation.js';

export {
  classifyTokenRestriction,
  type TokenRestrictionKind,
  type TokenRestrictionReport,
  type TokenPreconditionRevalidation,
  type RevalidateTokenPreconditionsInput,
} from './execution.js';

export {
  TokenRestrictionGuard,
  type RecordTokenFailureInput,
  type RecordTokenFailureResult,
  type RevalidateTokenInput,
  type TokenFailureRecord,
  type TokenFailureSource,
  type TokenRestrictionGuardDeps,
  type TokenRestrictionState,
  type TokenRevalidation,
  type TokenRevalidationOutcome,
} from './tokenRestrictions.js';

export {
  DeliveryLedger,
  type ApproveDeliveryInput,
  type DeliveryApprovalResult,
  type DeliveryEvent,
  type DeliveryHistory,
  type DeliveryLedgerDeps,
  type SubmitDeliveryInput,
} from './delivery.js';

export {
  ExactAmountFunding,
  InsufficientFundingError,
  type AcceptedTerms,
  type AcceptedTermsReader,
  type FundingEscrow,
  type FundingReceipt,
  type FundingReceiptStore,
  type FundPactInput,
  type FundPactResult,
} from './funding.js';

export {
  assertNoSecretMaterial,
  expectedNetworkPassphrase,
  isValidAccountAddress,
  isValidContractAddress,
  isValidEscrowAddress,
  isValidSecretSeed,
  STELLAR_NETWORK_PASSPHRASES,
} from './strkey.js';

export {
  computePreparedReleasePayloadDigest,
  InMemoryReleaseStore,
  ReleaseAuthorizer,
  validateProviderRoleMapping,
  type AuthorizationInvalidationReason,
  type AuthorizationStatus,
  type AuthorizeReleaseInput,
  type AuthorizeReleaseResult,
  type DisputeSnapshot,
  type DisputeStateReader,
  type ExecuteReleaseInput,
  type ExecuteReleaseResult,
  type ExecutionReservationStatus,
  type FundingReceiptReader,
  type PreparedReleaseTransaction,
  type PrepareReleaseTxInput,
  type ProviderEscrowState,
  type ProviderReleaseEvent,
  type ProviderReleaseSubmission,
  type ProviderRoleMapping,
  type ProviderSubmissionStatus,
  type ReconcileReleaseInput,
  type ReconcileReleaseResult,
  type ReleaseAuthorization,
  type ReleaseAuthorizerConfig,
  type ReleaseAuthorizerDeps,
  type ReleaseDeliveryReader,
  type ReleaseEnvelopeVerifier,
  type ReleaseEscrowProvider,
  type ReleaseEvent,
  type ReleaseReceipt,
  type ReleaseReservation,
  type ReleaseSigner,
  type ReleaseStateSummary,
  type ReleaseStore,
  type SignedReleaseTransaction,
} from './release.js';

export {
  computePreparedSettlementEnvelopeDigest,
  EXECUTION_NETWORK_PASSPHRASES,
  IdempotentSettlementExecutor,
  InMemorySettlementExecutionStore,
  type CanonicalTransactionInspection,
  type CanonicalTransferEvent,
  type CanonicalTxStatus,
  type ConfirmedTransferProof,
  type EscrowSnapshot,
  type ExecuteSettlementInput,
  type ExecutionDeliveryReader,
  type ExecutionEvent,
  type ExecutionPaymentStatus,
  type ExecutionRecord,
  type FeeAccountingRecord,
  type PreparedSettlementTx,
  type ReconcileSettlementInput,
  type SettlementAuthorization,
  type SettlementAuthorizationReader,
  type SettlementChainAdapter,
  type SettlementEnvelopeVerifier,
  type SettlementExecutionReceipt,
  type SettlementExecutionResult,
  type SettlementExecutionStore,
  type SettlementExecutorConfig,
  type SettlementExecutorDeps,
  type SettlementSubmissionResult,
  type SettlementTxSigner,
  type SignedSettlementTx,
  type TransactionAttempt,
  type TransactionAttemptStatus,
} from './execution.js';

export { DepositReconciler } from './reconciliation.js';
export { ResolverAllocator } from './resolution.js';

export {
  EscrowProviderBoundary,
  type EscrowAccountSupport,
  type EscrowAccountType,
  type EscrowLifecycleStatus,
  type EscrowOperationContext,
  type EscrowOperationResult,
  type EscrowProviderAdapter,
  type EscrowProviderCapabilities,
  type EscrowProviderCapability,
  type EscrowReadRequest,
  type EscrowReconcileRequest,
  type EscrowReconcileResult,
  type EscrowStateSnapshot,
} from './provider.js';

export {
  evaluateEscrowProviderCompatibility,
  PINNED_TESTNET_ARTIFACTS,
  runEscrowCompatibilityPrototype,
  SimulatedTestnetEscrowAdapter,
  validateTrustlessWorkRoleMapping,
  verifyPreparedEscrowEnvelope,
  type CompatibilityDecision,
  type CompatibilityProviderProfile,
  type ExerciseSummary,
  type FeeAccountingSummary,
  type FindingSeverity,
  type MissingSemanticCode,
  type MissingSemanticFinding,
  type ProviderCompatibilityReport,
  type ProviderFeeModel,
  type ProviderRoleProfile,
  type ProviderSemanticsProfile,
  type SimulatedTestnetEscrowConfig,
  type SupportLevel,
  type TrustlessWorkRolesInput,
  type ValidateTrustlessWorkRolesInput,
} from './compatibility.js';

export {
  assessThreatRecovery,
  AUTHORITY_MATRIX,
  AuthorityBoundaryGuard,
  FUND_THREAT_SCENARIOS,
  THREAT_MODEL_VERSION,
  type AuthorityEvaluationInput,
  type AuthorityPrincipal,
  type AuthorityRole,
  type AuthorityRoleSpec,
  type CanonicalAcceptedPactBinding,
  type FundThreatScenario,
  type ThreatIncidentInput,
  type ThreatRecoveryPlan,
  type ThreatScenarioCategory,
} from './threatModel.js';

export {
  computeCancellationStateDigest,
  MutualCancellationCoordinator,
  type CancellationDeliveryReader,
  type CancellationEvent,
  type CancellationSnapshot,
  type CancellationStateReader,
  type CancellationStatus,
  type CancelPartyRole,
  type ExecuteMutualCancellationInput,
  type ExecuteMutualCancellationResult,
  type MutualCancelConsent,
  type MutualCancellationDeps,
  type MutualCancellationRecord,
  type RecordCancelConsentInput,
  type RecordCancelConsentResult,
  type RefundProvider,
  type RefundProviderRequest,
  type RefundProviderResult,
  type ReleaseLockReader,
  type ReleaseLockSnapshot,
} from './cancellation.js';

export {
  DisputeFreezeCoordinator,
  type DisputeDeliveryReader,
  type DisputeFreezeDeps,
  type DisputeFreezeEvent,
  type DisputePactSnapshot,
  type DisputeProvider,
  type DisputeProviderRequest,
  type DisputeProviderResult,
  type DisputeRecord,
  type OpenDisputeInput,
  type OpenDisputeResult,
  type ReleaseInvalidator,
  type ResolveDisputeFreezeInput,
} from './dispute.js';

export {
  assertNoSecretMaterialInReport,
  auditUnsettledPactAccountability,
  REHEARSAL_DEFAULTS,
  REHEARSAL_RECOVERY_TARGETS,
  REHEARSAL_SCHEMA_VERSION,
  runDestructiveRecoveryRehearsals,
  runKilledWorkerRehearsal,
  runLostResponseRehearsal,
  runProviderOutageRehearsal,
  runResolverAbsenceRehearsal,
  runRestoreAndReconciliationRehearsal,
  verifyRehearsalInvariants,
  type BoundaryRejectionRecord,
  type IncidentTimelineEntry,
  type PactConservationSummary,
  type RecoveryAccountabilityRecord,
  type RehearsalFixtureConfig,
  type RehearsalInvariantCheck,
  type RehearsalInvariantName,
  type RehearsalScenarioId,
  type RehearsalScenarioResult,
  type RehearsalSuiteReport,
} from './rehearsals.js';

export {
  computeTransactionHash,
  createXdrReleaseEnvelopeVerifier,
  createXdrSettlementEnvelopeVerifier,
  decodeUnsignedTransactionEnvelope,
  validateUnsignedProviderTransaction,
  type AllowedAuthInvocationTarget,
  type DecodedAuthEntry,
  type DecodedAuthorizedContractFn,
  type DecodedAuthorizedInvocation,
  type DecodedAuthorizedOtherFn,
  type DecodedMuxedAccount,
  type DecodedOperation,
  type DecodedOperationBody,
  type DecodedScVal,
  type DecodedTransactionEnvelope,
  type ExpectedInvokeContractOperation,
  type ExpectedPaymentOperation,
  type ExpectedRestoreFootprintOperation,
  type ExpectedTransactionIntent,
  type ExpectedTransactionOperation,
  type ValidatedUnsignedTransaction,
} from './txValidator.js';
