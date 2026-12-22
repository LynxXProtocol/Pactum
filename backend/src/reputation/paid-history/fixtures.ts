/**
 * Deterministic synthetic fixtures for policy `pact-005.v1`.
 *
 * Addresses are fixed test-only strings, not keys or funded accounts. Every fixture
 * records the exact public summary expected from `evaluatePaidHistory`.
 */

import {
  MAX_COUNTED_PACTS_PER_COUNTERPARTY,
  MIN_DISTINCT_COUNTERPARTIES,
  MIN_QUALIFYING_COMPLETED_PACTS,
  PAID_HISTORY_POLICY_VERSION,
  type PaidHistoryCategoryCounts,
  type PaidHistoryDiagnostics,
  type PaidHistoryQualifyingCounts,
  type PaidHistoryReasonCode,
  type PaidHistorySummary,
  type PaidPactEvidence,
  type PaidPactRecord,
} from './types';

export const SUBJECT = `G${'A'.repeat(55)}`;
export const COUNTERPARTY_B = `G${'B'.repeat(55)}`;
export const COUNTERPARTY_C = `G${'C'.repeat(55)}`;
export const COUNTERPARTY_D = `G${'D'.repeat(55)}`;
export const COUNTERPARTY_E = `G${'E'.repeat(55)}`;
export const COUNTERPARTY_F = `G${'F'.repeat(55)}`;

const DUE_AT = '2026-01-10T00:00:00.000Z';
const ON_TIME_AT = '2026-01-09T00:00:00.000Z';
const LATE_AT = '2026-01-11T00:00:00.000Z';
const RESOLVED_AT = '2026-01-12T00:00:00.000Z';

export interface PaidHistoryFixture {
  name: string;
  description: string;
  subject: string;
  records: PaidPactRecord[];
  expected: PaidHistorySummary;
  /** Strings that must never appear in the public summary. */
  privateValues: string[];
}

function makeRecord(
  overrides: Partial<PaidPactRecord> &
    Pick<PaidPactRecord, 'pactId' | 'counterparty' | 'category' | 'evidence'>,
): PaidPactRecord {
  const isCancelled = overrides.category === 'cancelled';
  const isLegacy = overrides.category === 'legacy';
  const defaultPaid = isCancelled || isLegacy ? 0 : 5_000;
  const defaultRefund =
    overrides.category === 'refunded'
      ? defaultPaid
      : overrides.category === 'split_resolved'
        ? 2_000
        : 0;

  return {
    subject: SUBJECT,
    dueAt: DUE_AT,
    finalizedAt: overrides.category === 'late' ? LATE_AT : ON_TIME_AT,
    paidAmountMinor: defaultPaid,
    refundAmountMinor: defaultRefund,
    ...overrides,
  };
}

function evidence(
  kind: PaidPactEvidence['kind'],
  reference: string,
  verified = true,
): PaidPactEvidence {
  return { kind, verified, reference };
}

function categories(
  overrides: Partial<PaidHistoryCategoryCounts> = {},
): PaidHistoryCategoryCounts {
  return {
    paid: 0,
    late: 0,
    splitResolved: 0,
    refunded: 0,
    disputed: 0,
    cancelled: 0,
    legacy: 0,
    ...overrides,
  };
}

function qualifying(
  overrides: Partial<PaidHistoryQualifyingCounts> = {},
): PaidHistoryQualifyingCounts {
  return {
    total: 0,
    paidOnTime: 0,
    late: 0,
    splitResolved: 0,
    distinctCounterparties: 0,
    repeatedCounterpartyExcluded: 0,
    ...overrides,
  };
}

function diagnostics(
  overrides: Partial<PaidHistoryDiagnostics> = {},
): PaidHistoryDiagnostics {
  return {
    inputRecords: 0,
    acceptedRecords: 0,
    rejectedRecords: 0,
    duplicateRecordsIgnored: 0,
    rejectionReasons: {},
    ...overrides,
  };
}

