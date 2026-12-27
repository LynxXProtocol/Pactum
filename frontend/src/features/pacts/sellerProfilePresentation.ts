import {
  SELLER_PROFILE_POLICY_VERSION,
  SELLER_PROFILE_STALE_AFTER_MS,
  type SellerProfileLoadResult,
  type SellerProfileReasonCode,
  type SellerProfileRejectionReason,
  type SellerProfileRequirements,
  type SellerProfileUncertaintyFactor,
  type SellerProfileUncertaintyLevel,
} from './sellerProfileTypes';

/**
 * Pure presentation model for the seller profile and sample-size view (PACT-123).
 *
 * Keeping this derivation pure means every count, threshold message, limitation and
 * freshness label can be unit-tested without a DOM, and the view itself only renders
 * the allowlisted public fields in the snapshot plus clearly separated legacy counters.
 */

export type SellerProfileMetricKey =
  | 'countedCompletions'
  | 'paidOnTime'
  | 'late'
  | 'splitResolved'
  | 'distinctCounterparties'
  | 'excludedByCap';

export type SellerProfileUncountedCategoryKey = 'refunded' | 'disputed' | 'cancelled';

export interface SellerProfileMetric {
  key: SellerProfileMetricKey;
  label: string;
  value: number;
  hint: string;
}

export interface SellerProfileUncountedCategory {
  key: SellerProfileUncountedCategoryKey;
  label: string;
  value: number;
}

export interface SellerProfileDiagnosticRow {
  reason: SellerProfileRejectionReason;
  label: string;
  count: number;
}

export interface SellerProfileLimitation {
  code: SellerProfileUncertaintyFactor | 'settlement_outcomes_only';
  label: string;
  detail: string;
}

export interface SellerProfileFreshnessView {
  source: 'server_projection' | 'paid_history_summary';
  sourceLabel: string;
  timestamp: string;
  timestampLabel: string;
  timestampDisplay: string;
  ageMs: number;
  ageLabel: string;
  isStale: boolean;
  staleReason: string | null;
  detail: string;
}

export interface SellerProfileLegacyView {
  counters: SellerProfileLoadResult['legacy'];
  error: string | null;
  hasData: boolean;
}

export interface SellerProfileViewModel {
  subject: string;
  policyVersion: string;
  contractVersion: string;
  eligible: boolean;
  eligibilityLabel: string;
  eligibilityDetail: string;
  eligibilityReasons: string[];
  requirements: SellerProfileRequirements;
  counted: SellerProfileMetric[];
  threshold: {
    completionsCounted: number;
    completionsMinimum: number;
    completionsNeeded: number;
    completionsMet: boolean;
    distinctCounted: number;
    distinctMinimum: number;
    distinctNeeded: number;
    distinctMet: boolean;
    capPerClient: number;
    excludedByCap: number;
  };
  uncounted: SellerProfileUncountedCategory[];
  legacyCategoryRecords: number;
  capExplanation: string;
  uncertainty: {
    level: SellerProfileUncertaintyLevel;
    label: string;
    description: string;
    factors: SellerProfileUncertaintyFactor[];
    source: 'server' | 'derived';
    excludedByCap: number;
  };
  limitations: SellerProfileLimitation[];
  diagnostics: {
    inputRecords: number;
    acceptedRecords: number;
    rejectedRecords: number;
    duplicateRecordsIgnored: number;
    rejectionReasons: SellerProfileDiagnosticRow[];
  };
  freshness: SellerProfileFreshnessView;
  isEmpty: boolean;
  emptyDetail: string | null;
  legacy: SellerProfileLegacyView;
  privacyNote: string;
}

export const SELLER_PROFILE_REJECTION_LABELS: Record<SellerProfileRejectionReason, string> = {
  invalid_record: 'Invalid record',
  subject_mismatch: 'Subject mismatch',
  unverified_evidence: 'Unverified evidence',
  evidence_kind_mismatch: 'Evidence kind mismatch',
  self_dealing: 'Self-dealing (same address)',
  category_terms_mismatch: 'Category terms mismatch',
  duplicate_conflict: 'Conflicting duplicate',
};

