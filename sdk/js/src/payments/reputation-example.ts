import {
  PaidHistoryClient,
  PaidHistoryError,
  type PaidHistoryErrorCode,
  type PaidHistoryProfileV1,
  type PublicCompletionReceiptV1,
} from '../paidHistory.js';

/**
 * Read-only reputation integration helper for external Payment Pacts consumers (#384).
 *
 * Requires callers to inspect both `evidenceType` and `sampleSize` rather than
 * collapsing settlement history into an opaque score. Preserves `PaidHistoryClient`
 * validation boundaries and never logs or persists secret keys or private terms.
 */

export type ReputationConsumerStatus =
  | 'fresh'
  | 'private'
  | 'unknown'
  | 'insufficient_sample'
  | 'unavailable';

export type ReputationEvidenceType =
  | 'paid_history_profile'
  | 'public_completion_receipt'
  | 'none';

export interface ReputationSampleSize {
  readonly qualifyingTotal: number;
  readonly distinctCounterparties: number;
  readonly repeatedCounterpartyExcluded: number;
  readonly minimumQualifyingCompletedPacts: number;
  readonly minimumDistinctCounterparties: number;
  readonly meetsSampleThreshold: boolean;
}

export interface ReputationConsumerPolicy {
  /** Override minimum qualifying completed pacts (defaults to profile policy requirement). */
  readonly minQualifyingCompletedPacts?: number;
  /** Override minimum distinct counterparties (defaults to profile policy requirement). */
  readonly minDistinctCounterparties?: number;
}

export interface ReputationConsumerDecision {
  readonly status: ReputationConsumerStatus;
  readonly evidenceType: ReputationEvidenceType;
  readonly policyVersion: string | null;
  readonly sampleSize: ReputationSampleSize;
  readonly retryable: boolean;
  readonly errorCode?: PaidHistoryErrorCode;
  readonly guidance: string;
  readonly profile?: PaidHistoryProfileV1;
  readonly receipt?: PublicCompletionReceiptV1;
}

const EMPTY_SAMPLE: ReputationSampleSize = Object.freeze({
  qualifyingTotal: 0,
  distinctCounterparties: 0,
  repeatedCounterpartyExcluded: 0,
  minimumQualifyingCompletedPacts: 3,
  minimumDistinctCounterparties: 2,
  meetsSampleThreshold: false,
});

/**
 * Evaluate a validated `PaidHistoryProfileV1` into an explicit consumer decision
 * that surfaces evidence type and sample size.
 */
export function evaluatePaidHistoryForConsumer(
  profile: PaidHistoryProfileV1,
  policy: ReputationConsumerPolicy = {},
): ReputationConsumerDecision {
  const minQualifying = Math.max(
    profile.requirements.minimumQualifyingCompletedPacts,
    policy.minQualifyingCompletedPacts ?? 0,
  );
  const minCounterparties = Math.max(
    profile.requirements.minimumDistinctCounterparties,
    policy.minDistinctCounterparties ?? 0,
  );

  const meetsSampleThreshold =
    profile.qualifying.total >= minQualifying &&
    profile.qualifying.distinctCounterparties >= minCounterparties;

  const sampleSize: ReputationSampleSize = {
    qualifyingTotal: profile.qualifying.total,
    distinctCounterparties: profile.qualifying.distinctCounterparties,
    repeatedCounterpartyExcluded: profile.qualifying.repeatedCounterpartyExcluded,
    minimumQualifyingCompletedPacts: minQualifying,
    minimumDistinctCounterparties: minCounterparties,
    meetsSampleThreshold,
  };

  if (profile.diagnostics.acceptedRecords === 0 && profile.qualifying.total === 0) {
    return {
      status: 'unknown',
      evidenceType: 'paid_history_profile',
      policyVersion: profile.policyVersion,
      sampleSize,
      retryable: false,
      guidance:
        'No verified Payment Pacts settlement history found for this address. Treat as unknown rather than negative.',
      profile,
    };
  }

  if (!profile.eligible || !meetsSampleThreshold) {
    return {
      status: 'insufficient_sample',
      evidenceType: 'paid_history_profile',
      policyVersion: profile.policyVersion,
      sampleSize,
      retryable: false,
      guidance:
        'Verified records exist, but sample size or distinct-counterparty requirements are not yet met. Inspect sampleSize before making a policy decision.',
      profile,
    };
  }

  return {
    status: 'fresh',
    evidenceType: 'paid_history_profile',
    policyVersion: profile.policyVersion,
    sampleSize,
    retryable: false,
    guidance:
      'Verified paid-history profile meets sample-size and counterparty-diversity thresholds. Counts reflect settlement outcomes only, never subjective work quality.',
    profile,
  };
}