function summary(params: {
  eligible: boolean;
  reasonCodes: PaidHistoryReasonCode[];
  categories: PaidHistoryCategoryCounts;
  qualifying: PaidHistoryQualifyingCounts;
  diagnostics: PaidHistoryDiagnostics;
}): PaidHistorySummary {
  return {
    policyVersion: PAID_HISTORY_POLICY_VERSION,
    subject: SUBJECT,
    eligible: params.eligible,
    reasonCodes: params.reasonCodes as PaidHistorySummary['reasonCodes'],
    requirements: {
      minimumQualifyingCompletedPacts: MIN_QUALIFYING_COMPLETED_PACTS,
      minimumDistinctCounterparties: MIN_DISTINCT_COUNTERPARTIES,
      maxCountedPactsPerCounterparty: MAX_COUNTED_PACTS_PER_COUNTERPARTY,
    },
    categories: params.categories,
    qualifying: params.qualifying,
    diagnostics: params.diagnostics,
  };
}

const eligiblePaidRecords: PaidPactRecord[] = [
  makeRecord({
    pactId: 'pact-paid-b',
    counterparty: COUNTERPARTY_B,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-paid-b'),
  }),
  makeRecord({
    pactId: 'pact-paid-c',
    counterparty: COUNTERPARTY_C,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-paid-c'),
  }),
  makeRecord({
    pactId: 'pact-paid-d',
    counterparty: COUNTERPARTY_D,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-paid-d'),
  }),
];

const cancellationRecords: PaidPactRecord[] = [
  makeRecord({
    pactId: 'pact-cancel-b',
    counterparty: COUNTERPARTY_B,
    category: 'cancelled',
    evidence: evidence('cancellation_record', 'tx-cancel-b'),
  }),
  makeRecord({
    pactId: 'pact-cancel-c',
    counterparty: COUNTERPARTY_C,
    category: 'cancelled',
    evidence: evidence('cancellation_record', 'tx-cancel-c'),
  }),
  makeRecord({
    pactId: 'pact-cancel-d',
    counterparty: COUNTERPARTY_D,
    category: 'cancelled',
    evidence: evidence('cancellation_record', 'tx-cancel-d'),
  }),
  makeRecord({
    pactId: 'pact-paid-b',
    counterparty: COUNTERPARTY_B,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-paid-b'),
  }),
  makeRecord({
    pactId: 'pact-refunded-c',
    counterparty: COUNTERPARTY_C,
    category: 'refunded',
    evidence: evidence('refund_receipt', 'tx-refunded-c'),
  }),
];

const splitResolutionRecords: PaidPactRecord[] = [
  makeRecord({
    pactId: 'pact-split-b',
    counterparty: COUNTERPARTY_B,
    category: 'split_resolved',
    finalizedAt: RESOLVED_AT,
    paidAmountMinor: 6_000,
    refundAmountMinor: 4_000,
    evidence: evidence('split_resolution', 'tx-split-b'),
  }),
  makeRecord({
    pactId: 'pact-split-c',
    counterparty: COUNTERPARTY_C,
    category: 'split_resolved',
    finalizedAt: RESOLVED_AT,
    paidAmountMinor: 6_000,
    refundAmountMinor: 4_000,
    evidence: evidence('split_resolution', 'tx-split-c'),
  }),
  makeRecord({
    pactId: 'pact-split-d',
    counterparty: COUNTERPARTY_D,
    category: 'split_resolved',
    finalizedAt: RESOLVED_AT,
    paidAmountMinor: 6_000,
    refundAmountMinor: 4_000,
    evidence: evidence('split_resolution', 'tx-split-d'),
  }),
  makeRecord({
    pactId: 'pact-disputed-e',
    counterparty: COUNTERPARTY_E,
    category: 'disputed',
    finalizedAt: RESOLVED_AT,
    paidAmountMinor: 10_000,
    refundAmountMinor: 0,
    evidence: evidence('dispute_record', 'tx-disputed-e'),
  }),
];

const selfDealingRecords: PaidPactRecord[] = [
  makeRecord({
    pactId: 'pact-self-1',
    counterparty: SUBJECT,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-self-1'),
  }),
  makeRecord({
    pactId: 'pact-self-2',
    counterparty: SUBJECT,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-self-2'),
  }),
  makeRecord({
    pactId: 'pact-self-3',
    counterparty: SUBJECT,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-self-3'),
  }),
  makeRecord({
    pactId: 'pact-self-4',
    counterparty: SUBJECT,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-self-4'),
  }),
  makeRecord({
    pactId: 'pact-paid-b',
    counterparty: COUNTERPARTY_B,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-paid-b'),
  }),
  makeRecord({
    pactId: 'pact-paid-c',
    counterparty: COUNTERPARTY_C,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-paid-c'),
  }),
];

