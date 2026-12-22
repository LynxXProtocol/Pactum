export { default as PactsDemoMode } from './PactsDemoMode';
export { default as ReceiptPanel, ReceiptView, type ReceiptPanelProps } from './ReceiptPanel';
export {
  RECEIPT_EXPORT_VERSION,
  RECEIPT_PRIVACY_NOTICE,
  ReceiptExportError,
  buildReceiptExport,
  downloadReceipt,
  receiptFileName,
  serializeReceiptCsv,
  serializeReceiptJson,
} from './receiptExport';
export type { ReceiptExportDocument, ReceiptExportFormat } from './receiptExport';
export {
  assertPrivateReceipt,
} from './receiptValidation';
export {
  explorerUrl,
  formatReceiptAmount,
  getReceiptStatusMeta,
  isReceiptCompleted,
} from './receiptFormat';
export { createHttpReceiptTransport, type ReceiptTransport } from './receiptApi';
export {
  createFixtureReceipt,
  createFixtureReceiptForOutcome,
  createFixtureReceiptTransport,
  FIXTURE_RECEIPT_ID,
  FIXTURE_TX_HASH,
} from './receiptFixtures';
export {
  initialState as initialReceiptState,
  receiptReducer,
  type ReceiptAction,
  type ReceiptExportState,
  type ReceiptViewState,
} from './receiptWorkflow';
export { ReceiptApiError } from './receiptTypes';
export type {
  PaymentReceipt,
  ReceiptAmounts,
  ReceiptOutcome,
} from './receiptTypes';
export {
  DEMO_DISCLAIMER,
  DEMO_EMPTY_MESSAGE,
  DEMO_LOADING_MESSAGE,
  DEMO_ROUTE_PREFIX,
  DEMO_SAFETY_CONTRACT,
  DEMO_WALKTHROUGH_LINKS,
  DEMO_WALLET_STATUS,
  applyDemoAction,
  createInitialDemoState,
  createReadyDemoState,
  dismissDemoError,
  getAvailableActions,
  getDemoSummary,
  getRoleGuidance,
  getStatusMeta,
  getWalkthroughLinks,
  parseDemoRoute,
  resetDemoState,
  selectDemoAgreement,
} from './demoEngine';
export type {
  DemoAction,
  DemoActionId,
  DemoAgreement,
  DemoAgreementStatus,
  DemoRole,
  DemoRoleGuidance,
  DemoState,
  DemoStatusMeta,
  DemoWalkthroughLinks,
} from './demoEngine';
export { DEMO_AGREEMENTS, cloneDemoAgreements } from './demoAgreements';
export {
  DisputeRefundJourneyPanel,
  type DisputeRefundJourneyPanelProps,
} from './DisputeRefundJourneyPanel';
export {
  deriveEvidencePermissions,
  deriveMoneyStatus,
  deriveParticipantRole,
  formatStroops,
  redactDiagnosticError,
  validateAllocationInput,
} from './disputeJourney';
export type {
  EvidencePermission,
  JourneyTimelineEntry,
  MoneyStatus,
  MutualCancellationState,
  PactDisputeJourneyState,
  ParticipantRole,
  ResolutionRuleSummary,
  ResolvedAllocationView,
} from './disputeTypes';
export {
  authorizeProtectedAction,
  clearPrivateDataOnLogout,
  decodeSessionToken,
  deleteSafeDraft,
  evaluateSession,
  listSafeDrafts,
  loadSafeDraft,
  runProtectedAction,
  saveSafeDraft,
  SessionRecoveryError,
} from './sessionRecovery';
export type {
  ActiveSession,
  InactiveSession,
  ProtectedActionDecision,
  ProtectedActionInput,
  Reauthenticate,
  ReauthenticationResult,
  RoleEligibility,
  RoleEligibilityChecker,
  RoleEligibilityReason,
  SafeDraftStep,
  SafePactDraft,
  SafePactDraftInput,
  SessionEvaluation,
  SessionRecoveryErrorCode,
  SessionRole,
  SessionState,
  SessionTokenClaims,
} from './sessionRecovery';
export {
  createHttpRoleEligibilityChecker,
  SessionRoleApiError,
} from './sessionRecoveryApi';
export type {
  HttpRoleEligibilityCheckerOptions,
  SessionRoleApiErrorCode,
} from './sessionRecoveryApi';
export {
  default as SessionRecoveryPanel,
  SessionRecoveryView,
  type SafeDraftFormValues,
  type SessionRecoveryPanelProps,
  type SessionRecoveryViewProps,
} from './SessionRecoveryPanel';

