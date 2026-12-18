/**
 * PACT-040 / issue #410 — "Escalate a missed delivery deadline".
 *
 * Covers eligibility derived from the canonical due time plus the accepted
 * policy grace window, the refund/dispute escalation record, buyer-only
 * authorization, duplicate/retry/reopen behaviour, and the absence of any
 * automatic reputation or fund movement.
 */
import { describe, expect, it } from 'vitest';

import { DeliveryLedger } from '../src/delivery.js';
import { DeadlineEscalation, type EscalationEvent } from '../src/escalation.js';
import { SettlementError, isSettlementError } from '../src/errors.js';
import { FixedClock } from '../src/types.js';
import type {
  Remedy,
  SettlementApprovalState,
  SettlementPolicy,
  TokenFailureClass,
} from '../src/types.js';
import { TokenRestrictionGuard } from '../src/tokenRestrictions.js';
import {
  DEFAULT_POLICY,
  DELIVERY_V1,
  DELIVERY_V2,
  EVIDENCE_V1,
  FIXTURE_BUYER,
  FIXTURE_DUE_AT,
  FIXTURE_NOW,
  FIXTURE_OUTSIDER,
  FIXTURE_SELLER,
  FixturePactReader,
  FixturePolicyReader,
  makePact,
  makePolicy,
} from './fixtures.js';

const GRACE = DEFAULT_POLICY.deadlineGraceSeconds;
const DEADLINE = FIXTURE_DUE_AT + GRACE;

function expectCode(fn: () => unknown, code: SettlementError['code']): SettlementError {
  try {
    fn();
  } catch (error) {
    if (!isSettlementError(error)) {
      throw error;
    }
    expect(error.code).toBe(code);
    return error;
  }
  throw new Error(`Expected a SettlementError with code ${code}, but the call succeeded.`);
}

/** Delivery stub for states the ledger cannot reach without a real delivery. */
class StubDelivery {
  constructor(private state: SettlementApprovalState = { status: 'no_delivery' }) {}
  getSettlementApprovalState(): SettlementApprovalState {
    return this.state;
  }
}

function makeHarness(
  options: {
    now?: number;
    pact?: ReturnType<typeof makePact>;
    policies?: readonly SettlementPolicy[];
    delivery?: StubDelivery | DeliveryLedger;
  } = {},
) {
  const clock = new FixedClock(options.now ?? DEADLINE + 1);
  const pacts = new FixturePactReader([options.pact ?? makePact()]);
  const policies = new FixturePolicyReader(options.policies ?? [makePolicy()]);
  const events: EscalationEvent[] = [];
  const delivery =
    options.delivery ?? new DeliveryLedger({ pacts, policies, clock, onEvent: () => undefined });
  const escalation = new DeadlineEscalation({
    pacts,
    policies,
    delivery,
    clock,
    onEvent: (event) => events.push(event),
  });
  return { clock, pacts, policies, delivery, escalation, events };
}