const repeatedCounterpartyRecords: PaidPactRecord[] = [
  ...['1', '2', '3', '4', '5'].map((suffix) =>
    makeRecord({
      pactId: `pact-repeat-b-${suffix}`,
      counterparty: COUNTERPARTY_B,
      category: 'paid',
      finalizedAt: `2026-01-0${suffix}T00:00:00.000Z`,
      evidence: evidence('settlement_receipt', `tx-repeat-b-${suffix}`),
    }),
  ),
  makeRecord({
    pactId: 'pact-paid-c',
    counterparty: COUNTERPARTY_C,
    category: 'paid',
    finalizedAt: '2026-01-08T00:00:00.000Z',
    evidence: evidence('settlement_receipt', 'tx-paid-c'),
  }),
];

const legacyQualityRecords: PaidPactRecord[] = [
  makeRecord({
    pactId: 'pact-paid-b',
    counterparty: COUNTERPARTY_B,
    category: 'paid',
    evidence: evidence('settlement_receipt', 'tx-paid-b'),
  }),
  Object.assign(
    makeRecord({
      pactId: 'pact-paid-c',
      counterparty: COUNTERPARTY_C,
      category: 'paid',
      evidence: evidence('settlement_receipt', 'tx-paid-c'),
    }),
    { rating: 5, qualityClaim: 'excellent' },
  ),
  makeRecord({
    pactId: 'pact-legacy-d',
    counterparty: COUNTERPARTY_D,
    category: 'legacy',
    legacyOutcome: 'fulfilled',
    evidence: evidence('legacy_attestation', 'tx-legacy-d'),
  }),
  makeRecord({
    pactId: 'pact-refunded-e',
    counterparty: COUNTERPARTY_E,
    category: 'refunded',
    evidence: evidence('refund_receipt', 'tx-refunded-e'),
  }),
  makeRecord({
    pactId: 'pact-disputed-f',
    counterparty: COUNTERPARTY_F,
    category: 'disputed',
    evidence: evidence('dispute_record', 'tx-disputed-f'),
  }),
];

export const ELIGIBLE_PAID_FIXTURE: PaidHistoryFixture = {
  name: 'eligible-paid-history',
  description: 'Three on-time paid pacts with three distinct counterparties qualify.',
  subject: SUBJECT,
  records: eligiblePaidRecords,
  expected: summary({
    eligible: true,
    reasonCodes: [],
    categories: categories({ paid: 3 }),
    qualifying: qualifying({
      total: 3,
      paidOnTime: 3,
      distinctCounterparties: 3,
    }),
    diagnostics: diagnostics({ inputRecords: 3, acceptedRecords: 3 }),
  }),
  privateValues: [
    COUNTERPARTY_B,
    COUNTERPARTY_C,
    COUNTERPARTY_D,
    'pact-paid-b',
    'pact-paid-c',
    'pact-paid-d',
    'tx-paid-b',
    'tx-paid-c',
    'tx-paid-d',
    DUE_AT,
  ],
};

export const CANCELLATIONS_FIXTURE: PaidHistoryFixture = {
  name: 'cancellations',
  description:
    'Cancellations are neutral, refunds are not completions, and one paid pact is insufficient history.',
  subject: SUBJECT,
  records: cancellationRecords,
  expected: summary({
    eligible: false,
    reasonCodes: [
      'insufficient_qualifying_history',
      'insufficient_distinct_counterparties',
    ],
    categories: categories({ paid: 1, refunded: 1, cancelled: 3 }),
    qualifying: qualifying({
      total: 1,
      paidOnTime: 1,
      distinctCounterparties: 1,
    }),
    diagnostics: diagnostics({ inputRecords: 5, acceptedRecords: 5 }),
  }),
  privateValues: [
    COUNTERPARTY_B,
    COUNTERPARTY_C,
    COUNTERPARTY_D,
    'pact-cancel-b',
    'pact-refunded-c',
    'tx-cancel-b',
    'tx-refunded-c',
  ],
};

