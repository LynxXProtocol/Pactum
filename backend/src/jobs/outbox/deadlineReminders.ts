/**
 * Consented deadline reminders (PACT-084 / issue #435).
 *
 * Reminder times are derived only from the accepted version's immutable
 * deadline (`version.terms.dueAt`) and scheduled through the transactional job
 * outbox. Dedup keys include pact, recipient, accepted version, deadline, and
 * offset so retries or repeated acceptance events never duplicate reminders.
 *
 * Reminders are scheduled only for recipients with explicit email-reminder
 * consent, re-checked before delivery, and cancelled when the pact settles,
 * is revised to a new accepted version, or the recipient opts out.
 */

import type {
  NotificationPreferences,
  NotificationPreferencesService,
} from '../../routes/notifications/preferencesService';
import type { PactRecord } from '../../routes/pacts/types';
import {
  OutboxJobRecord,
  OutboxPrincipal,
  TransactionalJobOutbox,
} from './index';

export const DEADLINE_REMINDER_JOB_TYPE = 'deadline.reminder';
/** Default cadence: 24 hours before the accepted deadline, plus at the deadline. */
export const DEFAULT_REMINDER_OFFSETS_SECONDS: readonly number[] = Object.freeze([
  24 * 60 * 60,
  0,
]);

const STELLAR_ADDRESS_PATTERN = /^G[A-Z2-7]{55}$/;
const REMINDER_CANCELLATION_REASONS = new Set(['settlement', 'revision', 'opt_out']);

export type DeadlineReminderCancellationReason = 'settlement' | 'revision' | 'opt_out';
export type DeadlineReminderRole = 'seller' | 'buyer';

export interface DeadlineReminderPayload {
  pactId: string;
  acceptedVersion: number;
  dueAt: string;
  recipient: string;
  recipientRole: DeadlineReminderRole;
  offsetSeconds: number;
  scheduledFor: string;
}

export class DeadlineReminderError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DeadlineReminderError';
    this.code = code;
  }
}

type AcceptedPact = Pick<
  PactRecord,
  'id' | 'seller' | 'buyer' | 'status' | 'acceptedVersion' | 'acceptedAt' | 'termsHash'
>;
type AcceptedVersion = {
  version: number;
  termsHash: string;
  frozen?: boolean;
  terms: { dueAt: string };
};

export interface ScheduleDeadlineRemindersInput {
  pact: AcceptedPact;
  versions: readonly AcceptedVersion[];
  actor: string;
}

export interface ScheduleDeadlineRemindersResult {
  pactId: string;
  acceptedVersion: number;
  dueAt: string;
  enqueued: OutboxJobRecord[];
  deduplicatedCount: number;
  skippedRecipients: string[];
  skippedOffsetsSeconds: number[];
}

export interface CancelDeadlineRemindersInput {
  pactId: string;
  actor: string;
}

export interface CancelOptOutInput {
  address: string;
  actor: string;
}

export interface ProcessDueRemindersOptions {
  leaseDurationMs?: number;
  limit?: number;
  baseDelayMs?: number;
}

export interface ProcessDueRemindersResult {
  claimed: number;
  sent: OutboxJobRecord[];
  cancelled: OutboxJobRecord[];
  failed: OutboxJobRecord[];
}

export interface DeadlineReminderServiceOptions {
  outbox: TransactionalJobOutbox;
  preferences: Pick<NotificationPreferencesService, 'get'>;
  now?: () => number;
  reminderOffsetsSeconds?: readonly number[];
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value);
}

function reminderPrefix(pactId: string): string {
  return `deadline-reminder:${encodeSegment(pactId)}:`;
}

function reminderDedupKey(input: {
  pactId: string;
  recipient: string;
  acceptedVersion: number;
  dueAtMs: number;
  offsetSeconds: number;
}): string {
  return `${reminderPrefix(input.pactId)}${encodeSegment(input.recipient)}:v${input.acceptedVersion}:${input.dueAtMs}:${input.offsetSeconds}`;
}

function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  return Number.isFinite(Date.parse(value));
}

function isValidAddress(value: unknown): value is string {
  return typeof value === 'string' && STELLAR_ADDRESS_PATTERN.test(value);
}

