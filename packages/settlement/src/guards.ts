/**
 * Pact/policy guards shared by the delivery and escalation paths.
 *
 * All of these fail closed. A guard never "repairs" state: if the pact is not in
 * a state this package is allowed to act on, the call is rejected with a stable
 * error code and the caller decides what to do next.
 */
import { fail } from './errors.js';
import { assetKey, type PactSnapshot, type PolicyReader, type SettlementPolicy } from './types.js';

/**
 * Resolves the exact policy version a pact accepted.
 *
 * Version pinning matters: bumping a policy's grace window or revision limit
 * must not retroactively change the terms of an in-flight pact.
 */
export function resolveAcceptedPolicy(
  pact: PactSnapshot,
  policies: PolicyReader,
): SettlementPolicy {
  const policy = policies.get(pact.acceptedPolicyId, pact.acceptedPolicyVersion);
  if (!policy) {
    fail(
      'POLICY_NOT_FOUND',
      `Accepted policy ${pact.acceptedPolicyId}@${pact.acceptedPolicyVersion} is not available for pact ${pact.pactId}.`,
      {
        pactId: pact.pactId,
        policyId: pact.acceptedPolicyId,
        policyVersion: pact.acceptedPolicyVersion,
      },
    );
  }
  if (policy.version !== pact.acceptedPolicyVersion) {
    fail(
      'POLICY_MISMATCH',
      `Policy ${policy.policyId} resolved at version ${policy.version}, but pact ${pact.pactId} accepted version ${pact.acceptedPolicyVersion}.`,
      {
        pactId: pact.pactId,
        expectedPolicyVersion: pact.acceptedPolicyVersion,
        resolvedPolicyVersion: policy.version,
      },
    );
  }
  return policy;
}

/**
 * Requires a paid, still-open pact.
 *
 * `delivery_before_funding` and `delivery_after_settlement` are the two
 * rejections issue #409 asks for; they are split into distinct codes so the API
 * can return 409 with a precise reason instead of a generic failure.
 */
export function assertFundedAndOpen(pact: PactSnapshot): void {
  switch (pact.fundingState) {
    case 'funded':
      break;
    case 'draft':
    case 'awaiting_funding':
    case 'funding_pending':
      fail(
        'PACT_NOT_FUNDED',
        `Pact ${pact.pactId} is not funded (state: ${pact.fundingState}); delivery cannot be recorded before funding.`,
        { pactId: pact.pactId, fundingState: pact.fundingState },
      );
      break;
    case 'released':
    case 'refunded':
    case 'cancelled':
      fail(
        'PACT_ALREADY_SETTLED',
        `Pact ${pact.pactId} is already settled (state: ${pact.fundingState}); delivery cannot be recorded after settlement.`,
        { pactId: pact.pactId, fundingState: pact.fundingState },
      );
      break;
  }

  if (pact.lifecycle === 'frozen') {
    fail(
      'PACT_FROZEN',
      `Pact ${pact.pactId} is frozen while a dispute is open; delivery is blocked until it is resolved.`,
      { pactId: pact.pactId, lifecycle: pact.lifecycle },
    );
  }
  if (pact.lifecycle === 'closed') {
    fail('PACT_ALREADY_SETTLED', `Pact ${pact.pactId} is closed.`, {
      pactId: pact.pactId,
      lifecycle: pact.lifecycle,
    });
  }
}

/** Requires the pact's network to be one the accepted policy supports. */
export function assertSupportedNetwork(pact: PactSnapshot, policy: SettlementPolicy): void {
  if (!policy.supportedNetworks.includes(pact.network)) {
    fail(
      'UNSUPPORTED_NETWORK',
      `Pact ${pact.pactId} is on network ${pact.network}, which policy ${policy.policyId}@${policy.version} does not support.`,
      { pactId: pact.pactId, network: pact.network, policyId: policy.policyId },
    );
  }
}

/** Requires the pact's asset to be allow-listed by the accepted policy. */
export function assertSupportedAsset(pact: PactSnapshot, policy: SettlementPolicy): void {
  let key: string;
  try {
    key = assetKey(pact.asset);
  } catch {
    fail('UNSUPPORTED_ASSET', `Pact ${pact.pactId} has an invalid asset reference.`, {
      pactId: pact.pactId,
    });
  }
  if (!policy.supportedAssets.includes(key)) {
    fail(
      'UNSUPPORTED_ASSET',
      `Asset ${key} on pact ${pact.pactId} is not supported by policy ${policy.policyId}@${policy.version}.`,
      { pactId: pact.pactId, asset: key, policyId: policy.policyId },
    );
  }
}