export const SPLIT_RESOLUTION_FIXTURE: PaidHistoryFixture = {
  name: 'split-resolution',
  description:
    'Final split resolutions with both payment and refund qualify; an unresolved dispute does not.',
  subject: SUBJECT,
  records: splitResolutionRecords,
  expected: summary({
    eligible: true,
    reasonCodes: [],
    categories: categories({ splitResolved: 3, disputed: 1 }),
    qualifying: qualifying({
      total: 3,
      splitResolved: 3,
      distinctCounterparties: 3,
    }),
    diagnostics: diagnostics({ inputRecords: 4, acceptedRecords: 4 }),
  }),
  privateValues: [
    COUNTERPARTY_B,
    COUNTERPARTY_C,
    COUNTERPARTY_D,
    COUNTERPARTY_E,
    'pact-split-b',
    'tx-split-b',
    'tx-disputed-e',
  ],
};

export const SELF_DEALING_FIXTURE: PaidHistoryFixture = {
  name: 'self-dealing',
  description:
    'Self-wallet paid records are rejected and cannot inflate history; two arms-length pacts remain insufficient.',
  subject: SUBJECT,
  records: selfDealingRecords,
  expected: summary({
    eligible: false,
    reasonCodes: ['insufficient_qualifying_history'],
    categories: categories({ paid: 2 }),
    qualifying: qualifying({
      total: 2,
      paidOnTime: 2,
      distinctCounterparties: 2,
    }),
    diagnostics: diagnostics({
      inputRecords: 6,
      acceptedRecords: 2,
      rejectedRecords: 4,
      rejectionReasons: { self_dealing: 4 },
    }),
  }),
  privateValues: [
    COUNTERPARTY_B,
    COUNTERPARTY_C,
    'pact-self-1',
    'pact-paid-b',
    'tx-self-1',
    'tx-paid-b',
  ],
};

export const REPEATED_COUNTERPARTY_FIXTURE: PaidHistoryFixture = {
  name: 'repeated-counterparty',
  description:
    'Five paid pacts with one counterparty count at most two; the third counted pact comes from a second counterparty.',
  subject: SUBJECT,
  records: repeatedCounterpartyRecords,
  expected: summary({
    eligible: true,
    reasonCodes: [],
    categories: categories({ paid: 6 }),
    qualifying: qualifying({
      total: 3,
      paidOnTime: 3,
      distinctCounterparties: 2,
      repeatedCounterpartyExcluded: 3,
    }),
    diagnostics: diagnostics({ inputRecords: 6, acceptedRecords: 6 }),
  }),
  privateValues: [
    COUNTERPARTY_B,
    COUNTERPARTY_C,
    'pact-repeat-b-3',
    'pact-repeat-b-5',
    'tx-repeat-b-1',
  ],
};

export const LEGACY_REFUNDED_DISPUTED_FIXTURE: PaidHistoryFixture = {
  name: 'legacy-refunded-disputed-and-quality-claims',
  description:
    'Legacy attestations, refunds, unresolved disputes, and subjective quality claims never become paid completions.',
  subject: SUBJECT,
  records: legacyQualityRecords,
  expected: summary({
    eligible: false,
    reasonCodes: ['insufficient_qualifying_history'],
    categories: categories({ paid: 2, refunded: 1, disputed: 1, legacy: 1 }),
    qualifying: qualifying({
      total: 2,
      paidOnTime: 2,
      distinctCounterparties: 2,
    }),
    diagnostics: diagnostics({ inputRecords: 5, acceptedRecords: 5 }),
  }),
  privateValues: [
    COUNTERPARTY_B,
    COUNTERPARTY_C,
    COUNTERPARTY_D,
    COUNTERPARTY_E,
    COUNTERPARTY_F,
    'pact-paid-b',
    'pact-legacy-d',
    'tx-legacy-d',
    'excellent',
    'qualityClaim',
    'rating',
  ],
};

export const WORKED_EXAMPLES: readonly PaidHistoryFixture[] = [
  ELIGIBLE_PAID_FIXTURE,
  CANCELLATIONS_FIXTURE,
  SPLIT_RESOLUTION_FIXTURE,
  SELF_DEALING_FIXTURE,
  REPEATED_COUNTERPARTY_FIXTURE,
  LEGACY_REFUNDED_DISPUTED_FIXTURE,
];
