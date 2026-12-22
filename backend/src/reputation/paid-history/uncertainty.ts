/**
 * Uncertainty envelope for the `pact-005.v1` eligibility projection (PACT-119).
 *
 * The policy already answers "is this subject eligible?". This module answers the
 * follow-up "how much should a consumer trust that answer, and why?" — as reason
 * codes instead of a single universal trust rating. It is a pure function of the
 * public {@link PaidHistorySummary}, so it is deterministic and leaks nothing extra.
 *
 * It deliberately never returns a "certain" state: distinct counterparties cannot be
 * proven to be independent entities, so `low` is the floor.
 */

import {
  type PaidHistorySummary,
  type PaidHistoryUncertainty,
  type PaidHistoryUncertaintyFactor,
  type PaidHistoryUncertaintyLevel,
} from './types';

/** Canonical order of uncertainty factors. `computePaidHistoryUncertainty` follows it. */
export const PAID_HISTORY_UNCERTAINTY_FACTOR_ORDER: readonly PaidHistoryUncertaintyFactor[] = [
  'no_verified_history',
  'ineligible',
  'at_completion_threshold',
  'at_counterparty_threshold',
  'counterparty_cap_applied',
  'rejected_records_present',
  'duplicate_conflicts_present',
  'identity_diversity_unverified',
];

/**
 * Derives the uncertainty envelope from an evaluated summary.
 *
 * Level rules (deterministic):
 * - `high`     — no verified records were accepted; there is nothing to reason about.
 * - `moderate` — the subject is ineligible, or the eligible result sits on a threshold
 *                or was shaped by exclusions/rejections.
 * - `low`      — eligible with margin above both thresholds and no rejected records,
 *                no cap exclusions, and no duplicate conflicts.
 */
export function computePaidHistoryUncertainty(
  summary: PaidHistorySummary,
): PaidHistoryUncertainty {
  const { eligible, qualifying, diagnostics, requirements } = summary;

  const qualifyingCompletionsNeeded = Math.max(
    0,
    requirements.minimumQualifyingCompletedPacts - qualifying.total,
  );
  const distinctCounterpartiesNeeded = Math.max(
    0,
    requirements.minimumDistinctCounterparties - qualifying.distinctCounterparties,
  );
  const countedExcludedByCap = qualifying.repeatedCounterpartyExcluded;

  const present = new Set<PaidHistoryUncertaintyFactor>();

  if (diagnostics.acceptedRecords === 0) present.add('no_verified_history');
  if (!eligible) present.add('ineligible');
  if (eligible && qualifying.total === requirements.minimumQualifyingCompletedPacts) {
    present.add('at_completion_threshold');
  }
  if (
    eligible &&
    qualifying.distinctCounterparties === requirements.minimumDistinctCounterparties
  ) {
    present.add('at_counterparty_threshold');
  }
  if (countedExcludedByCap > 0) present.add('counterparty_cap_applied');
  if (diagnostics.rejectedRecords > 0) present.add('rejected_records_present');
  if ((diagnostics.rejectionReasons.duplicate_conflict ?? 0) > 0) {
    present.add('duplicate_conflicts_present');
  }

  // The policy cannot verify that distinct counterparties are not one controlling
  // entity. This is a permanent residual uncertainty, so a projection never claims
  // to have identified every human behind the history.
  present.add('identity_diversity_unverified');

  const factors = PAID_HISTORY_UNCERTAINTY_FACTOR_ORDER.filter((factor) =>
    present.has(factor),
  );

  const boundary =
    present.has('at_completion_threshold') ||
    present.has('at_counterparty_threshold') ||
    present.has('counterparty_cap_applied') ||
    present.has('rejected_records_present') ||
    present.has('duplicate_conflicts_present');

  let level: PaidHistoryUncertaintyLevel;
  if (diagnostics.acceptedRecords === 0) {
    level = 'high';
  } else if (!eligible || boundary) {
    level = 'moderate';
  } else {
    level = 'low';
  }

  return {
    level,
    factors,
    qualifyingCompletionsNeeded,
    distinctCounterpartiesNeeded,
    countedExcludedByCap,
  };
}
