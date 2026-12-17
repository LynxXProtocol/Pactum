import {
  MAX_COUNTED_PACTS_PER_COUNTERPARTY,
  MIN_DISTINCT_COUNTERPARTIES,
  MIN_QUALIFYING_COMPLETED_PACTS,
  PAID_HISTORY_POLICY_VERSION,
  type LegacyOutcome,
  type PaidHistoryCategoryCounts,
  type PaidHistoryDiagnostics,
  type PaidHistoryEligibilityReason,
  type PaidHistoryQualifyingCounts,
  type PaidHistoryReasonCode,
  type PaidHistoryRejectionReason,
  type PaidHistorySummary,
  type PaidPactCategory,
  type PaidPactEvidenceKind,
  type PaidPactRecord,
} from './types';

const CATEGORIES: readonly PaidPactCategory[] = [
  'paid',
  'late',
  'split_resolved',
  'refunded',
  'disputed',
  'cancelled',
  'legacy',
];

const EVIDENCE_KINDS: readonly PaidPactEvidenceKind[] = [
  'settlement_receipt',
  'refund_receipt',
  'split_resolution',
  'dispute_record',
  'cancellation_record',
  'legacy_attestation',
];

const LEGACY_OUTCOMES: readonly LegacyOutcome[] = ['fulfilled', 'late', 'breached'];

const CATEGORY_EVIDENCE: Record<PaidPactCategory, PaidPactEvidenceKind> = {
  paid: 'settlement_receipt',
  late: 'settlement_receipt',
  split_resolved: 'split_resolution',
  refunded: 'refund_receipt',
  disputed: 'dispute_record',
  cancelled: 'cancellation_record',
  legacy: 'legacy_attestation',
};

const REJECTION_REASON_ORDER: readonly PaidHistoryRejectionReason[] = [
  'invalid_record',
  'subject_mismatch',
  'unverified_evidence',
  'evidence_kind_mismatch',
  'self_dealing',
  'category_terms_mismatch',
  'duplicate_conflict',
];

const ELIGIBILITY_REASON_ORDER: readonly PaidHistoryEligibilityReason[] = [
  'insufficient_qualifying_history',
  'insufficient_distinct_counterparties',
];

type NormalizedRecord = {
  pactId: string;
  subject: string;
  counterparty: string;
  category: PaidPactCategory;
  dueAtMs: number;
  finalizedAtMs: number;
  paidAmountMinor: number;
  refundAmountMinor: number;
  evidenceKind: PaidPactEvidenceKind;
  evidenceReference: string | undefined;
  legacyOutcome: LegacyOutcome | undefined;
};

type ValidationResult =
  | { ok: true; record: NormalizedRecord }
  | { ok: false; reason: PaidHistoryRejectionReason };

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function normalizeParty(value: string): string {
  return value.trim().toUpperCase();
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function validateRecord(subject: string, raw: unknown): ValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'invalid_record' };
  }
  const input = raw as Record<string, unknown>;

  if (
    !isNonEmptyString(input.pactId) ||
    !isNonEmptyString(input.subject) ||
    !isNonEmptyString(input.counterparty) ||
    !isOneOf(input.category, CATEGORIES) ||
    !isNonNegativeInteger(input.paidAmountMinor) ||
    !isNonNegativeInteger(input.refundAmountMinor)
  ) {
    return { ok: false, reason: 'invalid_record' };
  }

  const dueAtMs = parseTimestamp(input.dueAt);
  const finalizedAtMs = parseTimestamp(input.finalizedAt);
  if (dueAtMs === null || finalizedAtMs === null) {
    return { ok: false, reason: 'invalid_record' };
  }

  if (!input.evidence || typeof input.evidence !== 'object' || Array.isArray(input.evidence)) {
    return { ok: false, reason: 'invalid_record' };
  }
  const evidence = input.evidence as Record<string, unknown>;
  if (
    !isOneOf(evidence.kind, EVIDENCE_KINDS) ||
    typeof evidence.verified !== 'boolean' ||
    (evidence.reference !== undefined && !isNonEmptyString(evidence.reference))
  ) {
    return { ok: false, reason: 'invalid_record' };
  }

  const category = input.category;
  if (category === 'legacy') {
    if (!isOneOf(input.legacyOutcome, LEGACY_OUTCOMES)) {
      return { ok: false, reason: 'invalid_record' };
    }
  } else if (input.legacyOutcome !== undefined) {
    return { ok: false, reason: 'invalid_record' };
  }

  const recordSubject = normalizeParty(input.subject);
  const counterparty = normalizeParty(input.counterparty);
  if (recordSubject !== subject) {
    return { ok: false, reason: 'subject_mismatch' };
  }

  if (!evidence.verified) {
    return { ok: false, reason: 'unverified_evidence' };
  }

  const evidenceKind = evidence.kind as PaidPactEvidenceKind;
  if (evidenceKind !== CATEGORY_EVIDENCE[category]) {
    return { ok: false, reason: 'evidence_kind_mismatch' };
  }

  if (recordSubject === counterparty) {
    return { ok: false, reason: 'self_dealing' };
  }

  const paid = input.paidAmountMinor as number;
  const refund = input.refundAmountMinor as number;
  const termsValid = (() => {
    switch (category) {
      case 'paid':
        return paid > 0 && refund === 0 && finalizedAtMs <= dueAtMs;
      case 'late':
        return paid > 0 && refund === 0 && finalizedAtMs > dueAtMs;
      case 'split_resolved':
        return paid > 0 && refund > 0;
      case 'refunded':
        return paid > 0 && refund === paid;
      case 'disputed':
        return true;
      case 'cancelled':
      case 'legacy':
        return paid === 0 && refund === 0;
    }
  })();
  if (!termsValid) {
    return { ok: false, reason: 'category_terms_mismatch' };
  }

  return {
    ok: true,
    record: {
      pactId: input.pactId as string,
      subject: recordSubject,
      counterparty,
      category,
      dueAtMs,
      finalizedAtMs,
      paidAmountMinor: paid,
      refundAmountMinor: refund,
      evidenceKind,
      evidenceReference: evidence.reference as string | undefined,
      legacyOutcome: input.legacyOutcome as LegacyOutcome | undefined,
    },
  };
}