/**
 * Requires the pact to carry a usable review-expiry configuration.
 *
 * Buyer-silence escalation (#411) is only safe when the review window is a
 * positive, whole number of seconds. A missing, zero, negative, fractional or
 * non-finite window would either escalate immediately or never, so it is
 * rejected instead of being defaulted.
 */
export function assertReviewExpiryValid(pact: PactSnapshot, policy: SettlementPolicy): void {
  const window = pact.reviewWindowSeconds;
  if (typeof window !== 'number' || !Number.isInteger(window) || window <= 0) {
    fail(
      'REVIEW_EXPIRY_INVALID',
      `Pact ${pact.pactId} has an invalid review window (${String(window)}); escalation requires a positive integer number of seconds.`,
      { pactId: pact.pactId, reviewWindowSeconds: window ?? null },
    );
  }
  const deadline = pact.reviewExpiresAt;
  if (typeof deadline !== 'number' || !Number.isFinite(deadline) || deadline <= 0) {
    fail(
      'REVIEW_EXPIRY_INVALID',
      `Pact ${pact.pactId} has an invalid review expiry (${String(deadline)}); escalation requires a concrete expiry timestamp.`,
      { pactId: pact.pactId, reviewExpiresAt: deadline ?? null },
    );
  }
  if (typeof pact.reviewStartedAt === 'number' && Number.isFinite(pact.reviewStartedAt)) {
    if (deadline <= pact.reviewStartedAt) {
      fail(
        'REVIEW_EXPIRY_INVALID',
        `Pact ${pact.pactId} review expiry ${deadline} is not after review start ${pact.reviewStartedAt}.`,
        { pactId: pact.pactId, reviewStartedAt: pact.reviewStartedAt, reviewExpiresAt: deadline },
      );
    }
  }
  if (typeof policy.reviewWindowSeconds === 'number' && Number.isFinite(policy.reviewWindowSeconds)) {
    if (window > policy.reviewWindowSeconds) {
      fail(
        'REVIEW_EXPIRY_INVALID',
        `Pact ${pact.pactId} review window ${window}s exceeds policy ${policy.policyId}@${policy.version} maximum of ${policy.reviewWindowSeconds}s.`,
        {
          pactId: pact.pactId,
          reviewWindowSeconds: window,
          policyMaxReviewWindowSeconds: policy.reviewWindowSeconds,
        },
      );
    }
  }
}

/**
 * Requires an escalation assessment to be past the review expiry.
 *
 * Silence is never treated as proof of delivery: this guard only confirms the
 * clock has passed the agreed expiry, and the caller must still apply the
 * policy's agreed resolution action.
 */
export function assertReviewExpired(assessment: {
  pactId: string;
  reviewExpiresAt: number;
  assessedAt: number;
  expired: boolean;
}): void {
  if (
    typeof assessment.reviewExpiresAt !== 'number' ||
    !Number.isFinite(assessment.reviewExpiresAt) ||
    typeof assessment.assessedAt !== 'number' ||
    !Number.isFinite(assessment.assessedAt)
  ) {
    fail(
      'REVIEW_EXPIRY_INVALID',
      `Escalation assessment for pact ${assessment.pactId} is missing review-expiry arithmetic.`,
      { pactId: assessment.pactId },
    );
  }
  if (assessment.expired !== true || assessment.assessedAt < assessment.reviewExpiresAt) {
    fail(
      'REVIEW_NOT_EXPIRED',
      `Pact ${assessment.pactId} review window has not expired yet (expires at ${assessment.reviewExpiresAt}, assessed at ${assessment.assessedAt}).`,
      {
        pactId: assessment.pactId,
        reviewExpiresAt: assessment.reviewExpiresAt,
        assessedAt: assessment.assessedAt,
      },
    );
  }
}

/**
 * Requires an explicit, fresh revalidation before any submission or retry.
 *
 * Token restrictions and failed recipients (#412) must be re-checked against
 * current chain state; a missing, failed or stale revalidation blocks the
 * operation instead of being assumed to have passed.
 */