describe('DeadlineEscalation.assess', () => {
  it('reports not_due before the grace window closes and names the next evaluation instant', () => {
    const { escalation } = makeHarness({ now: DEADLINE - 1 });
    const assessment = escalation.assess('pact-fixture-0001');

    expect(assessment.eligibility).toBe('not_due');
    expect(assessment.dueAt).toBe(FIXTURE_DUE_AT);
    expect(assessment.graceSeconds).toBe(GRACE);
    expect(assessment.escalationDeadlineAt).toBe(DEADLINE);
    expect(assessment.overdueSeconds).toBe(0);
    expect(assessment.nextEvaluationAt).toBe(DEADLINE);
    expect(assessment.deliveryState).toBe('no_delivery');
    expect(assessment.remedies).toEqual(['refund', 'dispute']);
    expect(assessment.policyVersion).toBe(DEFAULT_POLICY.version);
  });

  it('flips to eligible exactly at the deadline boundary', () => {
    const { escalation } = makeHarness({ now: DEADLINE });
    const assessment = escalation.assess('pact-fixture-0001');

    expect(assessment.eligibility).toBe('eligible');
    expect(assessment.overdueSeconds).toBe(0);
    expect(assessment.nextEvaluationAt).toBeNull();
  });

  it('counts overdue seconds once past the deadline', () => {
    const { escalation } = makeHarness({ now: DEADLINE + 3_600 });
    expect(escalation.assess('pact-fixture-0001').overdueSeconds).toBe(3_600);
  });

  it('stays eligible when the seller delivered but the buyer never approved', () => {
    const { escalation, delivery } = makeHarness();
    (delivery as DeliveryLedger).submitDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'late-delivery',
    });

    const assessment = escalation.assess('pact-fixture-0001');
    expect(assessment.eligibility).toBe('eligible');
    expect(assessment.deliveryState).toBe('awaiting_approval');
  });

  it('stays eligible when a stale approval covers a superseded revision', () => {
    const { escalation, delivery, clock } = makeHarness({ now: FIXTURE_NOW });
    const ledger = delivery as DeliveryLedger;
    ledger.submitDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'v1',
    });
    ledger.approveDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      revision: 1,
      contentDigest: ledger.getRevisions('pact-fixture-0001')[0]!.contentDigest,
    });
    ledger.submitDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_SELLER,
      expectedRevision: 2,
      content: DELIVERY_V2,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'v2',
    });

    clock.set(DEADLINE + 60);
    const assessment = escalation.assess('pact-fixture-0001');
    expect(assessment.eligibility).toBe('eligible');
    expect(assessment.deliveryState).toBe('approval_stale');
  });

  it('is not escalatable once the buyer approved the latest revision, even late', () => {
    const { escalation, delivery, clock } = makeHarness({ now: FIXTURE_NOW });
    const ledger = delivery as DeliveryLedger;
    ledger.submitDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'done',
    });
    ledger.approveDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      revision: 1,
      contentDigest: ledger.getRevisions('pact-fixture-0001')[0]!.contentDigest,
    });

    clock.set(DEADLINE + 86_400);
    const assessment = escalation.assess('pact-fixture-0001');
    expect(assessment.eligibility).toBe('delivered');
    expect(assessment.deliveryState).toBe('approved');
  });

  it('reports not_funded when the escrow was never funded', () => {
    const pact = makePact({ fundingState: 'awaiting_funding' });
    const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
    expect(escalation.assess(pact.pactId).eligibility).toBe('not_funded');
  });

  it('reports settled once funds left the escrow', () => {
    for (const fundingState of ['released', 'refunded', 'cancelled'] as const) {
      const pact = makePact({ fundingState });
      const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
      expect(escalation.assess(pact.pactId).eligibility).toBe('settled');
    }
  });

  it('reports frozen while an existing dispute freeze is in effect', () => {
    const pact = makePact({ lifecycle: 'frozen' });
    const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
    expect(escalation.assess(pact.pactId).eligibility).toBe('frozen');
  });

  it('reports settled for a closed lifecycle', () => {
    const pact = makePact({ lifecycle: 'closed' });
    const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
    expect(escalation.assess(pact.pactId).eligibility).toBe('settled');
  });

  it('refuses to guess a deadline when the canonical due time is invalid', () => {
    const pact = makePact({ dueAt: 0 });
    const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
    const assessment = escalation.assess(pact.pactId);

    expect(assessment.eligibility).toBe('invalid_due_time');
    expect(assessment.nextEvaluationAt).toBeNull();
  });

  it('derives the window from the accepted policy version, not the latest one', () => {
    const pact = makePact({ acceptedPolicyVersion: 2 });
    const shortGrace = makePolicy({ version: 2, deadlineGraceSeconds: 86_400 });
    const { escalation } = makeHarness({
      pact,
      policies: [shortGrace, makePolicy()],
      delivery: new StubDelivery(),
      now: FIXTURE_DUE_AT + 86_400 + 1,
    });

    const assessment = escalation.assess(pact.pactId);
    expect(assessment.policyVersion).toBe(2);
    expect(assessment.graceSeconds).toBe(86_400);
    expect(assessment.escalationDeadlineAt).toBe(FIXTURE_DUE_AT + 86_400);
    expect(assessment.eligibility).toBe('eligible');
  });

  it('fails closed when the accepted policy version is missing', () => {
    const pact = makePact({ acceptedPolicyVersion: 9 });
    const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
    expect(expectCode(() => escalation.assess(pact.pactId), 'POLICY_NOT_FOUND').status).toBe(409);
  });

  it('rejects an unsupported network', () => {
    const pact = makePact({ network: 'mainnet' });
    const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
    expect(expectCode(() => escalation.assess(pact.pactId), 'UNSUPPORTED_NETWORK').status).toBe(
      422,
    );
  });

  it('rejects an asset the accepted policy does not allow', () => {
    const pact = makePact({
      asset: { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' },
    });
    const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
    expect(expectCode(() => escalation.assess(pact.pactId), 'UNSUPPORTED_ASSET').status).toBe(422);
  });

  it('fails closed when the accepted policy offers no remedy at all', () => {
    const { escalation } = makeHarness({
      policies: [makePolicy({ remedies: Object.freeze([] as Remedy[]) })],
      delivery: new StubDelivery(),
    });
    expect(
      expectCode(() => escalation.assess('pact-fixture-0001'), 'NO_SUPPORTED_REMEDY').status,
    ).toBe(409);
  });

  it('is deterministic and side-effect free across repeated calls', () => {
    const { escalation, events } = makeHarness();
    const first = escalation.assess('pact-fixture-0001');
    const second = escalation.assess('pact-fixture-0001');

    expect(second).toEqual(first);
    expect(events).toHaveLength(0);
    expect(escalation.getEscalations('pact-fixture-0001')).toHaveLength(0);
  });

  it('fails closed for an unknown pact', () => {
    const { escalation } = makeHarness();
    expect(expectCode(() => escalation.assess('nope'), 'PACT_NOT_FOUND').status).toBe(404);
  });
});

