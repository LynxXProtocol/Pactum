/**
 * PACT-079 / issue #430: rebuilding a DeliveryLedger from persisted history.
 *
 * A restored ledger must make exactly the decisions the original ledger would
 * have made: the next revision number, idempotent replays, reused keys, stale
 * revision conflicts and approval staleness. Inconsistent history fails closed.
 */
import { describe, expect, it } from 'vitest';

import { DeliveryLedger, type DeliveryEvent, type DeliveryHistory } from '../src/delivery.js';
import { isSettlementError, type SettlementError } from '../src/errors.js';
import { FixedClock } from '../src/types.js';
import {
  DELIVERY_V1,
  DELIVERY_V2,
  EVIDENCE_V1,
  FIXTURE_BUYER,
  FIXTURE_NOW,
  FIXTURE_SELLER,
  FixturePactReader,
  FixturePolicyReader,
  makePact,
  makePolicy,
} from './fixtures.js';

function newLedger(events: DeliveryEvent[] = []) {
  const pact = makePact();
  return {
    pact,
    ledger: new DeliveryLedger({
      pacts: new FixturePactReader([pact]),
      policies: new FixturePolicyReader([makePolicy()]),
      clock: new FixedClock(FIXTURE_NOW),
      onEvent: (event) => events.push(event),
    }),
  };
}

function recordedHistory(): DeliveryHistory {
  const { pact, ledger } = newLedger();
  ledger.submitDelivery({
    pactId: pact.pactId,
    actor: FIXTURE_SELLER,
    expectedRevision: 1,
    content: DELIVERY_V1,
    evidence: EVIDENCE_V1,
    idempotencyKey: 'rev-1',
  });
  const first = ledger.latestRevision(pact.pactId)!;
  ledger.approveDelivery({
    pactId: pact.pactId,
    actor: FIXTURE_BUYER,
    revision: 1,
    contentDigest: first.contentDigest,
  });
  ledger.submitDelivery({
    pactId: pact.pactId,
    actor: FIXTURE_SELLER,
    expectedRevision: 2,
    content: DELIVERY_V2,
    evidence: EVIDENCE_V1,
    idempotencyKey: 'rev-2',
  });
  return {
    pactId: pact.pactId,
    revisions: ledger.getRevisions(pact.pactId),
    approvals: ledger.getApprovals(pact.pactId),
  };
}

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(isSettlementError(caught)).toBe(true);
  expect((caught as SettlementError).code).toBe(code);
}

describe('DeliveryLedger.restore', () => {
  it('rebuilds revisions, approvals and approval state without emitting events', () => {
    const history = recordedHistory();
    const events: DeliveryEvent[] = [];
    const { ledger } = newLedger(events);

    ledger.restore(history);

    expect(ledger.getRevisions(history.pactId)).toEqual(history.revisions);
    expect(ledger.getApprovals(history.pactId)).toEqual(history.approvals);
    expect(Object.isFrozen(ledger.getRevisions(history.pactId)[0])).toBe(true);
    expect(events).toEqual([]);
    expect(ledger.getSettlementApprovalState(history.pactId).status).toBe('approval_stale');
  });

  it('continues numbering, replays known keys and rejects reused or stale commands', () => {
    const history = recordedHistory();
    const { ledger } = newLedger();
    ledger.restore(history);

    const replay = ledger.submitDelivery({
      pactId: history.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 2,
      content: DELIVERY_V2,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'rev-2',
    });
    expect(replay.duplicate).toBe(true);
    expect(replay.revision).toEqual(history.revisions[1]);

    expectCode(
      () =>
        ledger.submitDelivery({
          pactId: history.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 3,
          content: 'different bytes',
          evidence: EVIDENCE_V1,
          idempotencyKey: 'rev-1',
        }),
      'IDEMPOTENCY_KEY_REUSED',
    );

    expectCode(
      () =>
        ledger.submitDelivery({
          pactId: history.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 2,
          content: 'stale view',
          evidence: EVIDENCE_V1,
          idempotencyKey: 'rev-stale',
        }),
      'REVISION_CONFLICT',
    );

    const next = ledger.submitDelivery({
      pactId: history.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 3,
      content: 'third revision',
      evidence: EVIDENCE_V1,
      idempotencyKey: 'rev-3',
    });
    expect(next.revision.revision).toBe(3);
    expect(next.revision.previousRevision).toBe(2);
    expect(next.revision.previousContentDigest).toBe(history.revisions[1]!.contentDigest);
  });

  it('accepts an empty history', () => {
    const { pact, ledger } = newLedger();
    ledger.restore({ pactId: pact.pactId, revisions: [], approvals: [] });
    expect(ledger.getSettlementApprovalState(pact.pactId).status).toBe('no_delivery');
  });

  it.each([
    [
      'a gap in revision numbers',
      (h: DeliveryHistory): DeliveryHistory => ({ ...h, revisions: [h.revisions[1]!] }),
    ],
    [
      'a broken previous-revision link',
      (h: DeliveryHistory): DeliveryHistory => ({
        ...h,
        revisions: [h.revisions[0]!, { ...h.revisions[1]!, previousContentDigest: 'f'.repeat(64) }],
      }),
    ],
    [
      'a record from another pact',
      (h: DeliveryHistory): DeliveryHistory => ({
        ...h,
        revisions: [{ ...h.revisions[0]!, pactId: 'other-pact' }, h.revisions[1]!],
      }),
    ],
    [
      'a duplicated idempotency key',
      (h: DeliveryHistory): DeliveryHistory => ({
        ...h,
        revisions: [h.revisions[0]!, { ...h.revisions[1]!, idempotencyKey: 'rev-1' }],
      }),
    ],
    [
      'a malformed digest',
      (h: DeliveryHistory): DeliveryHistory => ({
        ...h,
        revisions: [{ ...h.revisions[0]!, evidenceDigest: 'not-a-digest' }, h.revisions[1]!],
      }),
    ],
    [
      'an approval for a different digest',
      (h: DeliveryHistory): DeliveryHistory => ({
        ...h,
        approvals: [{ ...h.approvals[0]!, contentDigest: 'e'.repeat(64) }],
      }),
    ],
    [
      'an approval for an unknown revision',
      (h: DeliveryHistory): DeliveryHistory => ({
        ...h,
        approvals: [{ ...h.approvals[0]!, revision: 9 }],
      }),
    ],
  ])('fails closed on %s and loads nothing', (_label, corrupt) => {
    const history = corrupt(recordedHistory());
    const { ledger } = newLedger();
    expect(() => ledger.restore(history)).toThrow(/inconsistent|does not match/);
    expect(ledger.getRevisions(history.pactId)).toEqual([]);
    expect(ledger.getApprovals(history.pactId)).toEqual([]);
  });

  it('refuses to restore over existing history', () => {
    const history = recordedHistory();
    const { ledger } = newLedger();
    ledger.restore(history);
    expect(() => ledger.restore(history)).toThrow(/already loaded/);
  });
});
