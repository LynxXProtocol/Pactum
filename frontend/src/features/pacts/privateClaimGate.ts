/**
 * Fail-closed crypto and privacy review gate for Private-Claim Presentation (PACT-150 / #469).
 *
 * The UI stays disabled by default in every build until:
 *   1. `NEXT_PUBLIC_ENABLE_PRIVATE_CLAIM_UI === 'true'` (explicit build opt-in), AND
 *   2. `NEXT_PUBLIC_PRIVATE_CLAIM_CRYPTO_REVIEW_PASSED === 'true'` (crypto & privacy review sign-off).
 *
 * Any missing, false, or near-miss value (`1`, `yes`, `TRUE`, `pending`) keeps the
 * feature disabled without affecting existing payment, commitment, or delivery flows.
 */

export const PRIVATE_CLAIM_FEATURE_ENV_VAR = 'NEXT_PUBLIC_ENABLE_PRIVATE_CLAIM_UI' as const;
export const PRIVATE_CLAIM_REVIEW_ENV_VAR = 'NEXT_PUBLIC_PRIVATE_CLAIM_CRYPTO_REVIEW_PASSED' as const;

export type PrivateClaimDisableReason =
  'crypto_and_privacy_review_pending' | 'feature_flag_disabled';

export interface PrivateClaimGateStatus {
  readonly enabled: boolean;
  readonly featureFlagOn: boolean;
  readonly cryptoPrivacyReviewPassed: boolean;
  readonly reason: PrivateClaimDisableReason | null;
  readonly message: string;
}

export const PRIVATE_CLAIM_REVIEW_PENDING_MESSAGE =
  'Private-claim presentation is disabled until the cryptography and privacy review (PACT-149) passes. Payment and commitment flows are unaffected.';

export const PRIVATE_CLAIM_FLAG_DISABLED_MESSAGE =
  'Private-claim presentation is disabled in this build. Enable NEXT_PUBLIC_ENABLE_PRIVATE_CLAIM_UI=true after the crypto and privacy review passes.';

export function resolvePrivateClaimFeatureGate(
  env: Record<string, string | undefined> = {},
  overrides?: {
    featureFlagOn?: boolean;
    cryptoPrivacyReviewPassed?: boolean;
  },
): PrivateClaimGateStatus {
  const featureFlagOn = overrides?.featureFlagOn ?? env[PRIVATE_CLAIM_FEATURE_ENV_VAR] === 'true';
  const cryptoPrivacyReviewPassed =
    overrides?.cryptoPrivacyReviewPassed ?? env[PRIVATE_CLAIM_REVIEW_ENV_VAR] === 'true';

  if (!cryptoPrivacyReviewPassed) {
    return {
      enabled: false,
      featureFlagOn,
      cryptoPrivacyReviewPassed: false,
      reason: 'crypto_and_privacy_review_pending',
      message: PRIVATE_CLAIM_REVIEW_PENDING_MESSAGE,
    };
  }

  if (!featureFlagOn) {
    return {
      enabled: false,
      featureFlagOn: false,
      cryptoPrivacyReviewPassed: true,
      reason: 'feature_flag_disabled',
      message: PRIVATE_CLAIM_FLAG_DISABLED_MESSAGE,
    };
  }

  return {
    enabled: true,
    featureFlagOn: true,
    cryptoPrivacyReviewPassed: true,
    reason: null,
    message: 'Private-claim presentation is enabled (crypto and privacy review passed).',
  };
}
