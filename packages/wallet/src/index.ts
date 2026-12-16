/**
 * @pactum/wallet
 *
 * Shared wallet capability and signing-intent contract for Pactum.
 *
 * The package is browser- and dependency-agnostic: callers inject the
 * provider signer, transaction fingerprint, and signature verifier. That keeps
 * the fail-closed rules deterministic and testable without a live wallet or
 * network.
 */
export {
  DEFAULT_WALLET_ENVIRONMENT,
  WALLET_PROVIDERS,
  WALLET_PROVIDER_IDS,
  detectWalletEnvironment,
  explainWalletMethod,
  getSigningFallbacks,
  getWalletCapabilities,
  isProviderAvailableInEnvironment,
  isWalletProviderId,
  type WalletCapabilities,
  type WalletEnvironment,
  type WalletMethod,
  type WalletMethodExplanation,
  type WalletMethodExplanationCode,
  type WalletProviderId,
  type WalletProviderInfo,
} from './capabilities.ts';

export {
  WalletSigningError,
  isUserRejectionMessage,
  isWalletSigningError,
  type WalletErrorDetails,
  type WalletSigningErrorCode,
} from './errors.ts';

export {
  WalletSigningGuard,
  type SignedTransactionCheck,
  type SignedTransactionResult,
  type SigningAttemptSnapshot,
  type SigningAttemptStatus,
  type SigningDependencies,
  type SigningOutcome,
  type SigningRequest,
  type TransactionSigner,
} from './signing.ts';