function parseReminderPayload(raw: Record<string, unknown>): DeadlineReminderPayload | null {
  const {
    pactId,
    acceptedVersion,
    dueAt,
    recipient,
    recipientRole,
    offsetSeconds,
    scheduledFor,
  } = raw;
  if (
    typeof pactId !== 'string' ||
    pactId.trim().length === 0 ||
    !Number.isSafeInteger(acceptedVersion) ||
    (acceptedVersion as number) < 1 ||
    !isValidIsoTimestamp(dueAt) ||
    !isValidAddress(recipient) ||
    (recipientRole !== 'seller' && recipientRole !== 'buyer') ||
    !Number.isSafeInteger(offsetSeconds) ||
    (offsetSeconds as number) < 0 ||
    !isValidIsoTimestamp(scheduledFor)
  ) {
    return null;
  }
  return {
    pactId,
    acceptedVersion: acceptedVersion as number,
    dueAt: new Date(dueAt).toISOString(),
    recipient,
    recipientRole,
    offsetSeconds: offsetSeconds as number,
    scheduledFor: new Date(scheduledFor).toISOString(),
  };
}

export class DeadlineReminderService {
  private readonly outbox: TransactionalJobOutbox;
  private readonly preferences: Pick<NotificationPreferencesService, 'get'>;
  private readonly now: () => number;
  private readonly offsetsSeconds: readonly number[];
  /** In-process index used to revoke one recipient's pending reminders on opt-out. */
  private readonly recipientPacts = new Map<string, Set<string>>();