const UNCERTAINTY_DESCRIPTIONS: Record<SellerProfileUncertaintyLevel, string> = {
  high: 'High uncertainty: no verified paid-history records have been accepted yet, so there is no sample to reason about.',
  moderate:
    'Moderate uncertainty: the sample is below threshold, sits on a boundary, or was shaped by exclusions or rejections.',
  low: 'Low uncertainty: eligible with margin above both thresholds and no exclusions or rejections. This is still not a guarantee that distinct clients are independent.',
};

const UNCERTAINTY_LABELS: Record<SellerProfileUncertaintyLevel, string> = {
  high: 'High uncertainty',
  moderate: 'Moderate uncertainty',
  low: 'Low uncertainty',
};

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatSellerProfileTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function formatSellerProfileAge(ageMs: number): string {
  const safeAge = Number.isFinite(ageMs) ? Math.max(0, ageMs) : 0;
  if (safeAge < 60_000) return 'less than a minute';
  if (safeAge < 3_600_000) return pluralize(Math.floor(safeAge / 60_000), 'minute');
  if (safeAge < 86_400_000) return pluralize(Math.floor(safeAge / 3_600_000), 'hour');
  return pluralize(Math.floor(safeAge / 86_400_000), 'day');
}

function eligibilityReasonText(
  code: SellerProfileReasonCode,
  threshold: SellerProfileViewModel['threshold'],
): string {
  if (code === 'insufficient_qualifying_history') {
    return `Needs ${pluralize(threshold.completionsNeeded, 'more counted qualifying completion')} to reach the minimum of ${threshold.completionsMinimum}.`;
  }
  return `Needs ${pluralize(threshold.distinctNeeded, 'more distinct client')} to reach the minimum of ${threshold.distinctMinimum}.`;
}

function limitationsFor(
  factors: readonly SellerProfileUncertaintyFactor[],
  input: {
    requirements: SellerProfileRequirements;
    excludedByCap: number;
    rejectedRecords: number;
    duplicateConflictCount: number;
  },
): SellerProfileLimitation[] {
  const { requirements, excludedByCap, rejectedRecords, duplicateConflictCount } = input;
  const limitations: SellerProfileLimitation[] = [];
  for (const factor of factors) {
    switch (factor) {
      case 'no_verified_history':
        limitations.push({
          code: factor,
          label: 'No verified history',
          detail: 'No verified paid-history records have been accepted yet.',
        });
        break;
      case 'ineligible':
        limitations.push({
          code: factor,
          label: 'Sample size not yet met',
          detail: 'The address does not currently meet the sample-size eligibility threshold.',
        });
        break;
      case 'at_completion_threshold':
        limitations.push({
          code: factor,
          label: 'At completion threshold',
          detail: `Eligibility sits exactly at the minimum of ${requirements.minimumQualifyingCompletedPacts} counted completions; one fewer would be ineligible.`,
        });
        break;
      case 'at_counterparty_threshold':
        limitations.push({
          code: factor,
          label: 'At distinct-client threshold',
          detail: `Eligibility sits exactly at the minimum of ${requirements.minimumDistinctCounterparties} distinct clients.`,
        });
        break;
      case 'counterparty_cap_applied':
        limitations.push({
          code: factor,
          label: 'Client cap applied',
          detail: `${pluralize(excludedByCap, 'qualifying pact')} left out because one client can contribute at most ${requirements.maxCountedPactsPerCounterparty} counted pacts.`,
        });
        break;
      case 'rejected_records_present':
        limitations.push({
          code: factor,
          label: 'Rejected records excluded',
          detail: `${pluralize(rejectedRecords, 'record')} failed paid-history validation and are excluded from every count.`,
        });
        break;
      case 'duplicate_conflicts_present':
        limitations.push({
          code: factor,
          label: 'Duplicate conflicts excluded',
          detail: `${pluralize(duplicateConflictCount, 'conflicting duplicate record')} rejected.`,
        });
        break;
      case 'identity_diversity_unverified':
        limitations.push({
          code: factor,
          label: 'Client independence not verified',
          detail:
            'Distinct clients are counted from separate addresses. The policy cannot prove those addresses are independent people or entities, so even low uncertainty is not a guarantee.',
        });
        break;
      default:
        break;
    }
  }
  limitations.push({
    code: 'settlement_outcomes_only',
    label: 'Settlement outcomes only',
    detail:
      'Paid-history counts describe verified settlement outcomes, not the quality of any work. Ratings, reviews and quality claims are excluded.',
  });
  return limitations;
}