describe('DeadlineEscalation.open', () => {
  it('opens a refund escalation with the derived window and no fund movement', () => {
    const { escalation, events, clock } = makeHarness({ now: DEADLINE + 120 });
    const result = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'refund',
    });

    expect(result.duplicate).toBe(false);
    expect(result.escalation).toMatchObject({
      pactId: 'pact-fixture-0001',
      attempt: 1,
      buyer: FIXTURE_BUYER,
      remedy: 'refund',
      dueAt: FIXTURE_DUE_AT,
      deadlineAt: DEADLINE,
      escalatedAt: DEADLINE + 120,
      policyId: DEFAULT_POLICY.policyId,
      policyVersion: DEFAULT_POLICY.version,
      latestRevision: null,
      latestContentDigest: null,
      reputationEffect: 'none',
      status: 'open',
      withdrawnAt: null,
    });
    expect(Object.isFrozen(result.escalation)).toBe(true);

    // The record is an authorisation, not a settlement: no execution fields.
    expect(Object.keys(result.escalation)).not.toContain('refundedAt');
    expect(Object.keys(result.escalation)).not.toContain('releasedAt');
    expect(Object.keys(result.escalation)).not.toContain('txHash');

    expect(events).toEqual([
      {
        type: 'escalation.opened',
        pactId: 'pact-fixture-0001',
        attempt: 1,
        remedy: 'refund',
        dueAt: FIXTURE_DUE_AT,
        deadlineAt: DEADLINE,
        observedAt: DEADLINE + 120,
      },
    ]);

    clock.advance(10);
    expect(escalation.getOpenEscalation('pact-fixture-0001')?.attempt).toBe(1);
  });

  it('records the latest delivered digest so the dispute path can point at the artifact', () => {
    const { escalation, delivery } = makeHarness();
    const ledger = delivery as DeliveryLedger;
    const submitted = ledger.submitDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'late',
    });

    const { escalation: record } = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'dispute',
    });

    expect(record.remedy).toBe('dispute');
    expect(record.latestRevision).toBe(1);
    expect(record.latestContentDigest).toBe(submitted.revision.contentDigest);
  });

  it('rejects a non-buyer caller', () => {
    const { escalation } = makeHarness();
    for (const actor of [FIXTURE_SELLER, FIXTURE_OUTSIDER]) {
      const error = expectCode(
        () => escalation.open({ pactId: 'pact-fixture-0001', actor, remedy: 'refund' }),
        'BUYER_ROLE_REQUIRED',
      );
      expect(error.status).toBe(403);
    }
    expect(escalation.getEscalations('pact-fixture-0001')).toHaveLength(0);
  });

  it('rejects an escalation before the deadline elapses', () => {
    const { escalation } = makeHarness({ now: DEADLINE - 60 });
    const error = expectCode(
      () =>
        escalation.open({
          pactId: 'pact-fixture-0001',
          actor: FIXTURE_BUYER,
          remedy: 'refund',
        }),
      'DEADLINE_NOT_ELAPSED',
    );

    expect(error.status).toBe(409);
    expect(error.details).toMatchObject({
      dueAt: FIXTURE_DUE_AT,
      graceSeconds: GRACE,
      escalationDeadlineAt: DEADLINE,
    });
    expect(escalation.getEscalations('pact-fixture-0001')).toHaveLength(0);
  });

  it('rejects a remedy the accepted policy does not offer', () => {
    const { escalation } = makeHarness({
      policies: [makePolicy({ remedies: Object.freeze(['refund'] as Remedy[]) })],
      delivery: new StubDelivery(),
    });
    const error = expectCode(
      () =>
        escalation.open({
          pactId: 'pact-fixture-0001',
          actor: FIXTURE_BUYER,
          remedy: 'dispute',
        }),
      'NO_SUPPORTED_REMEDY',
    );
    expect(error.details.supportedRemedies).toBe('refund');
  });

  it('rejects an escalation on a delivered pact', () => {
    const { escalation, delivery, clock } = makeHarness({ now: FIXTURE_NOW });
    const ledger = delivery as DeliveryLedger;
    ledger.submitDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'ok',
    });
    ledger.approveDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      revision: 1,
      contentDigest: ledger.getRevisions('pact-fixture-0001')[0]!.contentDigest,
    });
    clock.set(DEADLINE + 100);

    const error = expectCode(
      () =>
        escalation.open({
          pactId: 'pact-fixture-0001',
          actor: FIXTURE_BUYER,
          remedy: 'refund',
        }),
      'ESCALATION_NOT_AVAILABLE',
    );
    expect(error.details.eligibility).toBe('delivered');
  });

  it('rejects an escalation on an unfunded or already-settled pact', () => {
    for (const [fundingState, eligibility] of [
      ['awaiting_funding', 'not_funded'],
      ['released', 'settled'],
    ] as const) {
      const pact = makePact({ fundingState });
      const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
      const error = expectCode(
        () => escalation.open({ pactId: pact.pactId, actor: FIXTURE_BUYER, remedy: 'refund' }),
        'ESCALATION_NOT_AVAILABLE',
      );
      expect(error.details.eligibility).toBe(eligibility);
    }
  });

  it('replays an identical request instead of stacking a second escalation', () => {
    const { escalation, events } = makeHarness();
    const first = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'refund',
    });
    const replay = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'refund',
    });

    expect(first.duplicate).toBe(false);
    expect(replay.duplicate).toBe(true);
    expect(replay.escalation.attempt).toBe(1);
    expect(escalation.getEscalations('pact-fixture-0001')).toHaveLength(1);
    expect(events.map((event) => event.type)).toEqual([
      'escalation.opened',
      'escalation.duplicate',
    ]);
  });

  it('refuses to silently switch remedy while an escalation is open', () => {
    const { escalation } = makeHarness();
    escalation.open({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, remedy: 'refund' });
    const error = expectCode(
      () =>
        escalation.open({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, remedy: 'dispute' }),
      'ESCALATION_NOT_AVAILABLE',
    );
    expect(error.details).toMatchObject({ reason: 'already_open', openRemedy: 'refund' });
  });

  it('resumes after a rejected attempt once the deadline passes', () => {
    const { escalation, clock } = makeHarness({ now: DEADLINE - 1 });
    expectCode(
      () =>
        escalation.open({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, remedy: 'refund' }),
      'DEADLINE_NOT_ELAPSED',
    );

    clock.set(DEADLINE);
    const result = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'refund',
    });
    expect(result.duplicate).toBe(false);
    expect(result.escalation.attempt).toBe(1);
  });

  it('never writes reputation or a fund movement into the record', () => {
    const { escalation } = makeHarness();
    const { escalation: record } = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'refund',
    });

    expect(record.reputationEffect).toBe('none');
    expect(JSON.stringify(record)).not.toMatch(/reputation(Penalty|Award|Delta)/);
    // The escalation is not a settlement decision: funding state is untouched.
    expect(JSON.stringify(record)).not.toMatch(/"fundingState"/);
  });
});

