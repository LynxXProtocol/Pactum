/**
 * Synthetic collusion fixtures for the PACT-119 eligibility projection.
 *
 * Each fixture models a cheap-inflation strategy and pins the hard upper bound the
 * `pact-005.v1` policy imposes on it. They use synthetic, non-funded test strings only
 * — no keys, no real accounts, no private agreement data.
 *
 * The point these fixtures make is a limit, not a victory: the policy bounds how much
 * cheap history can be counted, but it does not prove that distinct counterparties are
 * independent entities. That residual uncertainty is surfaced by the projection rather
 * than hidden behind a single trust number.
 */

import { MAX_COUNTED_PACTS_PER_COUNTERPARTY, type PaidPactRecord } from './types';

export const COLLUSION_SUBJECT = `C${'S'.repeat(54)}`;

const DUE_AT = '2026-01-10T00:00:00.000Z';
const ON_TIME_AT = '2026-01-09T00:00:00.000Z';

/** Deterministic, address-shaped synthetic string for ring member `index`. */
export function ringCounterparty(index: number): string {
  return `G${'Z'.repeat(50)}${String(index).padStart(4, '0')}`;
}

function paidRecord(
  pactId: string,
  counterparty: string,
  reference: string,
): PaidPactRecord {
  return {
    pactId,
    subject: COLLUSION_SUBJECT,
    counterparty,
    category: 'paid',
    dueAt: DUE_AT,
    finalizedAt: ON_TIME_AT,
    paidAmountMinor: 1_000,
    refundAmountMinor: 0,
    evidence: { kind: 'settlement_receipt', verified: true, reference },
  };
}

export interface CollusionFixture {
  name: string;
  description: string;
  subject: string;
  records: PaidPactRecord[];
  /** Hard upper bound on `qualifying.total`, independent of the record count. */
  maxCountedQualifying: number;
  expectedDistinctCounterparties: number;
  expectedEligible: boolean;
}

const CONTROLLED_COUNTERPARTY = ringCounterparty(0);

const singleCounterpartyFlood: PaidPactRecord[] = Array.from({ length: 200 }, (_, i) =>
  paidRecord(`flood-${i}`, CONTROLLED_COUNTERPARTY, `tx-flood-${i}`),
);

const closedRingTwoCounterparties: PaidPactRecord[] = [0, 1].flatMap((member) =>
  Array.from({ length: 100 }, (_, i) =>
    paidRecord(`ring-${member}-${i}`, ringCounterparty(member), `tx-ring-${member}-${i}`),
  ),
);

const duplicateReplayFlood: PaidPactRecord[] = Array.from({ length: 500 }, () =>
  paidRecord('replay-same', ringCounterparty(0), 'tx-replay-same'),
);

const conflictingReplayFlood: PaidPactRecord[] = Array.from({ length: 500 }, (_, i) =>
  paidRecord('replay-conflict', ringCounterparty(0), `tx-conflict-${i}`),
);

const selfDealingRing: PaidPactRecord[] = [
  ...Array.from({ length: 100 }, (_, i) =>
    paidRecord(`self-${i}`, COLLUSION_SUBJECT, `tx-self-${i}`),
  ),
  paidRecord('arms-length-0', ringCounterparty(1), 'tx-arms-length-0'),
  paidRecord('arms-length-1', ringCounterparty(2), 'tx-arms-length-1'),
];

export const COLLUSION_FIXTURES: readonly CollusionFixture[] = [
  {
    name: 'single-counterparty-flood',
    description:
      '200 paid pacts with one counterparty count at most the per-counterparty cap, so the flood cannot reach eligibility.',
    subject: COLLUSION_SUBJECT,
    records: singleCounterpartyFlood,
    maxCountedQualifying: MAX_COUNTED_PACTS_PER_COUNTERPARTY,
    expectedDistinctCounterparties: 1,
    expectedEligible: false,
  },
  {
    name: 'closed-ring-two-counterparties',
    description:
      'A closed ring with two counterparties is bounded at the cap per counterparty. It can just reach the eligibility floor, which is exactly why the projection exposes the residual identity-diversity uncertainty.',
    subject: COLLUSION_SUBJECT,
    records: closedRingTwoCounterparties,
    maxCountedQualifying: MAX_COUNTED_PACTS_PER_COUNTERPARTY * 2,
    expectedDistinctCounterparties: 2,
    expectedEligible: true,
  },
  {
    name: 'duplicate-replay-flood',
    description:
      'One pact replayed 500 times is counted once; repeats are ignored, not accumulated.',
    subject: COLLUSION_SUBJECT,
    records: duplicateReplayFlood,
    maxCountedQualifying: 1,
    expectedDistinctCounterparties: 1,
    expectedEligible: false,
  },
  {
    name: 'conflicting-replay-flood',
    description:
      'One pact ID with 500 conflicting payloads is rejected in full, so it contributes nothing.',
    subject: COLLUSION_SUBJECT,
    records: conflictingReplayFlood,
    maxCountedQualifying: 0,
    expectedDistinctCounterparties: 0,
    expectedEligible: false,
  },
  {
    name: 'self-dealing-ring',
    description:
      '100 self-wallet pacts are rejected before counting; two arms-length pacts remain insufficient.',
    subject: COLLUSION_SUBJECT,
    records: selfDealingRing,
    maxCountedQualifying: 2,
    expectedDistinctCounterparties: 2,
    expectedEligible: false,
  },
];

/**
 * Builds a closed ring of `counterparties` members each with `pactsPerMember` paid
 * pacts, for growth-invariance checks. The counted total must never exceed
 * `counterparties * MAX_COUNTED_PACTS_PER_COUNTERPARTY`.
 */
export function buildClosedRing(
  counterparties: number,
  pactsPerMember: number,
): PaidPactRecord[] {
  return Array.from({ length: counterparties }).flatMap((_, member) =>
    Array.from({ length: pactsPerMember }, (__, i) =>
      paidRecord(`grow-${member}-${i}`, ringCounterparty(member), `tx-grow-${member}-${i}`),
    ),
  );
}