export function buildSellerProfileViewModel(
  data: SellerProfileLoadResult,
  now: Date | number = new Date(),
): SellerProfileViewModel {
  const { profile, legacy, legacyError } = data;
  const { qualifying, categories, requirements, diagnostics, uncertainty, freshness } = profile;
  const nowMs = typeof now === 'number' ? now : now.getTime();

  const completionsNeeded = Math.max(
    0,
    requirements.minimumQualifyingCompletedPacts - qualifying.total,
  );
  const distinctNeeded = Math.max(
    0,
    requirements.minimumDistinctCounterparties - qualifying.distinctCounterparties,
  );
  const threshold: SellerProfileViewModel['threshold'] = {
    completionsCounted: qualifying.total,
    completionsMinimum: requirements.minimumQualifyingCompletedPacts,
    completionsNeeded,
    completionsMet: qualifying.total >= requirements.minimumQualifyingCompletedPacts,
    distinctCounted: qualifying.distinctCounterparties,
    distinctMinimum: requirements.minimumDistinctCounterparties,
    distinctNeeded,
    distinctMet: qualifying.distinctCounterparties >= requirements.minimumDistinctCounterparties,
    capPerClient: requirements.maxCountedPactsPerCounterparty,
    excludedByCap: qualifying.repeatedCounterpartyExcluded,
  };

  const eligibilityReasons = profile.eligible
    ? []
    : profile.reasonCodes.map((code) => eligibilityReasonText(code, threshold));
  if (!profile.eligible && eligibilityReasons.length === 0) {
    eligibilityReasons.push('The address does not yet meet the sample-size requirements.');
  }

  const eligibilityDetail = profile.eligible
    ? `Meets the sample-size threshold with ${pluralize(qualifying.total, 'counted qualifying completion')} across ${pluralize(qualifying.distinctCounterparties, 'distinct client')}.`
    : 'This address has not yet reached the sample-size threshold.';

  const counted: SellerProfileMetric[] = [
    {
      key: 'countedCompletions',
      label: 'Counted completions',
      value: qualifying.total,
      hint: 'Qualifying completions counted after the per-client cap.',
    },
    {
      key: 'paidOnTime',
      label: 'Paid on time',
      value: qualifying.paidOnTime,
      hint: 'Counted full payments finalized on or before the due date.',
    },
    {
      key: 'late',
      label: 'Late completions',
      value: qualifying.late,
      hint: 'Counted full payments finalized after the due date.',
    },
    {
      key: 'splitResolved',
      label: 'Split-resolved',
      value: qualifying.splitResolved,
      hint: 'Counted disputes resolved with both a payment and a refund.',
    },
    {
      key: 'distinctCounterparties',
      label: 'Distinct clients',
      value: qualifying.distinctCounterparties,
      hint: 'Distinct counterparties behind the counted completions.',
    },
    {
      key: 'excludedByCap',
      label: 'Excluded by client cap',
      value: qualifying.repeatedCounterpartyExcluded,
      hint: `Qualifying pacts beyond the cap of ${requirements.maxCountedPactsPerCounterparty} per client.`,
    },
  ];

  const uncounted: SellerProfileUncountedCategory[] = [
    { key: 'refunded', label: 'Refunded (not counted)', value: categories.refunded },
    { key: 'disputed', label: 'Disputed / unresolved (not counted)', value: categories.disputed },
    { key: 'cancelled', label: 'Cancelled (not counted)', value: categories.cancelled },
  ];

  const capExplanation =
    qualifying.repeatedCounterpartyExcluded > 0
      ? `At most ${pluralize(requirements.maxCountedPactsPerCounterparty, 'qualifying pact')} per client count toward eligibility. ${pluralize(qualifying.repeatedCounterpartyExcluded, 'qualifying pact')} ${qualifying.repeatedCounterpartyExcluded === 1 ? 'was' : 'were'} excluded by this cap.`
      : `At most ${pluralize(requirements.maxCountedPactsPerCounterparty, 'qualifying pact')} per client count toward eligibility. No qualifying pacts were excluded by this cap.`;

  const rejectionReasons: SellerProfileDiagnosticRow[] = (
    Object.entries(diagnostics.rejectionReasons) as [SellerProfileRejectionReason, number][]
  )
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => ({
      reason,
      label: SELLER_PROFILE_REJECTION_LABELS[reason] ?? reason,
      count,
    }));

  const limitations = limitationsFor(uncertainty.factors, {
    requirements,
    excludedByCap: qualifying.repeatedCounterpartyExcluded,
    rejectedRecords: diagnostics.rejectedRecords,
    duplicateConflictCount: diagnostics.rejectionReasons.duplicate_conflict ?? 0,
  });

  const timestamp = freshness.projectedAt ?? freshness.fetchedAt;
  const timestampMs = Date.parse(timestamp);
  const ageMs = Number.isFinite(timestampMs) ? Math.max(0, nowMs - timestampMs) : 0;
  const isStale = freshness.serverMarkedStale || ageMs > SELLER_PROFILE_STALE_AFTER_MS;
  const ageLabel = formatSellerProfileAge(ageMs);
  let staleReason: string | null = null;
  if (freshness.serverMarkedStale) {
    staleReason = 'The server marked this snapshot as behind the latest projection.';
  } else if (ageMs > SELLER_PROFILE_STALE_AFTER_MS) {
    staleReason = `The snapshot is older than 24 hours (${ageLabel} old).`;
  }

  const freshnessView: SellerProfileFreshnessView = {
    source: freshness.source,
    sourceLabel:
      freshness.source === 'server_projection'
        ? 'PACT-119 projection (projectedAt)'
        : 'Paid-history summary received by this browser (fetchedAt)',
    timestamp,
    timestampLabel: freshness.source === 'server_projection' ? 'Projected at' : 'Fetched at',
    timestampDisplay: formatSellerProfileTimestamp(timestamp),
    ageMs,
    ageLabel,
    isStale,
    staleReason,
    detail:
      freshness.source === 'server_projection'
        ? `Server projection timestamp: ${formatSellerProfileTimestamp(timestamp)} (${ageLabel} old).`
        : `No server projection timestamp was returned, so freshness uses when this browser received the summary: ${formatSellerProfileTimestamp(timestamp)} (${ageLabel} old).`,
  };

  const isEmpty =
    diagnostics.inputRecords === 0 &&
    Object.values(categories).every((value) => value === 0) &&
    qualifying.total === 0;

  return {
    subject: profile.subject,
    policyVersion: SELLER_PROFILE_POLICY_VERSION,
    contractVersion: profile.contractVersion,
    eligible: profile.eligible,
    eligibilityLabel: profile.eligible ? 'Sample-size eligible' : 'Not yet sample-size eligible',
    eligibilityDetail,
    eligibilityReasons,
    requirements,
    counted,
    threshold,
    uncounted,
    legacyCategoryRecords: categories.legacy,
    capExplanation,
    uncertainty: {
      level: uncertainty.level,
      label: UNCERTAINTY_LABELS[uncertainty.level],
      description: UNCERTAINTY_DESCRIPTIONS[uncertainty.level],
      factors: uncertainty.factors,
      source: profile.uncertaintySource,
      excludedByCap: uncertainty.countedExcludedByCap,
    },
    limitations,
    diagnostics: {
      inputRecords: diagnostics.inputRecords,
      acceptedRecords: diagnostics.acceptedRecords,
      rejectedRecords: diagnostics.rejectedRecords,
      duplicateRecordsIgnored: diagnostics.duplicateRecordsIgnored,
      rejectionReasons,
    },
    freshness: freshnessView,
    isEmpty,
    emptyDetail: isEmpty
      ? `No verified paid history has been recorded for this address yet. Eligibility starts at ${requirements.minimumQualifyingCompletedPacts} counted qualifying completions across ${requirements.minimumDistinctCounterparties} distinct clients.`
      : null,
    legacy: {
      counters: legacy,
      error: legacyError,
      hasData: legacy !== null,
    },
    privacyNote:
      'Public paid-history view: aggregate counts only. Private pact terms, counterparty addresses, pact IDs, amounts, evidence references and signing material are never shown.',
  };
}