// Seller profile and sample-size presentation (PACT-123 / #455).
export { default as SellerProfilePanel, SellerProfileView } from './SellerProfilePanel';
export type { SellerProfilePanelProps, SellerProfileViewProps } from './SellerProfilePanel';
export * from './sellerProfileTypes';
export {
  createHttpSellerProfileTransport,
  deriveSellerProfileUncertainty,
  isValidSellerAddress,
  normalizeSellerAddress,
  parseLegacyCountersResponse,
  parseSellerProfileResponse,
} from './sellerProfileApi';
export type { HttpSellerProfileTransportOptions, SellerProfileTransport } from './sellerProfileApi';
export * from './sellerProfileFixtures';
export * from './sellerProfilePresentation';
export * from './sellerProfileWorkflow';

export {
  DEFAULT_WALLET_RETURN_STALE_MS,
  MOBILE_KEYBOARD_THRESHOLD_PX,
  MOBILE_MIN_TOUCH_TARGET_PX,
  MOBILE_NARROW_BREAKPOINT_PX,
  beginMobileWalletHandoff,
  completeMobileWalletReconcile,
  computeViewportMetrics,
  createInitialWalletReturnState,
  normalizeMobileFileSelection,
  resolveMobileWalletReturn,
  toSafeMobileDiagnostic,
  type MobileViewportMetrics,
  type SafeMobileDiagnosticEvent,
  type WalletReturnSnapshot,
  type WalletReturnStatus,
} from './mobileTouchSupport';
export {
  useMobileViewport,
  useMobileWalletReturn,
  type UseMobileWalletReturnOptions,
  type UseMobileWalletReturnResult,
} from './useMobileTouchSupport';
export { RoleAwareHomeInbox, type RoleAwareHomeInboxProps } from './RoleAwareHomeInbox';
export { PasskeyOnboardingPanel, type PasskeyOnboardingPanelProps } from './PasskeyOnboardingPanel';
export {
  createBrowserPasskeyCapabilityDetector,
  type PasskeyCapabilityDetector,
  type PasskeyCapabilityEnvironment,
  type PasskeyCapabilityResult,
  type PasskeyUnavailableReason,
} from './passkeyOnboarding';
export { NotificationCenter, type NotificationCenterProps } from './NotificationCenter';
export {
  buildAuthorizedPactRoute,
  createLocalNotificationReadStateStore,
  dedupeNotifications,
  deriveNotificationCenterItems,
  selectVisibleNotifications,
} from './notificationCenterLogic';
export {
  createHttpNotificationCenterDataSource,
  type HttpNotificationCenterDataSourceOptions,
} from './notificationCenterApi';
export type {
  NotificationCenterDataSource,
  NotificationCenterFetchRequest,
  NotificationCenterItem,
  NotificationCenterKind,
  NotificationPreferences,
  NotificationPreferencesInput,
  NotificationReadStateStore,
} from './notificationCenterTypes';
export {
  DEFAULT_INBOX_PAGE_SIZE,
  MAX_INBOX_PAGE_SIZE,
  createDeterministicInboxDataSource,
  createHttpInboxDataSource,
  decodeInboxCursor,
  deriveFreshnessMeta,
  deriveNextAction,
  encodeInboxCursor,
  formatInboxAmount,
  formatInboxStatusLabel,
  getRoleEmptyMessage,
  normalizeInboxPageSize,
  sanitizeInboxItem,
  truncateAddress,
  type FreshnessMeta,
} from './inboxLogic';
export {
  InboxApiError,
  type InboxActionUrgency,
  type InboxAgreementItem,
  type InboxDataSource,
  type InboxErrorCode,
  type InboxFreshnessState,
  type InboxNextAction,
  type InboxPactStatus,
  type InboxPageRequest,
  type InboxPageResponse,
  type InboxRole,
  type InboxStatusFilter,
} from './inboxTypes';
export {
  MONEY_ACTION_LABELS,
  TransactionPreviewBlockedError,
  buildTransactionPreview,
  formatPreviewAmount,
  networkLabelForPassphrase,
  requireTransactionPreviewApproval,
  stakeIntentFromExplanation,
} from '../../lib/transactionPreview';
export type {
  MoneyAction,
  MoneyActionIntent,
  PreviewAmount,
  PreviewBlocker,
  PreviewBlockerCode,
  PreviewToken,
  TransactionPreview,
  TransactionPreviewStatus,
} from '../../lib/transactionPreview';
export {
  TransactionPreviewDialog,
  TransactionPreviewSummary,
  useTransactionPreviewGate,
} from './components/TransactionPreviewDialog';

