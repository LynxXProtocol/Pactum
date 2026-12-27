/**
 * @pactum/domain
 *
 * Shared amount, identifier, and versioned API/event/error compatibility
 * primitives for Pactum payment boundaries (PACT-009 / issue #393 and upstream
 * payment-pacts domain primitives). Pure types, validators, adapters and
 * deterministic fixtures with no network, database, wallet or filesystem
 * assumptions.
 */

export {
  PACT_API_VERSION,
  PACT_COMPATIBILITY_POLICY,
  PACT_CONTRACT_VERSION,
  PACT_CURSOR_VERSION,
  PACT_DTO_SCHEMA_VERSION,
  PACT_ERROR_ENVELOPE_VERSION,
  PACT_EVENT_ENVELOPE_VERSION,
  SUPPORTED_CONTRACT_VERSIONS,
  isSupportedContractVersion,
  type PactApiVersion,
  type PactCompatibilityPolicy,
  type PactContractVersion,
} from './versions.js';

export {
  PACT_I128_MAX,
  PACT_U64_MAX,
  isPactAmountMinor,
  isPactId,
  isPactUnixSeconds,
  isUintString,
  normalizePactAmountMinor,
  normalizePactId,
  parsePactAmountMinor,
  parseUintString,
} from './primitives.js';

export {
  LEGACY_COMMITMENT_STATUSES,
  LEGACY_DB_STATUSES,
  PACT_FUNDING_STATES,
  PACT_LIFECYCLE_STATES,
  PACT_OUTCOMES,
  isLegacyCommitmentStatus,
  isPactFundingState,
  isPactLifecycleState,
  isPactOutcome,
  legacyStatusFromLifecycleState,
  lifecycleStateFromDbStatus,
  lifecycleStateFromLegacyStatus,
  outcomeFromLifecycleState,
  type LegacyCommitmentStatus,
  type LegacyDbStatus,
  type PactFundingState,
  type PactLifecycleState,
  type PactOutcome,
} from './lifecycle.js';

export {
  PACT_PAYMENT_LIFECYCLE_VERSION,
  PACT_PAYMENT_STATES,
  PACT_PAYMENT_TRANSITIONS,
  PACT_PAYMENT_TRANSITION_FIXTURES,
  PACT_PAYMENT_TRANSITION_ERROR_FIXTURES,
  evaluatePactPaymentTransition,
  isPactPaymentState,
  validatePactPaymentLifecycleV1,
  type PactPaymentLifecycleV1,
  type PactPaymentState,
  type PactPaymentTransitionErrorCode,
  type PactPaymentTransitionFixture,
  type PactPaymentTransitionResult,
} from './payment-lifecycle.js';

export {
  PACT_ACCEPTED_FIELDS,
  PACT_MONEY_ACTIONS,
  PACT_MONEY_RULES_VERSION,
  evaluatePactAction,
  type PactAgreementState,
  type PactMoneyAction,
  type PactMoneyRuleContext,
  type PactMoneyRuleDecision,
  type PactMoneyRuleDenial,
  type PactPartyRole,
  type PactRuleActor,
  type PactRuleLifecycle,
  type PactRuleWorkState,
} from './payment-rules.js';

export {
  PACT_STELLAR_ADDRESS,
  assertPactDtoV1,
  assertPactListResponseV1,
  isPactDtoV1,
  toLegacyCommitment,
  toPactDtoV1,
  toPactListResponseV1,
  validatePactDtoV1,
  validatePactListResponseV1,
  type LegacyCommitment,
  type LegacyCommitmentLike,
  type LegacyListLike,
  type PactDtoV1,
  type PactItemResponseV1,
  type PactListResponseV1,
} from './dto.js';

export {
  decodePactCursor,
  encodePactCursor,
  validateCursorPageV1,
  type CursorDecodeError,
  type CursorPageV1,
  type PactCursor,
  type PactCursorDecodeResult,
} from './cursor.js';

export {
  PACT_EVENT_CONTRACTS,
  PACT_EVENT_TOPICS,
  PACT_EVENT_TYPES,
  assertPactEventEnvelopeV1,
  eventTypeForLegacyTopic,
  legacyTopicForEventType,
  validatePactEventEnvelopeV1,
  wrapContractEventV1,
  type PactEventEnvelopeV1,
  type PactEventType,
  type PactEventTypeContract,
  type PactLegacyEventTopic,
  type PactNetwork,
  type RawContractEventLike,
} from './events.js';

export {
  ContractValidationError,
  PACT_CONTRACT_ERRORS,
  PACT_ERROR_CODES,
  assertPactErrorEnvelopeV1,
  contractErrorByDiscriminant,
  fromContractError,
  isContractValidationError,
  sanitizeErrorDetails,
  toErrorEnvelope,
  validatePactErrorEnvelopeV1,
  type ContractErrorDescriptor,
  type PactErrorBodyV1,
  type PactErrorCode,
  type PactErrorDetails,
  type PactErrorEnvelopeV1,
  type ToErrorEnvelopeInput,
  type ValidationIssue,
  type ValidationResult,
} from './errors.js';

export {
  CURSOR_EMPTY_PAGE_FIXTURE,
  CURSOR_FILTER_PAGE_FIXTURE,
  CURSOR_FIRST_PAGE_FIXTURE,
  CURSOR_LAST_PAGE_FIXTURE,
  CURSOR_RESPONSE_FIXTURES,
  ERROR_ENVELOPE_FIXTURES,
  EVENT_ENVELOPE_FIXTURES,
  FIXTURE_AMOUNT_MINOR,
  FIXTURE_ATTESTED_AT,
  FIXTURE_CONTRACT_ID,
  FIXTURE_COUNTERPARTY,
  FIXTURE_CREATED_AT,
  FIXTURE_DUE_AT,
  FIXTURE_ISSUER,
  FIXTURE_LEDGER_CLOSED_AT,
  FIXTURE_TERMS_HASH,
  FIXTURE_TX_HASH,
  LEGACY_COMMITMENT_FIXTURES,
  LIFECYCLE_FIXTURES,
  legacyFixtureDto,
  lifecycleFixture,
  type LifecycleFixture,
} from './fixtures.js';

export {
  DomainError,
  failDomain,
  isDomainError,
  type DomainErrorCode,
  type DomainErrorDetails,
} from './errors.js';

export {
  formatOnChainId,
  isOnChainId,
  MAX_U64,
  parseOnChainId,
  type OnChainId,
} from './identifiers.js';

export {
  addBaseUnits,
  assertSupportedDecimals,
  compareBaseUnits,
  formatBaseUnits,
  formatBaseUnitsToDecimal,
  isBaseUnits,
  MAX_I128,
  MAX_SUPPORTED_DECIMALS,
  MAX_U128,
  parseBaseUnits,
  parseDecimalAmountToBaseUnits,
  STELLAR_DEFAULT_DECIMALS,
  subBaseUnits,
  type BaseUnitOptions,
  type BaseUnits,
  type DecimalPrecisionOptions,
} from './amounts.js';

export {
  DETERMINISTIC_REPUTATION_FIXTURES,
  LEGACY_SCORE_MODELS,
  REPUTATION_RULES_VERSION,
  computeDeterministicReputation,
  labelLegacyScore,
  type DeterministicReputationSummary,
  type LabeledLegacyScore,
  type LegacyScoreModel,
  type ReputationOutcomeCounts,
  type ReputationRatesBasisPoints,
  type ReputationRatesPercent,
  type ReputationRuleFixture,
} from './reputation.js';