describe('DeadlineEscalation.withdraw', () => {
  it('withdraws the open escalation and keeps it in history', () => {
    const { escalation, clock, events } = makeHarness();
    escalation.open({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, remedy: 'refund' });

    clock.advance(30);
    const withdrawn = escalation.withdraw({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
    });

    expect(withdrawn.status).toBe('withdrawn');
    expect(withdrawn.withdrawnAt).toBe(DEADLINE + 31);
    expect(escalation.getOpenEscalation('pact-fixture-0001')).toBeNull();
    expect(escalation.getEscalations('pact-fixture-0001')).toHaveLength(1);
    expect(escalation.getEscalations('pact-fixture-0001')[0]!.status).toBe('withdrawn');
    expect(events.at(-1)).toMatchObject({ type: 'escalation.withdrawn', attempt: 1 });
  });

  it('reopening after a withdrawal appends attempt 2', () => {
    const { escalation, clock } = makeHarness();
    escalation.open({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, remedy: 'refund' });
    clock.advance(5);
    escalation.withdraw({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER });

    const reopened = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'dispute',
    });

    expect(reopened.duplicate).toBe(false);
    expect(reopened.escalation.attempt).toBe(2);
    expect(reopened.escalation.remedy).toBe('dispute');
    expect(escalation.getEscalations('pact-fixture-0001')).toHaveLength(2);
    expect(escalation.getOpenEscalation('pact-fixture-0001')?.attempt).toBe(2);
  });

  it('rejects a non-buyer withdrawal', () => {
    const { escalation } = makeHarness();
    escalation.open({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, remedy: 'refund' });
    expect(
      expectCode(
        () => escalation.withdraw({ pactId: 'pact-fixture-0001', actor: FIXTURE_SELLER }),
        'BUYER_ROLE_REQUIRED',
      ).status,
    ).toBe(403);
    expect(escalation.getOpenEscalation('pact-fixture-0001')).not.toBeNull();
  });

  it('rejects a withdrawal when nothing is open', () => {
    const { escalation } = makeHarness();
    const error = expectCode(
      () => escalation.withdraw({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER }),
      'ESCALATION_NOT_AVAILABLE',
    );
    expect(error.details.reason).toBe('no_open_escalation');
  });

  it('fails closed for an unknown pact', () => {
    const { escalation } = makeHarness();
    expectCode(
      () => escalation.open({ pactId: 'missing', actor: FIXTURE_BUYER, remedy: 'refund' }),
      'PACT_NOT_FOUND',
    );
  });
});

