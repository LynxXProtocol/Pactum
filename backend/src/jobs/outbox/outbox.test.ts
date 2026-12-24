import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TransactionalJobOutbox,
  OutboxAuthError,
  OutboxStateError,
  computeOutboxBackoffMs,
} from './index';

describe('Durable Transactional Job Outbox (#500 / PACT-076)', () => {
  it('commits atomically with state writes, rolls back on domain failure, and deduplicates without repeating settlement', async () => {
    const now = 1_750_000_000_000;
    const outbox = new TransactionalJobOutbox({ now: () => now });

    // Partial failure: domain write fails -> zero outbox jobs persisted
    await assert.rejects(
      () =>
        outbox.commitWithOutbox(async () => {
          throw new Error('DB constraint failure');
        }, [
          {
            tenantId: 't1',
            jobType: 'notify.settled',
            dedupKey: 'set_1',
            payload: { pactId: 'p1' },
          },
        ]),
      /DB constraint failure/,
    );
    assert.equal(outbox.claimDueJobs('w1').length, 0);

    // Atomic commit + duplicate enqueue deduplicated
    const first = await outbox.commitWithOutbox(
      async () => ({ settlementId: 'set_1' }),
      [
        {
          tenantId: 't1',
          jobType: 'notify.settled',
          dedupKey: 'set_1:notify',
          settlementId: 'set_1',
          payload: { pactId: 'p1', privateTerms: 'confidential-clause' },
        },
      ],
    );
    const second = await outbox.commitWithOutbox(
      async () => ({ settlementId: 'set_1' }),
      [
        {
          tenantId: 't1',
          jobType: 'notify.settled',
          dedupKey: 'set_1:notify',
          settlementId: 'set_1',
          payload: { pactId: 'p1' },
        },
      ],
    );

    assert.equal(first.deduplicatedCount, 0);
    assert.equal(second.deduplicatedCount, 1);
    assert.equal(first.enqueued[0].id, second.enqueued[0].id);
  });

  it('enforces lease fencing across concurrent workers, expired-lease takeover, backoff, redacted DLQ, and authorized replay', async () => {
    let now = 1_750_000_000_000;
    const outbox = new TransactionalJobOutbox({ now: () => now });

    const { enqueued } = await outbox.commitWithOutbox(
      () => 'ok',
      [
        {
          tenantId: 'tenant_a',
          jobType: 'reconcile.notify',
          dedupKey: 'rec_42',
          settlementId: 'set_42',
          payload: {
            pactId: 'p42',
            signingSecret: 'whsec_topsecret123',
            privateEvidence: 'secret-doc',
          },
          maxAttempts: 2,
        },
      ],
    );
    const jobId = enqueued[0].id;

    // Worker 1 claims lease; concurrent Worker 2 gets nothing
    const [lease1] = outbox.claimDueJobs('worker_1', 10_000, 5);
    assert.equal(outbox.claimDueJobs('worker_2', 10_000, 5).length, 0);

    // Lease expires -> Worker 2 takes over; Worker 1's stale lease token is rejected
    now += 15_000;
    const [lease2] = outbox.claimDueJobs('worker_2', 10_000, 5);
    assert.equal(lease2.id, jobId);
    assert.throws(
      () => outbox.completeJob(jobId, lease1.leaseToken!, 'worker_1'),
      (err: unknown) => err instanceof OutboxStateError && err.code === 'STALE_LEASE',
    );

    // Worker 2 fails on attempt 2 (maxAttempts=2) -> transitions to dead_letter
    const dlqJob = outbox.failJob(
      jobId,
      lease2.leaseToken!,
      'worker_2',
      'Timeout with whsec_topsecret123',
    );
    assert.equal(dlqJob.status, 'dead_letter');
    assert.equal(computeOutboxBackoffMs(3, 1000, 60000), 4000);

    // Cross-tenant inspection & replay denied
    assert.throws(
      () =>
        outbox.inspectDeadLetter(
          { actorId: 'u_b', tenantId: 'tenant_b', role: 'tenant_admin' },
          'tenant_a',
        ),
      OutboxAuthError,
    );
    assert.throws(
      () =>
        outbox.replayDeadLetter(
          { actorId: 'u_b', tenantId: 'tenant_b', role: 'tenant_admin' },
          jobId,
        ),
      OutboxAuthError,
    );

    // Authorized inspection redacts private fields & secrets
    const dlqItems = outbox.inspectDeadLetter(
      { actorId: 'u_a', tenantId: 'tenant_a', role: 'tenant_admin' },
      'tenant_a',
    );
    assert.equal(dlqItems.length, 1);
    assert.equal(dlqItems[0].payloadRedacted.signingSecret, '[REDACTED]');
    assert.equal(dlqItems[0].payloadRedacted.privateEvidence, '[REDACTED]');
    assert.equal(JSON.stringify(dlqItems).includes('whsec_topsecret123'), false);

    // Replay re-queues preserving original dedupKey & settlementId, then completes cleanly
    const replayed = outbox.replayDeadLetter(
      { actorId: 'u_a', tenantId: 'tenant_a', role: 'tenant_admin' },
      jobId,
    );
    assert.equal(replayed.status, 'pending');
    assert.equal(replayed.settlementId, 'set_42');

    const [lease3] = outbox.claimDueJobs('worker_3', 10_000, 5);
    const completed = outbox.completeJob(jobId, lease3.leaseToken!, 'worker_3');
    assert.equal(completed.status, 'completed');
  });
});