function canonicalRecord(record: NormalizedRecord): string {
  return JSON.stringify([
    record.pactId,
    record.subject,
    record.counterparty,
    record.category,
    record.dueAtMs,
    record.finalizedAtMs,
    record.paidAmountMinor,
    record.refundAmountMinor,
    record.evidenceKind,
    record.evidenceReference ?? null,
    record.legacyOutcome ?? null,
  ]);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function zeroCategories(): PaidHistoryCategoryCounts {
  return {
    paid: 0,
    late: 0,
    splitResolved: 0,
    refunded: 0,
    disputed: 0,
    cancelled: 0,
    legacy: 0,
  };
}

function countCategory(
  categories: PaidHistoryCategoryCounts,
  category: PaidPactCategory,
): void {
  switch (category) {
    case 'paid':
      categories.paid += 1;
      break;
    case 'late':
      categories.late += 1;
      break;
    case 'split_resolved':
      categories.splitResolved += 1;
      break;
    case 'refunded':
      categories.refunded += 1;
      break;
    case 'disputed':
      categories.disputed += 1;
      break;
    case 'cancelled':
      categories.cancelled += 1;
      break;
    case 'legacy':
      categories.legacy += 1;
      break;
  }
}

function isQualifyingCategory(category: PaidPactCategory): boolean {
  return category === 'paid' || category === 'late' || category === 'split_resolved';
}

/**
 * Evaluates one subject's final paid-pact records under policy `pact-005.v1`.
 *
 * The result is deterministic and independent of input order:
 * - identical duplicate pact IDs are counted once;
 * - conflicting duplicates are rejected as `duplicate_conflict`;
 * - repeated-counterparty pacts are selected by `(finalizedAt, pactId)` then capped at
 *   `MAX_COUNTED_PACTS_PER_COUNTERPARTY`;
 * - self-dealing records are rejected before they can enter any category count;
 * - quality claims and other unknown fields are ignored and never copied out.
 *
 * Throws only for caller misuse: a missing subject or a non-array records argument.
 */
export function evaluatePaidHistory(
  subjectInput: string,
  records: readonly PaidPactRecord[],
): PaidHistorySummary {
  if (typeof subjectInput !== 'string' || subjectInput.trim().length === 0) {
    throw new Error('Paid history evaluation requires a non-empty subject');
  }
  if (!Array.isArray(records)) {
    throw new TypeError('Paid history evaluation requires an array of records');
  }

  const subject = normalizeParty(subjectInput);
  const rejectionCounts: Partial<Record<PaidHistoryRejectionReason, number>> = {};
  const addRejection = (reason: PaidHistoryRejectionReason, count = 1): void => {
    rejectionCounts[reason] = (rejectionCounts[reason] ?? 0) + count;
  };

  const groups = new Map<string, NormalizedRecord[]>();
  let rejectedRecords = 0;

  for (const raw of records) {
    const validation = validateRecord(subject, raw);
    if (!validation.ok) {
      addRejection(validation.reason);
      rejectedRecords += 1;
      continue;
    }
    const group = groups.get(validation.record.pactId) ?? [];
    group.push(validation.record);
    groups.set(validation.record.pactId, group);
  }

  const accepted: NormalizedRecord[] = [];
  let duplicateRecordsIgnored = 0;

  for (const group of groups.values()) {
    const unique = new Map<string, NormalizedRecord>();
    for (const record of group) {
      const key = canonicalRecord(record);
      if (!unique.has(key)) unique.set(key, record);
    }

    if (unique.size > 1) {
      addRejection('duplicate_conflict', group.length);
      rejectedRecords += group.length;
      continue;
    }

    const only = unique.values().next().value as NormalizedRecord;
    accepted.push(only);
    duplicateRecordsIgnored += group.length - 1;
  }

  const categories = zeroCategories();
  for (const record of accepted) {
    countCategory(categories, record.category);
  }

  const qualifyingRecords = accepted
    .filter((record) => isQualifyingCategory(record.category))
    .sort(
      (a, b) =>
        a.finalizedAtMs - b.finalizedAtMs || compareStrings(a.pactId, b.pactId),
    );

  const perCounterparty = new Map<string, number>();
  const counted: NormalizedRecord[] = [];
  let repeatedCounterpartyExcluded = 0;

  for (const record of qualifyingRecords) {
    const used = perCounterparty.get(record.counterparty) ?? 0;
    if (used >= MAX_COUNTED_PACTS_PER_COUNTERPARTY) {
      repeatedCounterpartyExcluded += 1;
      continue;
    }
    perCounterparty.set(record.counterparty, used + 1);
    counted.push(record);
  }

  const qualifying: PaidHistoryQualifyingCounts = {
    total: counted.length,
    paidOnTime: counted.filter((record) => record.category === 'paid').length,
    late: counted.filter((record) => record.category === 'late').length,
    splitResolved: counted.filter((record) => record.category === 'split_resolved').length,
    distinctCounterparties: new Set(counted.map((record) => record.counterparty)).size,
    repeatedCounterpartyExcluded,
  };

  const eligibilityReasons: PaidHistoryEligibilityReason[] = [];
  if (qualifying.total < MIN_QUALIFYING_COMPLETED_PACTS) {
    eligibilityReasons.push('insufficient_qualifying_history');
  }
  if (qualifying.distinctCounterparties < MIN_DISTINCT_COUNTERPARTIES) {
    eligibilityReasons.push('insufficient_distinct_counterparties');
  }

  const rejectionReasons: Partial<Record<PaidHistoryRejectionReason, number>> = {};
  for (const reason of REJECTION_REASON_ORDER) {
    const count = rejectionCounts[reason];
    if (count !== undefined) rejectionReasons[reason] = count;
  }

  const diagnostics: PaidHistoryDiagnostics = {
    inputRecords: records.length,
    acceptedRecords: accepted.length,
    rejectedRecords,
    duplicateRecordsIgnored,
    rejectionReasons,
  };

  const summary: PaidHistorySummary = {
    policyVersion: PAID_HISTORY_POLICY_VERSION,
    subject,
    eligible: eligibilityReasons.length === 0,
    reasonCodes: ELIGIBILITY_REASON_ORDER.filter((reason) =>
      eligibilityReasons.includes(reason),
    ),
    requirements: {
      minimumQualifyingCompletedPacts: MIN_QUALIFYING_COMPLETED_PACTS,
      minimumDistinctCounterparties: MIN_DISTINCT_COUNTERPARTIES,
      maxCountedPactsPerCounterparty: MAX_COUNTED_PACTS_PER_COUNTERPARTY,
    },
    categories,
    qualifying,
    diagnostics,
  };

  return toPublicPaidHistory(summary);
}

/**
 * Copies only the allowlisted public fields, so an internal summary that later grows
 * private fields cannot leak them through an API response.
 */
export function toPublicPaidHistory(summary: PaidHistorySummary): PaidHistorySummary {
  return {
    policyVersion: summary.policyVersion,
    subject: summary.subject,
    eligible: summary.eligible,
    reasonCodes: [...summary.reasonCodes],
    requirements: { ...summary.requirements },
    categories: { ...summary.categories },
    qualifying: { ...summary.qualifying },
    diagnostics: {
      inputRecords: summary.diagnostics.inputRecords,
      acceptedRecords: summary.diagnostics.acceptedRecords,
      rejectedRecords: summary.diagnostics.rejectedRecords,
      duplicateRecordsIgnored: summary.diagnostics.duplicateRecordsIgnored,
      rejectionReasons: { ...summary.diagnostics.rejectionReasons },
    },
  };
}

export type { PaidHistoryReasonCode };