describe('escalation and delivery interoperability', () => {
  it('cannot escalate a pact whose delivery was approved, and cannot settle a pact flagged overdue', () => {
    const { escalation, delivery, clock } = makeHarness({ now: FIXTURE_NOW });
    const ledger = delivery as DeliveryLedger;

    const submitted = ledger.submitDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'interop',
    });

    // Overdue with a pending revision: the buyer may escalate, and settlement is
    // still blocked because nothing is approved.
    clock.set(DEADLINE + 1);
    expect(escalation.assess('pact-fixture-0001').eligibility).toBe('eligible');
    expectCode(() => ledger.assertSettlementApproved('pact-fixture-0001'), 'APPROVAL_REQUIRED');

    escalation.open({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, remedy: 'dispute' });

    // Approving the pending revision is still the buyer's call: the escalation
    // does not block a late-but-accepted delivery.
    ledger.approveDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      revision: 1,
      contentDigest: submitted.revision.contentDigest,
    });
    expect(ledger.assertSettlementApproved('pact-fixture-0001').revision).toBe(1);
    expect(escalation.getOpenEscalation('pact-fixture-0001')).not.toBeNull();
  });
});

/**
 * PACT-041 / issue #411 — "Implement buyer-silence escalation".
 *
 * Buyer silence past the review expiry must trigger the agreed resolution
 * action (refund/dispute) without ever being converted into proof of
 * successful delivery or a paid settlement.
 */