export function assertRevalidated(
  report: {
    pactId: string;
    failureKind: string;
    observedAt: number;
    network?: string;
    asset?: string;
  },
  revalidation:
    | {
        confirmed: boolean;
        checkedAt: number;
        failureKind?: string;
        network?: string;
        asset?: string;
      }
    | null
    | undefined,
): void {
  if (!revalidation) {
    fail(
      'REVALIDATION_REQUIRED',
      `Pact ${report.pactId} requires an explicit revalidation before retrying after ${report.failureKind}.`,
      { pactId: report.pactId, failureKind: report.failureKind },
    );
  }
  if (revalidation.confirmed !== true) {
    fail(
      'REVALIDATION_REQUIRED',
      `Revalidation for pact ${report.pactId} did not confirm the precondition after ${report.failureKind}.`,
      { pactId: report.pactId, failureKind: report.failureKind },
    );
  }
  if (
    typeof revalidation.checkedAt !== 'number' ||
    !Number.isFinite(revalidation.checkedAt) ||
    revalidation.checkedAt < report.observedAt
  ) {
    fail(
      'REVALIDATION_REQUIRED',
      `Revalidation for pact ${report.pactId} is stale (checked at ${String(revalidation.checkedAt)}, failure observed at ${report.observedAt}).`,
      {
        pactId: report.pactId,
        checkedAt: revalidation.checkedAt,
        observedAt: report.observedAt,
      },
    );
  }
  if (revalidation.failureKind !== undefined && revalidation.failureKind !== report.failureKind) {
    fail(
      'REVALIDATION_REQUIRED',
      `Revalidation for pact ${report.pactId} covers ${revalidation.failureKind}, not ${report.failureKind}.`,
      {
        pactId: report.pactId,
        expectedFailureKind: report.failureKind,
        revalidatedFailureKind: revalidation.failureKind,
      },
    );
  }
  if (
    report.network !== undefined &&
    revalidation.network !== undefined &&
    revalidation.network !== report.network
  ) {
    fail(
      'REVALIDATION_REQUIRED',
      `Revalidation for pact ${report.pactId} was performed on network ${revalidation.network}, not ${report.network}.`,
      { pactId: report.pactId, network: report.network, revalidatedNetwork: revalidation.network },
    );
  }
  if (report.asset !== undefined && revalidation.asset !== undefined && revalidation.asset !== report.asset) {
    fail(
      'REVALIDATION_REQUIRED',
      `Revalidation for pact ${report.pactId} was performed for asset ${revalidation.asset}, not ${report.asset}.`,
      { pactId: report.pactId, asset: report.asset, revalidatedAsset: revalidation.asset },
    );
  }
}

/**
 * Requires a token-failure report to assert that funds were preserved.
 *
 * A failed trustline/authorization/transfer must never be reported as a
 * settlement; if the report cannot prove funds stayed put, the operation fails
 * closed.
 */
export function assertFundsPreserved(report: {
  pactId: string;
  failureKind: string;
  fundsPreserved: boolean;
}): void {
  if (report.fundsPreserved !== true) {
    fail(
      'FUNDS_NOT_PRESERVED',
      `Token failure report for pact ${report.pactId} (${report.failureKind}) does not assert that funds were preserved.`,
      { pactId: report.pactId, failureKind: report.failureKind },
    );
  }
}

export interface PactFundsLedgerState {
  readonly pactId: string;
  readonly credited: bigint;
  readonly released: bigint;
  readonly refunded: bigint;
  readonly agreedFees: bigint;
  readonly remainingBalance: bigint;
}

/**
 * Enforces the per-pact funds conservation invariant (#488):
 *   credited === released + refunded + agreedFees + remainingBalance
 * with all components non-negative and bounded by `credited`.
 */
export function assertPerPactFundsConservation(ledger: PactFundsLedgerState): void {
  const { pactId, credited, released, refunded, agreedFees, remainingBalance } = ledger;
  if (
    credited < 0n ||
    released < 0n ||
    refunded < 0n ||
    agreedFees < 0n ||
    remainingBalance < 0n
  ) {
    fail(
      'FUND_CONSERVATION_VIOLATION',
      `Negative balance component detected for pact ${pactId}.`,
      {
        pactId,
        credited: credited.toString(10),
        released: released.toString(10),
        refunded: refunded.toString(10),
        agreedFees: agreedFees.toString(10),
        remainingBalance: remainingBalance.toString(10),
      },
    );
  }

  const accounted = released + refunded + agreedFees + remainingBalance;
  if (accounted !== credited) {
    fail(
      'FUND_CONSERVATION_VIOLATION',
      `Funds conservation violated for pact ${pactId}: credited (${credited}) !== accounted (${accounted}).`,
      {
        pactId,
        credited: credited.toString(10),
        released: released.toString(10),
        refunded: refunded.toString(10),
        agreedFees: agreedFees.toString(10),
        remainingBalance: remainingBalance.toString(10),
      },
    );
  }
}
