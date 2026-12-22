/**
 * Profile privacy and visibility settings (PACT-131 / issue #383).
 *
 * Defines the shape of privacy preferences persisted by the backend (PACT-122)
 * and surfaced by the reputation API (PACT-129).  This module works against
 * the agreed interface; the actual persistence is a dependency.
 */

/** Fields that may be made public on the seller profile. */
export type PublicProfileField =
  | 'completedPactCount'
  | 'onTimeRate'
  | 'disputeRate'
  | 'distinctCounterparties'
  | 'memberSince';

/** Human-readable labels for each public field. */
export const PUBLIC_FIELD_LABELS: Record<PublicProfileField, string> = {
  completedPactCount: 'Completed pacts',
  onTimeRate: 'On-time rate',
  disputeRate: 'Dispute rate',
  distinctCounterparties: 'Distinct counterparties',
  memberSince: 'Member since',
};

/** Descriptions shown in the preview before opt-in. */
export const PUBLIC_FIELD_DESCRIPTIONS: Record<PublicProfileField, string> = {
  completedPactCount: 'Total number of successfully completed pacts.',
  onTimeRate: 'Percentage of pacts completed within the agreed timeframe.',
  disputeRate: 'Percentage of pacts that entered the dispute process.',
  distinctCounterparties: 'Number of unique counterparties you have transacted with.',
  memberSince: 'The date your first pact was recorded on-chain.',
};

export const ALL_PUBLIC_FIELDS: readonly PublicProfileField[] = [
  'completedPactCount',
  'onTimeRate',
  'disputeRate',
  'distinctCounterparties',
  'memberSince',
] as const;

export type ProfileVisibility = 'private' | 'public';

export interface ProfilePrivacySettings {
  visibility: ProfileVisibility;
  publicFields: PublicProfileField[];
}

export const DEFAULT_PRIVACY_SETTINGS: ProfilePrivacySettings = {
  visibility: 'private',
  publicFields: [],
};

/** Possible error codes from the privacy API. */
export type ProfilePrivacyErrorCode =
  | 'NOT_CONNECTED'
  | 'SAVE_FAILED'
  | 'LOAD_FAILED'
  | 'NETWORK';

export class ProfilePrivacyError extends Error {
  readonly code: ProfilePrivacyErrorCode;
  readonly retryable: boolean;

  constructor(
    code: ProfilePrivacyErrorCode,
    message: string,
    options: { retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'ProfilePrivacyError';
    this.code = code;
    this.retryable = options.retryable ?? (code === 'NETWORK' || code === 'SAVE_FAILED');
  }
}