/**
 * Read-only lookup of a subject's public paid-history profile.
 *
 * - Throws `PaidHistoryError` on `INVALID_REQUEST` (caller bug / malformed address)
 *   and `INVALID_RESPONSE` (corrupt or unsupported upstream payload).
 * - Maps `PRIVATE` (401/403) -> `status: 'private'`.
 * - Maps `NOT_FOUND` (404/410) -> `status: 'unknown'`.
 * - Maps `UNAVAILABLE` (network/5xx) -> `status: 'unavailable'` with `retryable: true`.
 */
export async function inspectPaidHistoryForConsumer(
  client: Pick<PaidHistoryClient, 'getPaidHistory'>,
  subject: string,
  options: { policy?: ReputationConsumerPolicy; signal?: AbortSignal } = {},
): Promise<ReputationConsumerDecision> {
  try {
    const profile = await client.getPaidHistory(subject, options.signal);
    return evaluatePaidHistoryForConsumer(profile, options.policy);
  } catch (error) {
    if (error instanceof PaidHistoryError) {
      if (error.code === 'PRIVATE') {
        return {
          status: 'private',
          evidenceType: 'none',
          policyVersion: null,
          sampleSize: EMPTY_SAMPLE,
          retryable: false,
          errorCode: error.code,
          guidance:
            'Subject history is private. Request a consented public completion receipt token instead of scraping private data.',
        };
      }
      if (error.code === 'NOT_FOUND') {
        return {
          status: 'unknown',
          evidenceType: 'none',
          policyVersion: null,
          sampleSize: EMPTY_SAMPLE,
          retryable: false,
          errorCode: error.code,
          guidance:
            'No public paid-history record exists for this address on the queried network.',
        };
      }
      if (error.code === 'UNAVAILABLE') {
        return {
          status: 'unavailable',
          evidenceType: 'none',
          policyVersion: null,
          sampleSize: EMPTY_SAMPLE,
          retryable: true,
          errorCode: error.code,
          guidance:
            'History service is temporarily unavailable. Retry with backoff; do not treat outage as negative reputation.',
        };
      }
      // INVALID_REQUEST and INVALID_RESPONSE fail closed to the caller.
      throw error;
    }
    throw error;
  }
}

/**
 * Read-only verification of a single consented public completion receipt.
 * Explicitly labels `evidenceType: 'public_completion_receipt'` and `qualifyingTotal: 1`
 * so consumers never mistake a single receipt for multi-counterparty history.
 */