  constructor(options: DeadlineReminderServiceOptions) {
    if (!options?.outbox || !options.preferences) {
      throw new DeadlineReminderError(
        'INVALID_CONFIG',
        'DeadlineReminderService requires an outbox and a notification preferences reader.',
      );
    }
    const offsets = options.reminderOffsetsSeconds ?? DEFAULT_REMINDER_OFFSETS_SECONDS;
    if (!Array.isArray(offsets) || offsets.length === 0) {
      throw new DeadlineReminderError(
        'INVALID_CONFIG',
        'reminderOffsetsSeconds must be a non-empty array of non-negative integers.',
      );
    }
    for (const offset of offsets) {
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new DeadlineReminderError(
          'INVALID_CONFIG',
          'reminderOffsetsSeconds must contain only non-negative safe integers.',
        );
      }
    }
    this.outbox = options.outbox;
    this.preferences = options.preferences;
    this.now = options.now ?? Date.now;
    this.offsetsSeconds = [...new Set(offsets)].sort((a, b) => b - a);
  }

  private assertActor(actor: string): string {
    if (typeof actor !== 'string' || actor.trim().length === 0 || actor.length > 200) {
      throw new DeadlineReminderError('UNAUTHORIZED', 'A non-empty actor identifier is required.');
    }
    return actor.trim();
  }

  private assertPactId(pactId: string): string {
    if (typeof pactId !== 'string' || pactId.trim().length === 0 || pactId.length > 200) {
      throw new DeadlineReminderError('INVALID_PACT', 'A non-empty pact id is required.');
    }
    return pactId.trim();
  }

  private assertAddress(address: string): string {
    if (!isValidAddress(address)) {
      throw new DeadlineReminderError(
        'INVALID_ADDRESS',
        'Recipient must be a valid Stellar public address (G...).',
      );
    }
    return address;
  }

  private async readConsent(address: string): Promise<NotificationPreferences> {
    try {
      return await this.preferences.get(address);
    } catch {
      throw new DeadlineReminderError(
        'CONSENT_UNAVAILABLE',
        'Unable to verify reminder consent; refusing to schedule or deliver reminders.',
      );
    }
  }

  private resolveAcceptedDeadline(
    input: ScheduleDeadlineRemindersInput,
  ): { pactId: string; acceptedVersion: number; dueAtMs: number; recipients: Array<{ role: DeadlineReminderRole; address: string }> } {
    this.assertActor(input?.actor);
    if (!input?.pact || !Array.isArray(input.versions)) {
      throw new DeadlineReminderError('INVALID_PACT', 'pact and versions are required.');
    }
    const pactId = this.assertPactId(input.pact.id);
    if (input.pact.status !== 'accepted' && input.pact.status !== 'frozen') {
      throw new DeadlineReminderError(
        'PACT_NOT_ACCEPTED',
        'Deadline reminders can only be scheduled from an accepted pact.',
      );
    }
    if (
      !Number.isSafeInteger(input.pact.acceptedVersion) ||
      (input.pact.acceptedVersion as number) < 1
    ) {
      throw new DeadlineReminderError('INVALID_PACT', 'acceptedVersion must be a positive integer.');
    }
    if (!isValidIsoTimestamp(input.pact.acceptedAt)) {
      throw new DeadlineReminderError('INVALID_PACT', 'acceptedAt must be a valid timestamp.');
    }
    const acceptedVersion = input.pact.acceptedVersion as number;
    const matchingVersions = input.versions.filter((version) => version.version === acceptedVersion);
    if (matchingVersions.length !== 1) {
      throw new DeadlineReminderError(
        matchingVersions.length === 0 ? 'VERSION_NOT_FOUND' : 'AMBIGUOUS_VERSION',
        'The accepted pact version must resolve to exactly one version record.',
      );
    }
    const version = matchingVersions[0];
    if (version.frozen !== true) {
      throw new DeadlineReminderError(
        'VERSION_NOT_FROZEN',
        'Deadline reminders require the accepted version to be frozen.',
      );
    }
    if (version.termsHash !== input.pact.termsHash) {
      throw new DeadlineReminderError(
        'TERMS_HASH_MISMATCH',
        'Accepted version does not match the pact terms hash.',
      );
    }
    if (!isValidIsoTimestamp(version.terms?.dueAt)) {
      throw new DeadlineReminderError(
        'INVALID_DEADLINE',
        'Accepted version dueAt must be a valid timestamp.',
      );
    }
    const dueAtMs = Date.parse(version.terms.dueAt);
    const seller = this.assertAddress(input.pact.seller);
    const buyer = this.assertAddress(input.pact.buyer ?? '');
    if (seller === buyer) {
      throw new DeadlineReminderError('INVALID_PACT', 'Buyer and seller must be distinct addresses.');
    }
    return {
      pactId,
      acceptedVersion,
      dueAtMs,
      recipients: [
        { role: 'seller', address: seller },
        { role: 'buyer', address: buyer },
      ],
    };
  }

  /**
   * Schedules deduplicated reminders for both parties that explicitly opted in.
   * Repeated calls with the same accepted version/deadline deduplicate; no job
   * is scheduled for unconsented or unsubscribed recipients.
   */
  async scheduleForAcceptedPact(
    input: ScheduleDeadlineRemindersInput,
  ): Promise<ScheduleDeadlineRemindersResult> {
    const actor = this.assertActor(input?.actor);
    const { pactId, acceptedVersion, dueAtMs, recipients } = this.resolveAcceptedDeadline(input);
    const dueAt = new Date(dueAtMs).toISOString();
    const nowMs = this.now();
    if (!Number.isFinite(nowMs)) {
      throw new DeadlineReminderError('INVALID_CLOCK', 'Clock returned an invalid timestamp.');
    }

    const skippedRecipients: string[] = [];
    const skippedOffsetsSeconds = new Set<number>();
    const jobs: Array<{
      recipient: string;
      input: {
        tenantId: string;
        jobType: string;
        dedupKey: string;
        payload: Record<string, unknown>;
        scheduledAtMs: number;
        maxAttempts: number;
      };
    }> = [];

    if (dueAtMs <= nowMs) {
      return {
        pactId,
        acceptedVersion,
        dueAt,
        enqueued: [],
        deduplicatedCount: 0,
        skippedRecipients: recipients.map((entry) => entry.address),
        skippedOffsetsSeconds: [...this.offsetsSeconds],
      };
    }

    for (const recipient of recipients) {
      const consent = await this.readConsent(recipient.address);
      if (
        consent.emailReminders !== true ||
        consent.unsubscribedAt !== null ||
        consent.address !== recipient.address
      ) {
        skippedRecipients.push(recipient.address);
        continue;
      }

      for (const offsetSeconds of this.offsetsSeconds) {
        const scheduledAtMs = dueAtMs - offsetSeconds * 1000;
        if (scheduledAtMs <= nowMs) {
          skippedOffsetsSeconds.add(offsetSeconds);
          continue;
        }
        const payload: DeadlineReminderPayload = {
          pactId,
          acceptedVersion,
          dueAt,
          recipient: recipient.address,
          recipientRole: recipient.role,
          offsetSeconds,
          scheduledFor: new Date(scheduledAtMs).toISOString(),
        };
        jobs.push({
          recipient: recipient.address,
          input: {
            tenantId: pactId,
            jobType: DEADLINE_REMINDER_JOB_TYPE,
            dedupKey: reminderDedupKey({
              pactId,
              recipient: recipient.address,
              acceptedVersion,
              dueAtMs,
              offsetSeconds,
            }),
            payload: payload as unknown as Record<string, unknown>,
            scheduledAtMs,
            maxAttempts: 5,
          },
        });
      }
    }

    if (jobs.length === 0) {
      return {
        pactId,
        acceptedVersion,
        dueAt,
        enqueued: [],
        deduplicatedCount: 0,
        skippedRecipients,
        skippedOffsetsSeconds: [...skippedOffsetsSeconds].sort((a, b) => b - a),
      };
    }

    const committed = await this.outbox.commitWithOutbox(
      () => ({ pactId, acceptedVersion }),
      jobs.map((job) => job.input),
      actor,
    );
    for (const job of jobs) {
      let pactIds = this.recipientPacts.get(job.recipient);
      if (!pactIds) {
        pactIds = new Set();
        this.recipientPacts.set(job.recipient, pactIds);
      }
      pactIds.add(pactId);
    }

    return {
      pactId,
      acceptedVersion,
      dueAt,
      enqueued: committed.enqueued,
      deduplicatedCount: committed.deduplicatedCount,
      skippedRecipients,
      skippedOffsetsSeconds: [...skippedOffsetsSeconds].sort((a, b) => b - a),
    };
  }

  /** Cancels every non-terminal reminder job for a pact; completed jobs are never rewritten. */
  private cancelPactReminders(
    pactId: string,
    reason: DeadlineReminderCancellationReason,
    actor: string,
  ): OutboxJobRecord[] {
    const normalizedActor = this.assertActor(actor);
    const normalizedPactId = this.assertPactId(pactId);
    if (!REMINDER_CANCELLATION_REASONS.has(reason)) {
      throw new DeadlineReminderError('INVALID_REASON', 'Unsupported reminder cancellation reason.');
    }
    const principal: OutboxPrincipal = {
      actorId: normalizedActor,
      tenantId: normalizedPactId,
      role: 'tenant_admin',
    };
    const cancelled = this.outbox.cancelJobsByDedupPrefix(
      principal,
      normalizedPactId,
      reminderPrefix(normalizedPactId),
      reason,
    );
    for (const job of cancelled) {
      const recipient = job.payload?.recipient;
      if (typeof recipient === 'string') {
        const pactIds = this.recipientPacts.get(recipient);
        pactIds?.delete(normalizedPactId);
        if (pactIds && pactIds.size === 0) this.recipientPacts.delete(recipient);
      }
    }
    return cancelled;
  }

  /** Cancels all obsolete reminders for a settled pact. Idempotent. */
  cancelForSettlement(input: CancelDeadlineRemindersInput): OutboxJobRecord[] {
    return this.cancelPactReminders(input?.pactId, 'settlement', input?.actor);
  }

  /** Cancels all obsolete reminders when a pact deadline/version is revised. */
  cancelForRevision(input: CancelDeadlineRemindersInput): OutboxJobRecord[] {
    return this.cancelPactReminders(input?.pactId, 'revision', input?.actor);
  }

  /**
   * Cancels a recipient's pending reminders after their email-reminder consent
   * has been revoked. Fails closed if consent is still active.
   */
  async cancelForOptOut(input: CancelOptOutInput): Promise<OutboxJobRecord[]> {
    const actor = this.assertActor(input?.actor);
    const address = this.assertAddress(input?.address);
    const consent = await this.readConsent(address);
    if (consent.emailReminders === true) {
      throw new DeadlineReminderError(
        'CONSENT_STILL_ACTIVE',
        'Reminder consent is still enabled; persist opt-out before cancelling reminders.',
      );
    }
    const pactIds = [...(this.recipientPacts.get(address) ?? [])];
    const cancelled: OutboxJobRecord[] = [];
    for (const pactId of pactIds) {
      const principal: OutboxPrincipal = {
        actorId: actor,
        tenantId: pactId,
        role: 'tenant_admin',
      };
      const removed = this.outbox.cancelJobsByDedupPrefix(
        principal,
        pactId,
        `${reminderPrefix(pactId)}${encodeSegment(address)}:`,
        'opt_out',
      );
      cancelled.push(...removed);
    }
    this.recipientPacts.delete(address);
    return cancelled;
  }

  /**
   * Claims due reminder jobs, re-verifies consent, cancels opted-out jobs,
   * sends consented reminders, and records retries/dead-letters with redaction.
   */
  async processDueReminders(
    workerId: string,
    send: (reminder: DeadlineReminderPayload) => Promise<void> | void,
    options: ProcessDueRemindersOptions = {},
  ): Promise<ProcessDueRemindersResult> {
    if (typeof workerId !== 'string' || workerId.trim().length === 0) {
      throw new DeadlineReminderError('INVALID_WORKER', 'workerId is required.');
    }
    if (typeof send !== 'function') {
      throw new DeadlineReminderError('INVALID_CONFIG', 'A reminder send function is required.');
    }
    const leaseDurationMs = options.leaseDurationMs ?? 30_000;
    const limit = options.limit ?? 10;
    const baseDelayMs = options.baseDelayMs ?? 1_000;
    for (const [name, value] of [
      ['leaseDurationMs', leaseDurationMs],
      ['limit', limit],
      ['baseDelayMs', baseDelayMs],
    ] as const) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new DeadlineReminderError('INVALID_CONFIG', `${name} must be a positive integer.`);
      }
    }

    const jobs = this.outbox.claimDueJobs(workerId, leaseDurationMs, limit, {
      jobType: DEADLINE_REMINDER_JOB_TYPE,
    });
    const result: ProcessDueRemindersResult = {
      claimed: jobs.length,
      sent: [],
      cancelled: [],
      failed: [],
    };

    for (const job of jobs) {
      const leaseToken = job.leaseToken;
      if (!leaseToken) {
        // Defensive: claimed jobs always carry a fencing lease token.
        continue;
      }
      const payload = parseReminderPayload(job.payload);
      if (!payload || payload.pactId !== job.tenantId) {
        result.failed.push(
          this.outbox.failJob(
            job.id,
            leaseToken,
            workerId,
            'Malformed deadline reminder payload.',
            baseDelayMs,
          ),
        );
        continue;
      }

      let consent: NotificationPreferences;
      try {
        consent = await this.preferences.get(payload.recipient);
      } catch {
        result.failed.push(
          this.outbox.failJob(
            job.id,
            leaseToken,
            workerId,
            'Reminder consent check failed.',
            baseDelayMs,
          ),
        );
        continue;
      }
      if (consent.address !== payload.recipient) {
        result.failed.push(
          this.outbox.failJob(
            job.id,
            leaseToken,
            workerId,
            'Reminder consent record address mismatch.',
            baseDelayMs,
          ),
        );
        continue;
      }
      if (consent.emailReminders !== true || consent.unsubscribedAt !== null) {
        result.cancelled.push(
          this.outbox.cancelJob(job.id, workerId, 'opt_out', leaseToken),
        );
        continue;
      }

      try {
        await send(payload);
        result.sent.push(this.outbox.completeJob(job.id, leaseToken, workerId));
      } catch (error) {
        const message =
          error instanceof Error && error.message ? error.message : 'Reminder delivery failed.';
        result.failed.push(
          this.outbox.failJob(job.id, leaseToken, workerId, message, baseDelayMs),
        );
      }
    }

    return result;
  }
}

