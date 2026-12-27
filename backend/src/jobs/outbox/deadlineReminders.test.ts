import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TransactionalJobOutbox, OutboxStateError } from './index';
import {
  DEADLINE_REMINDER_JOB_TYPE,
  DeadlineReminderError,
  DeadlineReminderService,
  type DeadlineReminderPayload,
} from './deadlineReminders';
import type {
  NotificationPreferences,
  NotificationPreferencesService,
} from '../../routes/notifications/preferencesService';

const SELLER = 'G' + 'A'.repeat(55);
const BUYER = 'G' + 'B'.repeat(55);
const OTHER = 'G' + 'C'.repeat(55);
const NOW = Date.parse('2026-01-01T00:00:00.000Z');
const DUE_36H = '2026-01-02T12:00:00.000Z';

type ConsentMap = Map<string, { emailReminders: boolean; unsubscribedAt: string | null }>;

function makePreferences(consent: ConsentMap): Pick<NotificationPreferencesService, 'get'> {
  return {
    async get(address: string): Promise<NotificationPreferences> {
      const value = consent.get(address);
      return {
        address,
        emailReminders: value?.emailReminders ?? false,
        timezone: 'UTC',
        unsubscribedAt: value?.unsubscribedAt ?? null,
        updatedAt: '2026-01-01T00:00:00.000Z',
        mandatoryInAppSettlementNotifications: true,
      };
    },
  };
}

function makePact(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pact-1',
    seller: SELLER,
    buyer: BUYER,
    status: 'accepted' as const,
    acceptedVersion: 2,
    acceptedAt: '2026-01-01T00:00:00.000Z',
    termsHash: 'hash-v2',
    ...overrides,
  };
}

function makeVersions(dueAt = DUE_36H, overrides: Record<string, unknown> = {}) {
  return [
    {
      version: 1,
      frozen: true,
      termsHash: 'hash-v1',
      terms: { dueAt: '2026-01-10T00:00:00.000Z' },
    },
    {
      version: 2,
      frozen: true,
      termsHash: 'hash-v2',
      terms: { dueAt },
      ...overrides,
    },
  ];
}

function setup(options: { offsets?: readonly number[]; consent?: ConsentMap } = {}) {
  let now = NOW;
  const outbox = new TransactionalJobOutbox({ now: () => now });
  const consent: ConsentMap =
    options.consent ??
    new Map([
      [SELLER, { emailReminders: true, unsubscribedAt: null }],
      [BUYER, { emailReminders: true, unsubscribedAt: null }],
    ]);
  const service = new DeadlineReminderService({
    outbox,
    preferences: makePreferences(consent),
    now: () => now,
    reminderOffsetsSeconds: options.offsets,
  });
  return {
    outbox,
    consent,
    service,
    advance(ms: number) {
      now += ms;
    },
    setNow(value: number) {
      now = value;
    },
    getNow: () => now,
  };
}