export async function inspectPublicReceiptForConsumer(
  client: Pick<PaidHistoryClient, 'getPublicReceipt'>,
  token: string,
  options: { signal?: AbortSignal } = {},
): Promise<ReputationConsumerDecision> {
  try {
    const receipt = await client.getPublicReceipt(token, options.signal);
    return {
      status: 'fresh',
      evidenceType: 'public_completion_receipt',
      policyVersion: receipt.version,
      sampleSize: {
        qualifyingTotal: 1,
        distinctCounterparties: 1,
        repeatedCounterpartyExcluded: 0,
        minimumQualifyingCompletedPacts: 3,
        minimumDistinctCounterparties: 2,
        meetsSampleThreshold: false,
      },
      retryable: false,
      guidance:
        'Single consented public completion receipt verified. Note sampleSize.qualifyingTotal is 1 — it proves one settlement outcome, not full history eligibility.',
      receipt,
    };
  } catch (error) {
    if (error instanceof PaidHistoryError) {
      if (error.code === 'PRIVATE') {
        return {
          status: 'private',
          evidenceType: 'none',
          policyVersion: null,
          sampleSize: EMPTY_SAMPLE,
          retryable: false,
          errorCode: error.code,
          guidance: 'Receipt access is restricted or revoked by the party.',
        };
      }
      if (error.code === 'NOT_FOUND') {
        return {
          status: 'unknown',
          evidenceType: 'none',
          policyVersion: null,
          sampleSize: EMPTY_SAMPLE,
          retryable: false,
          errorCode: error.code,
          guidance: 'Receipt token not found or revoked.',
        };
      }
      if (error.code === 'UNAVAILABLE') {
        return {
          status: 'unavailable',
          evidenceType: 'none',
          policyVersion: null,
          sampleSize: EMPTY_SAMPLE,
          retryable: true,
          errorCode: error.code,
          guidance: 'Receipt service is temporarily unavailable; safe to retry.',
        };
      }
      throw error;
    }
    throw error;
  }
}

/** Deterministic synthetic testnet fixtures (no real accounts, no secrets). */
export const TESTNET_REPUTATION_FIXTURES = Object.freeze({
  freshSubject: 'G' + 'A'.repeat(55),
  privateSubject: 'G' + 'B'.repeat(55),
  unknownSubject: 'G' + 'C'.repeat(55),
  insufficientSubject: 'G' + 'D'.repeat(55),
  receiptToken: 'A'.repeat(43),
  freshProfile: {
    policyVersion: 'pact-005.v1' as const,
    subject: 'G' + 'A'.repeat(55),
    eligible: true,
    reasonCodes: [],
    requirements: {
      minimumQualifyingCompletedPacts: 3,
      minimumDistinctCounterparties: 2,
      maxCountedPactsPerCounterparty: 2,
    },
    categories: {
      paid: 4,
      late: 0,
      splitResolved: 0,
      refunded: 0,
      disputed: 0,
      cancelled: 0,
      legacy: 0,
    },
    qualifying: {
      total: 4,
      paidOnTime: 4,
      late: 0,
      splitResolved: 0,
      distinctCounterparties: 3,
      repeatedCounterpartyExcluded: 0,
    },
    diagnostics: {
      inputRecords: 4,
      acceptedRecords: 4,
      rejectedRecords: 0,
      duplicateRecordsIgnored: 0,
      rejectionReasons: {},
    },
  },
  insufficientProfile: {
    policyVersion: 'pact-005.v1' as const,
    subject: 'G' + 'D'.repeat(55),
    eligible: false,
    reasonCodes: ['insufficient_qualifying_history', 'insufficient_distinct_counterparties'],
    requirements: {
      minimumQualifyingCompletedPacts: 3,
      minimumDistinctCounterparties: 2,
      maxCountedPactsPerCounterparty: 2,
    },
    categories: {
      paid: 1,
      late: 0,
      splitResolved: 0,
      refunded: 0,
      disputed: 0,
      cancelled: 1,
      legacy: 0,
    },
    qualifying: {
      total: 1,
      paidOnTime: 1,
      late: 0,
      splitResolved: 0,
      distinctCounterparties: 1,
      repeatedCounterpartyExcluded: 0,
    },
    diagnostics: {
      inputRecords: 2,
      acceptedRecords: 2,
      rejectedRecords: 0,
      duplicateRecordsIgnored: 0,
      rejectionReasons: {},
    },
  },
  publicReceipt: {
    version: 'pact-public-receipt.v1' as const,
    network: 'testnet' as const,
    contractId: 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E',
    outcome: 'paid' as const,
    transactionHash: 'a'.repeat(64),
  },
});

