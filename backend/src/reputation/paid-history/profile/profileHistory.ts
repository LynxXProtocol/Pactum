/**
 * Linked-Profile Paid-History Evaluator (Issue #509).
 *
 * Aggregates `PaidPactRecord[]` across all currently active wallets of a profile while:
 * 1. Excluding revoked or unlinked wallets immediately.
 * 2. Preventing history duplication across linked wallets (deduplicating by `pactId` in O(N)).
 * 3. Rejecting cross-wallet self-dealing (pacts where both `subject` and `counterparty`
 *    belong to the same profile's active wallet set).
 * 4. Delegating final eligibility computation to `evaluatePaidHistory` (`pact-005.v1`).
 */
import { evaluatePaidHistory } from '../policy.ts';
import type { PaidHistorySummary, PaidPactRecord } from '../types.ts';
import { normalizeWallet } from './profileStore.ts';
import { PROFILE_OWNERSHIP_POLICY_VERSION } from './types.ts';

export interface LinkedProfileHistoryResult {
  readonly profilePolicyVersion: typeof PROFILE_OWNERSHIP_POLICY_VERSION;
  readonly profileId: string;
  readonly activeWalletCount: number;
  readonly excludedRevokedOrUnlinkedRecords: number;
  readonly deduplicatedCrossWalletRecords: number;
  readonly crossWalletSelfDealingRejected: number;
  readonly summary: PaidHistorySummary;
}

/**
 * Evaluates paid-history reputation for a profile across its active linked wallets.
 *
 * Complexity:
 * - O(W) to build the active wallet Set (W = active wallets).
 * - O(N) to filter, deduplicate across linked wallets, and rewrite subject to `profileId`.
 * - O(N log N) total due to `evaluatePaidHistory`'s deterministic sort.
 */
export function evaluateLinkedProfileHistory(params: {
  readonly profileId: string;
  readonly activeWallets: readonly string[];
  readonly records: readonly PaidPactRecord[];
}): LinkedProfileHistoryResult {
  const activeSet = new Set<string>(params.activeWallets.map(normalizeWallet));
  const canonicalSubject = params.profileId.trim().toUpperCase();

  let excludedRevokedOrUnlinkedRecords = 0;
  let deduplicatedCrossWalletRecords = 0;
  let crossWalletSelfDealingRejected = 0;

  const seenPactFingerprints = new Map<string, string>();
  const normalizedRecords: PaidPactRecord[] = [];

  for (const record of params.records) {
    const subject = record.subject.trim().toUpperCase();
    const counterparty = record.counterparty.trim().toUpperCase();

    // 1. Exclude records from revoked or unlinked wallets
    if (!activeSet.has(subject)) {
      excludedRevokedOrUnlinkedRecords += 1;
      continue;
    }

    // 2. Cross-wallet self-dealing: both parties belong to this profile's active wallet set
    if (activeSet.has(counterparty)) {
      crossWalletSelfDealingRejected += 1;
      normalizedRecords.push({
        ...record,
        subject: canonicalSubject,
        counterparty: canonicalSubject, // triggers `self_dealing` in pact-005.v1
      });
      continue;
    }

    // 3. Deduplicate identical pactId across multiple linked wallets
    const fingerprint = `${record.category}|${counterparty}|${record.dueAt}|${record.finalizedAt}|${record.paidAmountMinor}|${record.refundAmountMinor}|${record.evidence.kind}|${record.evidence.verified}`;
    const prev = seenPactFingerprints.get(record.pactId);
    if (prev !== undefined && prev === fingerprint) {
      deduplicatedCrossWalletRecords += 1;
      continue;
    }
    seenPactFingerprints.set(record.pactId, fingerprint);

    normalizedRecords.push({
      ...record,
      subject: canonicalSubject,
      counterparty,
    });
  }

  const summary = evaluatePaidHistory(canonicalSubject, normalizedRecords);

  return {
    profilePolicyVersion: PROFILE_OWNERSHIP_POLICY_VERSION,
    profileId: params.profileId,
    activeWalletCount: activeSet.size,
    excludedRevokedOrUnlinkedRecords,
    deduplicatedCrossWalletRecords,
    crossWalletSelfDealingRejected,
    summary,
  };
}