describe('Consented deadline reminders (PACT-084 / #435)', () => {
  it('schedules deduplicated reminders from the accepted version/deadline and skips unconsented recipients', async () => {
    const consent: ConsentMap = new Map([
      [SELLER, { emailReminders: true, unsubscribedAt: null }],
      [BUYER, { emailReminders: false, unsubscribedAt: null }],
    ]);
    const ctx = setup({ consent });
    const first = await ctx.service.scheduleForAcceptedPact({
      pact: makePact(),
      versions: makeVersions(),
      actor: 'system:acceptance',
    });

    assert.equal(first.enqueued.length, 2);
    assert.equal(first.deduplicatedCount, 0);
    assert.deepEqual(first.skippedRecipients, [BUYER]);
    assert.equal(first.dueAt, DUE_36H);

    const offsets = first.enqueued.map((job) => job.payload.offsetSeconds).sort((a, b) => Number(b) - Number(a));
    assert.deepEqual(offsets, [86400, 0]);
    for (const job of first.enqueued) {
      assert.equal(job.jobType, DEADLINE_REMINDER_JOB_TYPE);
      assert.equal(job.tenantId, 'pact-1');
      assert.equal(job.payload.recipient, SELLER);
      assert.equal(job.payload.recipientRole, 'seller');
      assert.equal(job.payload.acceptedVersion, 2);
      // Reminder payload carries no private terms.
      assert.equal(JSON.stringify(job.payload).includes('description'), false);
      assert.equal(JSON.stringify(job.payload).includes('terms'), false);
    }
    assert.ok(first.enqueued.every((job) => job.nextAttemptAtMs > ctx.getNow()));

    const repeat = await ctx.service.scheduleForAcceptedPact({
      pact: makePact(),
      versions: makeVersions(),
      actor: 'system:acceptance',
    });
    assert.equal(repeat.enqueued.length, 2);
    assert.equal(repeat.deduplicatedCount, 2);
    assert.deepEqual(
      repeat.enqueued.map((job) => job.id).sort(),
      first.enqueued.map((job) => job.id).sort(),
    );

    // Nothing is claimable before the earliest scheduled reminder.
    ctx.setNow(Date.parse('2026-01-01T11:59:59.000Z'));
    assert.equal(ctx.outbox.claimDueJobs('w1', 10_000, 10, { jobType: DEADLINE_REMINDER_JOB_TYPE }).length, 0);
    ctx.setNow(Date.parse('2026-01-01T12:00:00.000Z'));
    const due = ctx.outbox.claimDueJobs('w1', 10_000, 10, { jobType: DEADLINE_REMINDER_JOB_TYPE });
    assert.equal(due.length, 1);
    assert.equal(due[0].payload.offsetSeconds, 86400);
  });

  it('uses only the accepted frozen version and fails closed on malformed or mismatched inputs', async () => {
    const ctx = setup();
    const reject = async (input: Parameters<DeadlineReminderService['scheduleForAcceptedPact']>[0], code: string) => {
      await assert.rejects(
        () => ctx.service.scheduleForAcceptedPact(input),
        (error: unknown) => error instanceof DeadlineReminderError && error.code === code,
      );
    };

    await reject({ pact: makePact({ status: 'draft' }) as any, versions: makeVersions(), actor: 'actor' }, 'PACT_NOT_ACCEPTED');
    await reject({ pact: makePact({ acceptedVersion: 3 }), versions: makeVersions(), actor: 'actor' }, 'VERSION_NOT_FOUND');
    await reject({ pact: makePact(), versions: makeVersions(DUE_36H, { frozen: false }), actor: 'actor' }, 'VERSION_NOT_FROZEN');
    await reject({ pact: makePact({ termsHash: 'forged' }), versions: makeVersions(), actor: 'actor' }, 'TERMS_HASH_MISMATCH');
    await reject({ pact: makePact(), versions: makeVersions('not-a-date'), actor: 'actor' }, 'INVALID_DEADLINE');
    await reject({ pact: makePact({ buyer: 'not-an-address' }), versions: makeVersions(), actor: 'actor' }, 'INVALID_ADDRESS');
    await reject({ pact: makePact({ buyer: SELLER }), versions: makeVersions(), actor: 'actor' }, 'INVALID_PACT');
    await reject({ pact: makePact(), versions: makeVersions(), actor: '   ' }, 'UNAUTHORIZED');
    await reject({ pact: makePact({ acceptedAt: null }) as any, versions: makeVersions(), actor: 'actor' }, 'INVALID_PACT');

    // Past deadline schedules nothing instead of emitting stale reminders.
    const past = setup();
    past.setNow(Date.parse('2026-02-01T00:00:00.000Z'));
    const result = await past.service.scheduleForAcceptedPact({
      pact: makePact(),
      versions: makeVersions(),
      actor: 'actor',
    });
    assert.equal(result.enqueued.length, 0);
    assert.equal(past.outbox.claimDueJobs('w1').length, 0);

    // Invalid service configuration fails closed.
    assert.throws(
      () => new DeadlineReminderService({ outbox: ctx.outbox, preferences: makePreferences(new Map()), reminderOffsetsSeconds: [-1] }),
      (error: unknown) => error instanceof DeadlineReminderError && error.code === 'INVALID_CONFIG',
    );
    assert.throws(
      () => new DeadlineReminderService({ outbox: ctx.outbox, preferences: makePreferences(new Map()), reminderOffsetsSeconds: [] }),
      (error: unknown) => error instanceof DeadlineReminderError && error.code === 'INVALID_CONFIG',
    );
  });

  it('cancels pending and leased reminders on settlement idempotently and fences stale leases', async () => {
    const ctx = setup({ offsets: [0] });
    const scheduled = await ctx.service.scheduleForAcceptedPact({
      pact: makePact(),
      versions: makeVersions('2026-01-01T00:00:10.000Z'),
      actor: 'system:acceptance',
    });
    assert.equal(scheduled.enqueued.length, 2);

    ctx.advance(10_000);
    const leased = ctx.outbox.claimDueJobs('worker-1', 30_000, 1, { jobType: DEADLINE_REMINDER_JOB_TYPE });
    assert.equal(leased.length, 1);

    const cancelled = ctx.service.cancelForSettlement({ pactId: 'pact-1', actor: 'system:settlement' });
    assert.equal(cancelled.length, 2);
    assert.ok(cancelled.every((job) => job.status === 'cancelled'));
    assert.equal(ctx.service.cancelForSettlement({ pactId: 'pact-1', actor: 'system:settlement' }).length, 0);

    // A worker holding the old lease can no longer complete the cancelled job.
    assert.throws(
      () => ctx.outbox.completeJob(leased[0].id, leased[0].leaseToken!, 'worker-1'),
      (error: unknown) => error instanceof OutboxStateError && error.code === 'STALE_LEASE',
    );
    assert.equal(ctx.outbox.claimDueJobs('worker-2', 30_000, 10, { jobType: DEADLINE_REMINDER_JOB_TYPE }).length, 0);

    assert.throws(
      () => ctx.service.cancelForSettlement({ pactId: 'pact-1', actor: '' }),
      (error: unknown) => error instanceof DeadlineReminderError && error.code === 'UNAUTHORIZED',
    );
  });

  it('cancels old reminders on revision and schedules from the new accepted version/deadline', async () => {
    const ctx = setup({ offsets: [86400] });
    const old = await ctx.service.scheduleForAcceptedPact({
      pact: makePact(),
      versions: makeVersions(),
      actor: 'system:acceptance',
    });
    assert.equal(old.enqueued.length, 2);

    const cancelled = ctx.service.cancelForRevision({ pactId: 'pact-1', actor: 'system:revision' });
    assert.equal(cancelled.length, 2);
    assert.ok(cancelled.every((job) => job.status === 'cancelled'));

    // A revised accepted deadline uses a new dedup key and schedules fresh jobs.
    const newDue = '2026-01-03T12:00:00.000Z';
    const revisedPact = makePact({ acceptedVersion: 3, termsHash: 'hash-v3' });
    const revisedVersions = [
      ...makeVersions(),
      {
        version: 3,
        frozen: true,
        termsHash: 'hash-v3',
        terms: { dueAt: newDue },
      },
    ];
    const fresh = await ctx.service.scheduleForAcceptedPact({
      pact: revisedPact as any,
      versions: revisedVersions,
      actor: 'system:revision',
    });
    assert.equal(fresh.enqueued.length, 2);
    assert.equal(fresh.deduplicatedCount, 0);
    assert.equal(fresh.dueAt, newDue);
    assert.ok(fresh.enqueued.every((job) => job.payload.acceptedVersion === 3));
    assert.ok(fresh.enqueued.every((job) => !old.enqueued.some((prior) => prior.dedupKey === job.dedupKey)));
  });

  it('cancels only the opted-out recipient reminders after consent is revoked', async () => {
    const ctx = setup();
    await ctx.service.scheduleForAcceptedPact({
      pact: makePact(),
      versions: makeVersions(),
      actor: 'system:acceptance',
    });

    // Consent still active -> refuse to pretend opt-out happened.
    await assert.rejects(
      () => ctx.service.cancelForOptOut({ address: BUYER, actor: 'user:buyer' }),
      (error: unknown) => error instanceof DeadlineReminderError && error.code === 'CONSENT_STILL_ACTIVE',
    );

    ctx.consent.set(BUYER, { emailReminders: false, unsubscribedAt: '2026-01-01T00:30:00.000Z' });
    const cancelled = await ctx.service.cancelForOptOut({ address: BUYER, actor: 'user:buyer' });
    assert.equal(cancelled.length, 2);
    assert.ok(cancelled.every((job) => job.payload.recipient === BUYER));
    assert.ok(cancelled.every((job) => job.status === 'cancelled'));
    assert.deepEqual(
      await ctx.service.cancelForOptOut({ address: BUYER, actor: 'user:buyer' }),
      [],
    );

    // Seller reminders remain scheduled.
    ctx.setNow(Date.parse('2026-01-01T12:00:00.000Z'));
    const due = ctx.outbox.claimDueJobs('worker-1', 10_000, 10, { jobType: DEADLINE_REMINDER_JOB_TYPE });
    assert.equal(due.length, 1);
    assert.equal(due[0].payload.recipient, SELLER);

    await assert.rejects(
      () => ctx.service.cancelForOptOut({ address: 'bad-address', actor: 'user:buyer' }),
      (error: unknown) => error instanceof DeadlineReminderError && error.code === 'INVALID_ADDRESS',
    );
  });

  it('delivers due reminders, re-checks consent at send time, retries failures, and isolates job types', async () => {
    const ctx = setup({ offsets: [0] });
    const dueAt = '2026-01-01T00:00:10.000Z';
    await ctx.service.scheduleForAcceptedPact({
      pact: makePact(),
      versions: makeVersions(dueAt),
      actor: 'system:acceptance',
    });
    // Unrelated outbox jobs are untouched by the reminder processor.
    await ctx.outbox.commitWithOutbox(
      () => 'ok',
      [{ tenantId: 'other-tenant', jobType: 'notify.settled', dedupKey: 'settled-1', payload: { pactId: 'p' } }],
    );

    // Buyer revokes consent after scheduling but before delivery; no cancellation hook invoked.
    ctx.consent.set(BUYER, { emailReminders: false, unsubscribedAt: '2026-01-01T00:00:05.000Z' });
    ctx.advance(10_000);

    const sent: DeadlineReminderPayload[] = [];
    const firstPass = await ctx.service.processDueReminders('worker-1', async (reminder) => {
      sent.push(reminder);
    });
    assert.equal(firstPass.claimed, 2);
    assert.equal(firstPass.sent.length, 1);
    assert.equal(firstPass.cancelled.length, 1);
    assert.equal(firstPass.failed.length, 0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].recipient, SELLER);

    // Unrelated job remains pending for its own consumer.
    assert.equal(ctx.outbox.claimDueJobs('settlement-worker', 10_000, 10, { jobType: 'notify.settled' }).length, 1);

    // Failure recovery path: failed delivery schedules retry, then succeeds later.
    const retryPact = makePact({ id: 'pact-retry' });
    const retryCtx = setup({ offsets: [0] });
    await retryCtx.service.scheduleForAcceptedPact({
      pact: retryPact,
      versions: makeVersions(dueAt),
      actor: 'system:acceptance',
    });
    retryCtx.consent.set(BUYER, { emailReminders: false, unsubscribedAt: '2026-01-01T00:00:05.000Z' });
    retryCtx.advance(10_000);
    let failOnce = true;
    const failedPass = await retryCtx.service.processDueReminders('worker-1', async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error('SMTP timeout for token whsec_secretShouldNotLeak');
      }
    });
    assert.equal(failedPass.claimed, 2);
    assert.equal(failedPass.failed.length, 1);
    assert.equal(failedPass.failed[0].status, 'pending');
    assert.equal(failedPass.failed[0].nextAttemptAtMs > retryCtx.getNow(), true);
    assert.equal(JSON.stringify(failedPass.failed[0]).includes('secretShouldNotLeak'), false);

    // Before backoff expiry nothing is claimable.
    assert.equal(
      retryCtx.outbox.claimDueJobs('worker-2', 10_000, 10, { jobType: DEADLINE_REMINDER_JOB_TYPE }).length,
      0,
    );
    retryCtx.advance(1_000);
    const recovered = await retryCtx.service.processDueReminders('worker-2', async () => {});
    assert.equal(recovered.claimed, 1);
    assert.equal(recovered.sent.length, 1);
    assert.equal(recovered.sent[0].status, 'completed');

    // Malformed reminder payloads fail closed and are never sent.
    const malformedCtx = setup({ offsets: [0] });
    await malformedCtx.outbox.commitWithOutbox(
      () => 'ok',
      [{
        tenantId: 'pact-bad',
        jobType: DEADLINE_REMINDER_JOB_TYPE,
        dedupKey: 'bad-1',
        payload: { pactId: 'pact-bad', recipient: OTHER, dueAt: 'garbage' },
      }],
    );
    let malformedSent = 0;
    const malformedPass = await malformedCtx.service.processDueReminders('worker-1', async () => {
      malformedSent += 1;
    });
    assert.equal(malformedPass.claimed, 1);
    assert.equal(malformedPass.failed.length, 1);
    assert.equal(malformedPass.sent.length, 0);
    assert.equal(malformedSent, 0);
  });
});
