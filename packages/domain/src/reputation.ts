/**
 * Deterministic reputation count, rate, and sample-size rules (PACT-118 / issue #507).
 *
 * Single source of truth shared across backend, CLI, ZK, and frontend clients so
 * no client invents its own rounding, baseline, or score-weighting formula.
 *
 * Legacy contract (`trust_score.rs`, 0..100 time-decayed), CLI (deprecated), and
 * ZK (`zk/src/score.ts`, 0..1000) scores are explicitly labeled and never equated
 * with these deterministic rates or with PACT-005 paid-history eligibility.
 */

export const REPUTATION_RULES_VERSION = 'pact-118.v1' as const;

export const LEGACY_SCORE_MODELS = {
  CONTRACT_TIME_DECAY: 'legacy-contract-time-decay-v0',
  ZK_OUTCOMES: 'legacy-contract-outcomes-v0',
  CLI_OUTCOMES: 'legacy-cli-outcomes-v0',
} as const;

export type LegacyScoreModel =
  (typeof LEGACY_SCORE_MODELS)[keyof typeof LEGACY_SCORE_MODELS];

export interface ReputationOutcomeCounts {
  fulfilled: number;
  late: number;
  breached: number;
}

export interface ReputationRatesBasisPoints {
  /** Floor-divided on-time fulfillment rate in basis points (0..10000). */
  onTimeRateBps: number;
  /** Floor-divided total completion (fulfilled + late) rate in basis points (0..10000). */
  completionRateBps: number;
  /** Floor-divided breach rate in basis points (0..10000). */
  breachRateBps: number;
}

export interface ReputationRatesPercent {
  /** Floor-divided integer percentage (0..100). */
  onTimePercent: number;
  /** Floor-divided integer percentage (0..100). */
  completionPercent: number;
  /** Floor-divided integer percentage (0..100). */
  breachPercent: number;
}

export interface DeterministicReputationSummary {
  policyVersion: typeof REPUTATION_RULES_VERSION;
  sampleSize: number;
  counts: ReputationOutcomeCounts & { total: number };
  ratesBasisPoints: ReputationRatesBasisPoints;
  ratesPercent: ReputationRatesPercent;
}

export interface LabeledLegacyScore {
  isLegacy: true;
  model: LegacyScoreModel;
  value: number;
  scale: '0..100' | '0..1000';
  sampleSize: number;
  warning: string;
}

export interface ReputationRuleFixture {
  name: string;
  counts: ReputationOutcomeCounts;
  expected: DeterministicReputationSummary;
}

