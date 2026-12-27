import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DisputeQueue, DisputeQueueError, type EscalationAlert } from './disputeQueue';

const T0 = 1_700_000_000_000;

function queue(alerts: EscalationAlert[] = [], now = () => T0) {
  return new DisputeQueue({
    operators: ['op-alice', 'op-bob'],
    escalationThresholdMs: { critical: 15 * 60_000, high: 60 * 60_000 },
    realertIntervalMs: 30 * 60_000,
    onAlert: (a) => { alerts.push(a); },
    now,
  });
}

describe('operational dispute queue (PACT-139)', () => {
  test('enqueue is idempotent and listOpen is severity-then-age ordered', () => {
    const q = queue();
    q.enqueue({ disputeId: 'd1', pactId: 'p1', severity: 'normal', openedAt: T0 });
    q.enqueue({ disputeId: 'd2', pactId: 'p2', severity: 'critical', openedAt: T0 + 1000 });
    q.enqueue({ disputeId: 'd3', pactId: 'p3', severity: 'critical', openedAt: T0 });
    const replay = q.enqueue({ disputeId: 'd1', pactId: 'p1', severity: 'critical' });
    assert.equal(replay.severity, 'normal'); // unchanged
    assert.deepEqual(
      q.listOpen().map((i) => i.disputeId),
      ['d3', 'd2', 'd1'],
    );
  });

  test('unauthorized operators fail closed; assignment is idempotent', () => {
    const q = queue();
    q.enqueue({ disputeId: 'd1', pactId: 'p1', severity: 'high', openedAt: T0 });
    assert.throws(
      () => q.assign('d1', 'mallory'),
      (e: unknown) => e instanceof DisputeQueueError && e.code === 'FORBIDDEN',
    );
    const assigned = q.assign('d1', 'op-alice');
    assert.equal(assigned.status, 'assigned');
    assert.deepEqual(q.assign('d1', 'op-alice'), assigned); // retry is a no-op
    assert.throws(() => q.resolve('d1', 'op-bob'), /another operator/);
    assert.equal(q.resolve('d1', 'op-alice').status, 'resolved');
    assert.equal(q.resolve('d1', 'op-alice').status, 'resolved'); // idempotent
    assert.equal(q.listOpen().length, 0);
  });

  test('unattended critical disputes escalate within the threshold and alert once', () => {
    const alerts: EscalationAlert[] = [];
    const q = queue(alerts);
    q.enqueue({ disputeId: 'd1', pactId: 'p1', severity: 'critical', openedAt: T0 });

    assert.equal(q.sweep(T0 + 14 * 60_000).length, 0); // before threshold
    const sent = q.sweep(T0 + 15 * 60_000); // at threshold
    assert.equal(sent.length, 1);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].disputeId, 'd1');
    assert.equal(alerts[0].ageMs, 15 * 60_000);
    assert.equal(q.get('d1')?.status, 'escalated');

    // No duplicate alert before the re-alert interval; one after it.
    assert.equal(q.sweep(T0 + 20 * 60_000).length, 0);
    assert.equal(q.sweep(T0 + 45 * 60_000).length, 1);
    assert.equal(alerts.length, 2);
  });

  test('resolved never escalates; assigned escalates only when stalled', () => {
    const alerts: EscalationAlert[] = [];
    const q = queue(alerts);
    q.enqueue({ disputeId: 'd1', pactId: 'p1', severity: 'critical', openedAt: T0 });
    q.enqueue({ disputeId: 'd2', pactId: 'p2', severity: 'critical', openedAt: T0 });
    q.assign('d1', 'op-alice');
    q.resolve('d2', 'op-bob');
    // Within the assignment stall window (critical threshold): no escalation.
    assert.equal(q.sweep(T0 + 10 * 60_000).length, 0);
    // Stalled assignment escalates; resolved stays quiet.
    const sent = q.sweep(T0 + 24 * 60 * 60_000);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.disputeId, 'd1');
    assert.equal(alerts.length, 1);
    // Audit history records every transition with its actor.
    const item = q.get('d1');
    assert.deepEqual(
      item?.history.map((h) => h.action),
      ['enqueued', 'assigned', 'escalated'],
    );
    assert.equal(q.get('d2')?.resolvedBy, 'op-bob');
  });

  test('alert payloads carry no claim data and a broken sink does not stop the sweep', () => {
    const q = new DisputeQueue({
      operators: ['op-alice'],
      onAlert: () => {
        throw new Error('webhook down');
      },
      now: () => T0,
    });
    q.enqueue({ disputeId: 'd1', pactId: 'p1', severity: 'critical', openedAt: T0 });
    const sent = q.sweep(T0 + 16 * 60_000);
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(sent[0]).sort(), [
      'ageMs',
      'disputeId',
      'escalatedAt',
      'pactId',
      'severity',
      'thresholdMs',
    ]);
    assert.equal(q.get('d1')?.status, 'escalated');
  });

  test('validation and unknown disputes are rejected', () => {
    const q = queue();
    assert.throws(() => q.enqueue({ disputeId: '', pactId: 'p1', severity: 'low' }), /required/);
    assert.throws(
      () => q.enqueue({ disputeId: 'd1', pactId: 'p1', severity: 'urgent' as never }),
      /Unknown severity/,
    );
    assert.throws(() => q.assign('nope', 'op-alice'), /Unknown dispute/);
  });
});