export {
  default as PrivateClaimPresentationPanel,
  PrivateClaimPresentationView,
  type PrivateClaimPresentationPanelProps,
  type PrivateClaimPresentationViewProps,
} from './PrivateClaimPresentationPanel';
export {
  PRIVATE_CLAIM_FEATURE_ENV_VAR,
  PRIVATE_CLAIM_FLAG_DISABLED_MESSAGE,
  PRIVATE_CLAIM_REVIEW_ENV_VAR,
  PRIVATE_CLAIM_REVIEW_PENDING_MESSAGE,
  resolvePrivateClaimFeatureGate,
  type PrivateClaimDisableReason,
  type PrivateClaimGateStatus,
} from './privateClaimGate';
export {
  FIXTURE_CLAIM_BASE_TIME_MS,
  PRIVATE_CLAIM_STATEMENT_ID,
  PrivateClaimError,
  assertNoPrivateDisclosure,
  createFixturePrivateClaimTransport,
  createPrivateClaimFixture,
  formatTtlRemaining,
  isClaimExpired,
  type PrivateClaimErrorCode,
  type PrivateClaimPreview,
  type PrivateClaimShareReceipt,
  type PrivateClaimTransport,
  type PrivateClaimViewState,
  type PublicSignalField,
} from './privateClaimModel';

export {
  SellerAgreementPanel,
  type SellerAgreementPanelProps,
} from './SellerAgreementPanel';
export {
  SellerAgreementDemo,
  SELLER_DEMO_PREFIX,
  type SellerAgreementDemoProps,
  type SellerDemoScenario,
} from './SellerAgreementDemo';
export {
  createFixtureSellerAgreementTransport,
  createHttpSellerAgreementTransport,
  type FixtureSellerTransportHandle,
  type FixtureSellerTransportOptions,
  type HttpSellerAgreementTransportOptions,
} from './sellerAgreementApi';
export {
  PACT_TERMS_HASH_DOMAIN,
  PACT_TERMS_HASH_VERSION,
  SELLER_INTENT_VERSION,
  SUPPORTED_CURRENCIES,
  INVITATION_EXPIRY_OPTIONS,
  buildSellerCanonicalIntent,
  buildSellerShareUrl,
  computeClientTermsHash,
  containsSecretSeed,
  createDefaultSellerFormValues,
  deriveInvitationStatus,
  formatMinorAmount,
  formValuesFromPactRecord,
  isValidStellarPublicAddress,
  normalizeStellarInput,
  parseDecimalToMinorUnits,
  toRedactedSellerDiagnostic,
  truncateSellerAddress,
  validateSellerAgreementForm,
} from './sellerAgreementValidation';
export {
  createInitialSellerState,
  resolveBaseStatus,
  sellerWorkflowReducer,
  type SellerJourneyStatus,
  type SellerPendingConfirmation,
  type SellerRetryRequest,
  type SellerWorkflowAction,
  type SellerWorkflowState,
} from './sellerAgreementWorkflow';
export {
  SellerAgreementApiError,
  type CurrencyConfig,
  type IssuedShareInvitation,
  type PactPartySnapshotDto,
  type PactTermsDto,
  type SellerAgreementFormValues,
  type SellerAgreementTransport,
  type SellerApiErrorCode,
  type SellerAuthContext,
  type SellerCanonicalIntent,
  type SellerFieldErrors,
  type SellerFieldKey,
  type SellerIntentAction,
  type SellerInvitationSummary,
  type SellerPactRecord,
  type SellerPactStatus,
  type SellerPactVersionRecord,
  type SellerVersionChange,
  type SellerVersionComparison,
  type SupportedCurrency,
  type ValidatedSellerTerms,
} from './sellerAgreementTypes';

// Shared status badges and precision-safe money formatting (PACT-022 / #364).
export {
  MONEY_FORMAT_EXAMPLES,
  formatMoney,
  formatMoneyFromDecimal,
  formatMoneyParts,
  formatMoneySafe,
  groupIntegerString,
  type FormatMoneyOptions,
  type FormatMoneySafeResult,
  type FormattedMoneyParts,
  type MoneyDirection,
  type MoneyFormatExample,
  type MoneyInputUnit,
  type MoneySemantic,
} from '../../lib/moneyFormat';
export {
  CORE_PAYMENT_BADGE_CATEGORIES,
  resolveLegacyStatusBadgeMeta,
  resolveMobileFlowPaymentState,
  resolvePaymentBadgeMeta,
  type CorePaymentBadgeCategory,
  type LegacyStatusBadgeMeta,
  type PaymentBadgeCategory,
  type PaymentBadgeInput,
  type PaymentStatusBadgeMeta,
  type StatusBorderStyle,
  type StatusIconName,
} from '../../lib/statusPresentation';
export {
  LegacyStatusBadge,
  StatusBadge,
  StatusIcon,
  type LegacyStatusBadgeProps,
  type StatusBadgeProps,
} from '../../components/StatusBadge';
export { MoneyAmount, type MoneyAmountProps } from '../../components/MoneyAmount';
export {
  StatusAndMoneyReference,
  type ReferenceViewState,
  type StatusAndMoneyReferenceProps,
} from '../../components/StatusAndMoneyReference';
