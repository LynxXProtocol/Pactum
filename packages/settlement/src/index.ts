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
  assertSupportedAsset,
  assertSupportedNetwork,
  resolveAcceptedPolicy,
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
  DeliveryLedger,
  type ApproveDeliveryInput,
  type DeliveryApprovalResult,
  type DeliveryEvent,
  type DeliveryLedgerDeps,
  type SubmitDeliveryInput,
} from './delivery.js';

export {
  ArchivedStorageRestoration,
  StorageRestoration,
  RestorationHandler,
  ArchivedStorageHandler,
  PactRestorer,
  ArchivedPactRestorer,
  RestoreHandler,
  ArchivedStorageRestorer,
  StorageRestorationHandler,
  type ArchivedStorageRestorationDeps,
  type RestoreInput,
  type RestoreRecord,
  type RestoreRequirement,
  type RestorationAssessment,
  type RestorationEligibility,
  type RestorationEvent,
  type RestoreResult,
  type RetryInput,
  type RetryResult,
  type StorageState,
} from './restoration.js';