describe('buyer-silence escalation (#411)', () => {
  it('rejects escalation before the review expiry elapses', () => {
    const { escalation } = makeHarness({ now: DEADLINE - 1 });
    const error = expectCode(
      () =>
        escalation.open({
          pactId: 'pact-fixture-0001',
          actor: FIXTURE_BUYER,
          remedy: 'refund',
        }),
      'DEADLINE_NOT_ELAPSED',
    );
    expect(error.status).toBe(409);
    expect(escalation.getEscalations('pact-fixture-0001')).toHaveLength(0);
  });

  it('triggers the agreed resolution action once review expiry is reached', () => {
    const { escalation } = makeHarness({ now: DEADLINE });
    const assessment = escalation.assess('pact-fixture-0001');
    expect(assessment.eligibility).toBe('eligible');
    expect(assessment.remedies).toEqual(['refund', 'dispute']);

    const { escalation: record } = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'refund',
    });
    expect(record.remedy).toBe('refund');
    expect(record.status).toBe('open');
    expect(record.escalatedAt).toBe(DEADLINE);
  });

  it('never treats buyer silence as proof of delivery or settlement', () => {
    const { escalation, delivery, clock } = makeHarness({ now: FIXTURE_NOW });
    const ledger = delivery as DeliveryLedger;
    ledger.submitDelivery({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'silence',
    });

    clock.set(DEADLINE + 60);
    const { escalation: record } = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'refund',
    });

    // Silence is not approval: the ledger still refuses settlement.
    expect(record.reputationEffect).toBe('none');
    expectCode(() => ledger.assertSettlementApproved('pact-fixture-0001'), 'APPROVAL_REQUIRED');
    expect(escalation.assess('pact-fixture-0001').deliveryState).toBe('awaiting_approval');
  });

  it('is idempotent for duplicate escalation submissions', () => {
    const { escalation, events } = makeHarness();
    const first = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'dispute',
    });
    const second = escalation.open({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      remedy: 'dispute',
    });

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.escalation.attempt).toBe(first.escalation.attempt);
    expect(escalation.getEscalations('pact-fixture-0001')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'escalation.opened')).toHaveLength(1);
  });

  it('rejects a stale escalation after it was withdrawn', () => {
    const { escalation, clock } = makeHarness();
    escalation.open({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, remedy: 'refund' });
    clock.advance(10);
    escalation.withdraw({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER });

    expect(escalation.getOpenEscalation('pact-fixture-0001')).toBeNull();
    const error = expectCode(
      () => escalation.withdraw({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER }),
      'ESCALATION_NOT_AVAILABLE',
    );
    expect(error.details.reason).toBe('no_open_escalation');
  });

  it('fails closed on invalid expiry data', () => {
    const pact = makePact({ dueAt: Number.NaN });
    const { escalation } = makeHarness({ pact, delivery: new StubDelivery() });
    const assessment = escalation.assess(pact.pactId);
    expect(assessment.eligibility).toBe('invalid_due_time');
    expect(assessment.nextEvaluationAt).toBeNull();
    expectCode(
      () => escalation.open({ pactId: pact.pactId, actor: FIXTURE_BUYER, remedy: 'refund' }),
      'ESCALATION_NOT_AVAILABLE',
    );
  });
});

/**
 * PACT-042 / issue #412 — "Handle token restrictions and failed recipients".
 *
 * Trustline/authorization/transfer failures surfaced from simulation and
 * settlement must keep funds in escrow and require a fresh revalidation
 * before any retry is allowed.
 */