function assertNonNegativeSafeInt(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Reputation count "${field}" must be a non-negative safe integer`);
  }
}

/**
 * Computes deterministic counts, sample size, and integer basis-point / percent
 * rates using floor division (`Math.floor((count * 10_000) / sampleSize)`).
 * Empty histories (`sampleSize === 0`) always yield 0 rates—never a synthetic 50 or 100.
 */
export function computeDeterministicReputation(
  counts: ReputationOutcomeCounts,
): DeterministicReputationSummary {
  assertNonNegativeSafeInt(counts.fulfilled, 'fulfilled');
  assertNonNegativeSafeInt(counts.late, 'late');
  assertNonNegativeSafeInt(counts.breached, 'breached');

  const sampleSize = counts.fulfilled + counts.late + counts.breached;
  assertNonNegativeSafeInt(sampleSize, 'sampleSize');

  if (sampleSize === 0) {
    return {
      policyVersion: REPUTATION_RULES_VERSION,
      sampleSize: 0,
      counts: { fulfilled: 0, late: 0, breached: 0, total: 0 },
      ratesBasisPoints: {
        onTimeRateBps: 0,
        completionRateBps: 0,
        breachRateBps: 0,
      },
      ratesPercent: {
        onTimePercent: 0,
        completionPercent: 0,
        breachPercent: 0,
      },
    };
  }

  const completed = counts.fulfilled + counts.late;
  const onTimeRateBps = Math.floor((counts.fulfilled * 10_000) / sampleSize);
  const completionRateBps = Math.floor((completed * 10_000) / sampleSize);
  const breachRateBps = Math.floor((counts.breached * 10_000) / sampleSize);

  return {
    policyVersion: REPUTATION_RULES_VERSION,
    sampleSize,
    counts: {
      fulfilled: counts.fulfilled,
      late: counts.late,
      breached: counts.breached,
      total: sampleSize,
    },
    ratesBasisPoints: {
      onTimeRateBps,
      completionRateBps,
      breachRateBps,
    },
    ratesPercent: {
      onTimePercent: Math.floor(onTimeRateBps / 100),
      completionPercent: Math.floor(completionRateBps / 100),
      breachPercent: Math.floor(breachRateBps / 100),
    },
  };
}

/**
 * Wraps a legacy score (on-chain time-decay 0..100, ZK 0..1000, or deprecated CLI)
 * with explicit model metadata so clients cannot equate it with `pact-118.v1` or `pact-005.v1`.
 */
export function labelLegacyScore(
  model: LegacyScoreModel,
  value: number,
  sampleSize: number,
): LabeledLegacyScore {
  assertNonNegativeSafeInt(sampleSize, 'sampleSize');
  const scale = model === LEGACY_SCORE_MODELS.ZK_OUTCOMES ? '0..1000' : '0..100';
  return {
    isLegacy: true,
    model,
    value,
    scale,
    sampleSize,
    warning:
      `Legacy score (${model}, scale ${scale}) reflects issuer-only outcome counters ` +
      'and must not be equated with deterministic rates or paid-history eligibility.',
  };
}

/** Shared deterministic fixtures for cross-client parity tests. */
export const DETERMINISTIC_REPUTATION_FIXTURES: readonly ReputationRuleFixture[] = [
  {
    name: 'empty-history',
    counts: { fulfilled: 0, late: 0, breached: 0 },
    expected: {
      policyVersion: REPUTATION_RULES_VERSION,
      sampleSize: 0,
      counts: { fulfilled: 0, late: 0, breached: 0, total: 0 },
      ratesBasisPoints: { onTimeRateBps: 0, completionRateBps: 0, breachRateBps: 0 },
      ratesPercent: { onTimePercent: 0, completionPercent: 0, breachPercent: 0 },
    },
  },
  {
    name: 'perfect-three-pacts',
    counts: { fulfilled: 3, late: 0, breached: 0 },
    expected: {
      policyVersion: REPUTATION_RULES_VERSION,
      sampleSize: 3,
      counts: { fulfilled: 3, late: 0, breached: 0, total: 3 },
      ratesBasisPoints: { onTimeRateBps: 10_000, completionRateBps: 10_000, breachRateBps: 0 },
      ratesPercent: { onTimePercent: 100, completionPercent: 100, breachPercent: 0 },
    },
  },
  {
    name: 'mixed-outcomes-floor-rounding',
    counts: { fulfilled: 2, late: 1, breached: 1 },
    expected: {
      policyVersion: REPUTATION_RULES_VERSION,
      sampleSize: 4,
      counts: { fulfilled: 2, late: 1, breached: 1, total: 4 },
      ratesBasisPoints: { onTimeRateBps: 5_000, completionRateBps: 7_500, breachRateBps: 2_500 },
      ratesPercent: { onTimePercent: 50, completionPercent: 75, breachPercent: 25 },
    },
  },
  {
    name: 'non-terminating-thirds',
    counts: { fulfilled: 1, late: 1, breached: 1 },
    expected: {
      policyVersion: REPUTATION_RULES_VERSION,
      sampleSize: 3,
      counts: { fulfilled: 1, late: 1, breached: 1, total: 3 },
      ratesBasisPoints: { onTimeRateBps: 3_333, completionRateBps: 6_666, breachRateBps: 3_333 },
      ratesPercent: { onTimePercent: 33, completionPercent: 66, breachPercent: 33 },
    },
  },
] as const;