describe('token restrictions and failed recipients (#412)', () => {
  const FAILURE_CLASSES: readonly TokenFailureClass[] = [
    'trustline_missing',
    'not_authorized',
    'transfer_failed',
  ];

  function makeGuard(now = DEADLINE + 1) {
    const clock = new FixedClock(now);
    const pacts = new FixturePactReader([makePact()]);
    const policies = new FixturePolicyReader([makePolicy()]);
    const guard = new TokenRestrictionGuard({ pacts, policies, clock });
    return { clock, guard };
  }

  it('recognizes each token failure class from simulation', () => {
    for (const failureClass of FAILURE_CLASSES) {
      const { guard } = makeGuard();
      const record = guard.recordFailure({
        pactId: 'pact-fixture-0001',
        source: 'simulation',
        failureClass,
        actor: FIXTURE_BUYER,
      });
      expect(record.failureClass).toBe(failureClass);
      expect(record.source).toBe('simulation');
      expect(record.fundsPreserved).toBe(true);
      expect(record.status).toBe('blocked');
    }
  });

  it('recognizes each token failure class from settlement', () => {
    for (const failureClass of FAILURE_CLASSES) {
      const { guard } = makeGuard();
      const record = guard.recordFailure({
        pactId: 'pact-fixture-0001',
        source: 'settlement',
        failureClass,
        actor: FIXTURE_BUYER,
      });
      expect(record.failureClass).toBe(failureClass);
      expect(record.source).toBe('settlement');
      expect(record.fundsPreserved).toBe(true);
    }
  });

  it('preserves funds on failure and blocks retry until revalidation', () => {
    const { guard } = makeGuard();
    guard.recordFailure({
      pactId: 'pact-fixture-0001',
      source: 'settlement',
      failureClass: 'trustline_missing',
      actor: FIXTURE_BUYER,
    });

    const error = expectCode(
      () => guard.assertRetryAllowed('pact-fixture-0001'),
      'REVALIDATION_REQUIRED',
    );
    expect(error.status).toBe(409);
    expect(guard.getState('pact-fixture-0001').fundsPreserved).toBe(true);
  });

  it('allows retry after a fresh revalidation succeeds', () => {
    const { guard, clock } = makeGuard();
    guard.recordFailure({
      pactId: 'pact-fixture-0001',
      source: 'simulation',
      failureClass: 'not_authorized',
      actor: FIXTURE_BUYER,
    });

    clock.advance(5);
    const revalidation = guard.revalidate({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      outcome: 'ok',
    });
    expect(revalidation.status).toBe('revalidated');
    expect(() => guard.assertRetryAllowed('pact-fixture-0001')).not.toThrow();
  });

  it('keeps retry blocked when revalidation still reports a failure', () => {
    const { guard } = makeGuard();
    guard.recordFailure({
      pactId: 'pact-fixture-0001',
      source: 'settlement',
      failureClass: 'transfer_failed',
      actor: FIXTURE_BUYER,
    });
    guard.revalidate({
      pactId: 'pact-fixture-0001',
      actor: FIXTURE_BUYER,
      outcome: 'transfer_failed',
    });

    expectCode(() => guard.assertRetryAllowed('pact-fixture-0001'), 'REVALIDATION_REQUIRED');
  });

  it('is idempotent for duplicate failure submissions', () => {
    const { guard } = makeGuard();
    const first = guard.recordFailure({
      pactId: 'pact-fixture-0001',
      source: 'settlement',
      failureClass: 'trustline_missing',
      actor: FIXTURE_BUYER,
    });
    const second = guard.recordFailure({
      pactId: 'pact-fixture-0001',
      source: 'settlement',
      failureClass: 'trustline_missing',
      actor: FIXTURE_BUYER,
    });

    expect(second.duplicate).toBe(true);
    expect(second.record.attempt).toBe(first.record.attempt);
    expect(guard.getHistory('pact-fixture-0001')).toHaveLength(1);
  });

  it('rejects a stale revalidation issued before the latest failure', () => {
    const { guard, clock } = makeGuard();
    guard.revalidate({ pactId: 'pact-fixture-0001', actor: FIXTURE_BUYER, outcome: 'ok' });
    clock.advance(10);
    guard.recordFailure({
      pactId: 'pact-fixture-0001',
      source: 'settlement',
      failureClass: 'not_authorized',
      actor: FIXTURE_BUYER,
    });

    const error = expectCode(
      () => guard.assertRetryAllowed('pact-fixture-0001'),
      'REVALIDATION_REQUIRED',
    );
    expect(error.details.reason).toBe('stale_revalidation');
  });

  it('fails closed for unsupported network and asset cases', () => {
    const networkPact = makePact({ network: 'mainnet' });
    const networkHarness = makeHarness({ pact: networkPact, delivery: new StubDelivery() });
    expect(
      expectCode(
        () => networkHarness.escalation.assess(networkPact.pactId),
        'UNSUPPORTED_NETWORK',
      ).status,
    ).toBe(422);

    const assetPact = makePact({
      asset: { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' },
    });
    const assetHarness = makeHarness({ pact: assetPact, delivery: new StubDelivery() });
    expect(
      expectCode(() => assetHarness.escalation.assess(assetPact.pactId), 'UNSUPPORTED_ASSET')
        .status,
    ).toBe(422);
  });
});
