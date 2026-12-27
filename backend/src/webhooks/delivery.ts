/**
 * Webhook delivery with signing, bounded retries and dead letters
 * (Pactum #438 / PACT-086).
 *
 * Delivery rides on the durable transactional outbox (PACT-076) rather than an
 * in-process array, so an event that was committed with a pact state change is
 * still delivered after a restart, a retry never repeats an event (dedup key is
 * `subscriptionId:eventId`), and a lease token fences a worker that lost its turn.
 *
 * What this module adds on top of the outbox:
 * - destination validation before every attempt (https only, no loopback,
 *   no link-local or private addresses, no credentials in the URL), so a
 *   tenant-supplied URL cannot turn the platform into an SSRF probe;
 * - a signed envelope per attempt (`Pactum-Signature`) with the event id and
 *   delivery id repeated in headers;
 * - a bounded retry policy: transient failures (timeouts, 429, 5xx) back off
 *   exponentially up to `maxAttempts`, permanent rejections (4xx other than
 *   408/425/429) are retired immediately instead of hammering a receiver;
 * - a per-tenant delivery history that never stores the secret and never keeps
 *   the query string;
 * - dead-letter replay that preserves the original event id, so a receiver that
 *   already saw the event can deduplicate it.
 */

import {
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  WEBHOOK_DELIVERY_ID_HEADER,
  WEBHOOK_EVENT_ID_HEADER,
  WEBHOOK_EVENT_VERSION,
  WEBHOOK_SIGNATURE_HEADER,
  buildSignatureHeader,
  generateWebhookSecret,
  redactWebhookUrl,
} from './signing';
import {
  TransactionalJobOutbox,
  computeOutboxBackoffMs,
  redactOutboxDiagnostics,
  type OutboxJobRecord,
  type OutboxPrincipal,
} from '../jobs/outbox';
import { randomBytes } from 'node:crypto';

export const WEBHOOK_JOB_TYPE = 'webhook.delivery';
export const DEFAULT_WEBHOOK_MAX_ATTEMPTS = 8;
export const DEFAULT_WEBHOOK_LEASE_MS = 30_000;
export const DEFAULT_WEBHOOK_TIMEOUT_MS = 10_000;

const ALLOWED_PORTS = [443, 8443];
const BLOCKED_HOSTNAMES = [
  'localhost',
  'metadata.google.internal',
  'metadata',
  'instance-data',
];
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan'];

export class WebhookDestinationError extends Error {
  constructor(
    public readonly code:
      | 'INVALID_URL'
      | 'INSECURE_SCHEME'
      | 'EMBEDDED_CREDENTIALS'
      | 'BLOCKED_HOST'
      | 'BLOCKED_ADDRESS'
      | 'DISALLOWED_PORT',
    message: string,
  ) {
    super(message);
    this.name = 'WebhookDestinationError';
  }
}

/** True for any IPv4/IPv6 literal that must never receive a delivery. */
export function isBlockedAddress(address: string): boolean {
  const value = address.trim().toLowerCase().replace(/^\[|\]$/g, '');

  if (value.includes(':')) {
    if (value === '::' || value === '::1') return true;
    if (value.startsWith('::ffff:')) return isBlockedAddress(value.slice('::ffff:'.length));
    const firstGroup = value.split(':')[0] ?? '';
    const first = firstGroup.length === 0 ? 0 : Number.parseInt(firstGroup, 16);
    if (Number.isNaN(first)) return true;
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (value.startsWith('64:ff9b::')) return true; // NAT64
    return false;
  }

  const parts = value.split('.');
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  if (octets.some((octet) => Number.isNaN(octet) || octet > 255)) return true;
  const [a, b] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 192 && b === 0) return true; // 192.0.0/24 + documentation
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51) return true; // documentation
  if (a === 203 && b === 0) return true; // documentation
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

export interface WebhookDestinationPolicy {
  /** Only for local tests talking to a loopback transport. Never enable in production. */
  allowInsecureLoopback?: boolean;
  allowedPorts?: readonly number[];
  /**
   * Optional resolver used to reject names that point at a private address.
   * Passing it makes the guard resolution-aware; without it the check is
   * hostname/port only and the HTTP client must still pin its own egress rules.
   */
  resolve?: (hostname: string) => Promise<string[]>;
}

/** Validate a tenant-supplied destination. Throws `WebhookDestinationError`. */
export async function validateWebhookDestination(
  rawUrl: string,
  policy: WebhookDestinationPolicy = {},
): Promise<URL> {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0 || rawUrl.length > 2048) {
    throw new WebhookDestinationError('INVALID_URL', 'webhook url is missing or too long');
  }
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new WebhookDestinationError('INVALID_URL', 'webhook url is not a valid absolute url');
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';

  if (url.protocol !== 'https:') {
    if (!(policy.allowInsecureLoopback === true && url.protocol === 'http:' && loopback)) {
      throw new WebhookDestinationError('INSECURE_SCHEME', 'webhook url must use https');
    }
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new WebhookDestinationError(
      'EMBEDDED_CREDENTIALS',
      'webhook url must not embed credentials',
    );
  }
  if (hostname.length === 0 || hostname.includes('*') || hostname.startsWith('.')) {
    throw new WebhookDestinationError('BLOCKED_HOST', 'webhook host is not a concrete hostname');
  }
  if (hostname.length > 253) {
    throw new WebhookDestinationError('INVALID_URL', 'webhook host is too long');
  }
  const bareHost = hostname.replace(/^\[|\]$/g, '');
  const labels = bareHost.split('.');
  if (bareHost.includes(':') ? false : labels.some((label) => label.length === 0 || label.length > 63 || !/^[a-z0-9_-]+$/i.test(label))) {
    throw new WebhookDestinationError('INVALID_URL', 'webhook host has an invalid dns label');
  }

  const ports = policy.allowedPorts ?? ALLOWED_PORTS;
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
  if (!ports.includes(port)) {
    throw new WebhookDestinationError('DISALLOWED_PORT', `webhook port ${port} is not allowed`);
  }

  if (!(policy.allowInsecureLoopback === true && loopback)) {
    if (BLOCKED_HOSTNAMES.includes(hostname)) {
      throw new WebhookDestinationError('BLOCKED_HOST', 'webhook host is not routable');
    }
    if (BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
      throw new WebhookDestinationError('BLOCKED_HOST', 'webhook host is not routable');
    }
    if (isBlockedAddress(hostname)) {
      throw new WebhookDestinationError('BLOCKED_ADDRESS', 'webhook host resolves to a reserved address');
    }
    if (policy.resolve && !isBlockedAddress(hostname)) {
      let resolved: string[];
      try {
        resolved = await policy.resolve(hostname);
      } catch {
        throw new WebhookDestinationError('BLOCKED_HOST', 'webhook host could not be resolved');
      }
      if (resolved.length === 0) {
        throw new WebhookDestinationError('BLOCKED_HOST', 'webhook host could not be resolved');
      }
      if (resolved.some((address) => isBlockedAddress(address))) {
        throw new WebhookDestinationError(
          'BLOCKED_ADDRESS',
          'webhook host resolves to a reserved address',
        );
      }
    }
  }

  return url;
}

export type WebhookEventType =
  | 'pact.accepted'
  | 'pact.funded'
  | 'pact.delivery_submitted'
  | 'pact.payment_released'
  | 'pact.payment_refunded'
  | 'pact.payment_partially_resolved'
  | 'pact.dispute_opened'
  | 'pact.dispute_resolved';

export interface WebhookEventEnvelope {
  id: string;
  version: typeof WEBHOOK_EVENT_VERSION;
  type: WebhookEventType;
  createdAt: string;
  data: Record<string, unknown>;
}

export interface WebhookSubscription {
  id: string;
  tenantId: string;
  url: string;
  secret: string;
  /** Accepted during rotation so a verified receiver never goes unsigned. */
  previousSecrets?: readonly string[];
  active?: boolean;
}

export interface WebhookTransportRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface WebhookTransportResponse {
  statusCode: number;
  error?: string;
}

export type WebhookTransport = (
  request: WebhookTransportRequest,
) => Promise<WebhookTransportResponse>;

export type WebhookDeliveryOutcome = 'delivered' | 'retry_scheduled' | 'dead_letter';

export interface WebhookDeliveryRecord {
  deliveryId: string;
  tenantId: string;
  subscriptionId: string;
  jobId: string;
  eventId: string;
  eventType: WebhookEventType;
  attempt: number;
  outcome: WebhookDeliveryOutcome;
  statusCode: number | null;
  error: string | null;
  url: string;
  signatureTimestamp: number;
  occurredAt: string;
}

export interface WebhookDeliveryHistoryStore {
  record(entry: WebhookDeliveryRecord): Promise<void> | void;
  list(
    tenantId: string,
    filter?: { eventId?: string; subscriptionId?: string },
  ): Promise<WebhookDeliveryRecord[]> | WebhookDeliveryRecord[];
}

export class InMemoryWebhookDeliveryHistory implements WebhookDeliveryHistoryStore {
  private readonly entries: WebhookDeliveryRecord[] = [];

  record(entry: WebhookDeliveryRecord): void {
    this.entries.push({ ...entry });
  }

  list(
    tenantId: string,
    filter: { eventId?: string; subscriptionId?: string } = {},
  ): WebhookDeliveryRecord[] {
    return this.entries.filter(
      (entry) =>
        entry.tenantId === tenantId &&
        (filter.eventId ? entry.eventId === filter.eventId : true) &&
        (filter.subscriptionId ? entry.subscriptionId === filter.subscriptionId : true),
    );
  }
}

export class WebhookDeliveryAuthError extends Error {
  readonly code = 'WEBHOOK_FORBIDDEN';
  constructor(message = 'Cross-tenant webhook access denied.') {
    super(message);
    this.name = 'WebhookDeliveryAuthError';
  }
}

/** 2xx delivered, 408/425/429 and 5xx retryable, other 4xx permanent. */
export function classifyWebhookResponse(statusCode: number): 'delivered' | 'retryable' | 'permanent' {
  if (statusCode >= 200 && statusCode < 300) return 'delivered';
  if (statusCode === 408 || statusCode === 425 || statusCode === 429) return 'retryable';
  if (statusCode >= 500 && statusCode < 600) return 'retryable';
  if (statusCode >= 400 && statusCode < 500) return 'permanent';
  return 'retryable';
}

export interface WebhookDeliveryServiceOptions {
  outbox: TransactionalJobOutbox;
  resolveSubscription: (subscriptionId: string) => Promise<WebhookSubscription | null> | WebhookSubscription | null;
  transport: WebhookTransport;
  history?: WebhookDeliveryHistoryStore;
  now?: () => number;
  maxAttempts?: number;
  baseDelayMs?: number;
  leaseDurationMs?: number;
  timeoutMs?: number;
  destinationPolicy?: WebhookDestinationPolicy;
  generateEventId?: () => string;
}

export interface DeliverDueResult {
  jobId: string;
  eventId: string | null;
  attempt: number;
  outcome: WebhookDeliveryOutcome | 'skipped';
  statusCode: number | null;
  error: string | null;
}

/**
 * Signed, retried webhook delivery. One instance per process; workers are
 * identified by `workerId` so fenced leases stay per-worker.
 */
export class WebhookDeliveryService {
  private readonly outbox: TransactionalJobOutbox;
  private readonly resolveSubscription: WebhookDeliveryServiceOptions['resolveSubscription'];
  private readonly transport: WebhookTransport;
  private readonly history: WebhookDeliveryHistoryStore;
  private readonly now: () => number;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly leaseDurationMs: number;
  private readonly timeoutMs: number;
  private readonly destinationPolicy: WebhookDestinationPolicy;
  private readonly generateEventId: () => string;

  constructor(options: WebhookDeliveryServiceOptions) {
    this.outbox = options.outbox;
    this.resolveSubscription = options.resolveSubscription;
    this.transport = options.transport;
    this.history = options.history ?? new InMemoryWebhookDeliveryHistory();
    this.now = options.now ?? Date.now;
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_WEBHOOK_MAX_ATTEMPTS);
    this.baseDelayMs = Math.max(1, options.baseDelayMs ?? 2_000);
    this.leaseDurationMs = Math.max(1_000, options.leaseDurationMs ?? DEFAULT_WEBHOOK_LEASE_MS);
    this.timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS);
    this.destinationPolicy = options.destinationPolicy ?? {};
    this.generateEventId = options.generateEventId ?? (() => `evt_${randomBytes(12).toString('hex')}`);
  }

  /**
   * Commit an event for a subscription. Destination and secret are validated
   * here so a bad subscription never reaches a delivery attempt. Enqueuing is
   * idempotent per subscription + event id.
   */
  async enqueuePactEvent(input: {
    tenantId: string;
    subscriptionId: string;
    type: WebhookEventType;
    data: Record<string, unknown>;
    eventId?: string;
    /** Domain write performed in the same transaction as the outbox insert. */
    write?: () => Promise<void> | void;
  }): Promise<{ event: WebhookEventEnvelope; job: OutboxJobRecord; deduplicated: boolean }> {
    const subscription = await this.resolveSubscription(input.subscriptionId);
    if (!subscription || subscription.tenantId !== input.tenantId) {
      throw new WebhookDeliveryAuthError('webhook subscription not found for this tenant');
    }
    if (subscription.active === false) {
      throw new WebhookDestinationError('INVALID_URL', 'webhook subscription is not active');
    }
    await validateWebhookDestination(subscription.url, this.destinationPolicy);

    const event: WebhookEventEnvelope = {
      id: input.eventId ?? this.generateEventId(),
      version: WEBHOOK_EVENT_VERSION,
      type: input.type,
      createdAt: new Date(this.now()).toISOString(),
      data: input.data,
    };

    const { enqueued, deduplicatedCount } = await this.outbox.commitWithOutbox(
      async () => {
        if (input.write) await input.write();
      },
      [
        {
          tenantId: input.tenantId,
          jobType: WEBHOOK_JOB_TYPE,
          dedupKey: `${input.subscriptionId}:${event.id}`,
          payload: {
            subscriptionId: input.subscriptionId,
            eventId: event.id,
            eventType: event.type,
            envelope: event,
          },
          maxAttempts: this.maxAttempts,
        },
      ],
      'webhook-dispatcher',
    );

    const job = enqueued[0];
    if (!job) throw new Error('webhook event was not enqueued');
    return { event, job, deduplicated: deduplicatedCount > 0 };
  }

  /** Claim due jobs and attempt delivery for each. Returns one row per attempt. */
  async deliverDue(workerId: string, limit = 10): Promise<DeliverDueResult[]> {
    const claimed = this.outbox.claimDueJobs(workerId, this.leaseDurationMs, limit);
    const results: DeliverDueResult[] = [];

    for (const job of claimed) {
      const subscriptionId = typeof job.payload.subscriptionId === 'string' ? job.payload.subscriptionId : null;
      const eventId = typeof job.payload.eventId === 'string' ? job.payload.eventId : null;
      const eventType = job.payload.eventType as WebhookEventType | undefined;
      const envelope = job.payload.envelope as WebhookEventEnvelope | undefined;

      if (!subscriptionId || !eventId || !envelope || !eventType) {
        const record = this.outbox.failJob(
          job.id,
          job.leaseToken!,
          workerId,
          'webhook job payload is malformed',
          this.baseDelayMs,
        );
        results.push({
          jobId: job.id,
          eventId,
          attempt: record.attempts,
          outcome: record.status === 'dead_letter' ? 'dead_letter' : 'retry_scheduled',
          statusCode: null,
          error: 'webhook job payload is malformed',
        });
        continue;
      }

      const subscription = await this.resolveSubscription(subscriptionId);
      if (!subscription || subscription.tenantId !== job.tenantId) {
        // The endpoint is gone: retrying cannot help, so the job is retired.
        await this.retire(job, workerId, subscriptionId, eventId, eventType, 'subscription removed', null, 0);
        results.push({
          jobId: job.id,
          eventId,
          attempt: job.attempts,
          outcome: 'dead_letter',
          statusCode: null,
          error: 'subscription removed',
        });
        continue;
      }

      const deliveryId = `whd_${randomBytes(10).toString('hex')}`;
      let url: URL;
      try {
        url = await validateWebhookDestination(subscription.url, this.destinationPolicy);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'invalid destination';
        await this.retire(job, workerId, subscriptionId, eventId, eventType, message, null, 0);
        results.push({
          jobId: job.id,
          eventId,
          attempt: job.attempts,
          outcome: 'dead_letter',
          statusCode: null,
          error: message,
        });
        continue;
      }

      const body = JSON.stringify(envelope);
      const timestampSeconds = Math.floor(this.now() / 1000);
      const signature = buildSignatureHeader({
        secret: subscription.secret,
        previousSecrets: subscription.previousSecrets,
        timestampSeconds,
        body,
      });

      let statusCode: number | null = null;
      let failure: string | null = null;
      let classification: 'delivered' | 'retryable' | 'permanent' = 'retryable';

      try {
        const response = await this.transport({
          url: url.toString(),
          headers: {
            'content-type': 'application/json',
            'user-agent': 'Pactum-Webhooks/1',
            [WEBHOOK_SIGNATURE_HEADER]: signature,
            [WEBHOOK_EVENT_ID_HEADER]: eventId,
            [WEBHOOK_DELIVERY_ID_HEADER]: deliveryId,
          },
          body,
          timeoutMs: this.timeoutMs,
        });
        statusCode = response.statusCode;
        classification = classifyWebhookResponse(response.statusCode);
        if (classification !== 'delivered') {
          failure = response.error ?? `receiver answered ${response.statusCode}`;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'transport failure';
        failure = message;
        classification = 'retryable';
      }

      const safeError = failure === null ? null : String(redactOutboxDiagnostics(failure)).slice(0, 300);
      const redactedUrl = redactWebhookUrl(url.toString());

      if (classification === 'delivered') {
        this.outbox.completeJob(job.id, job.leaseToken!, workerId);
        await this.history.record({
          deliveryId,
          tenantId: job.tenantId,
          subscriptionId,
          jobId: job.id,
          eventId,
          eventType,
          attempt: job.attempts,
          outcome: 'delivered',
          statusCode,
          error: null,
          url: redactedUrl,
          signatureTimestamp: timestampSeconds,
          occurredAt: new Date(this.now()).toISOString(),
        });
        results.push({
          jobId: job.id,
          eventId,
          attempt: job.attempts,
          outcome: 'delivered',
          statusCode,
          error: null,
        });
        continue;
      }

      if (classification === 'permanent') {
        await this.retire(job, workerId, subscriptionId, eventId, eventType, safeError ?? 'receiver rejected the delivery', statusCode, job.attempts, {
          deliveryId,
          redactedUrl,
          signatureTimestamp: timestampSeconds,
        });
        results.push({
          jobId: job.id,
          eventId,
          attempt: job.attempts,
          outcome: 'dead_letter',
          statusCode,
          error: safeError,
        });
        continue;
      }

      const record = this.outbox.failJob(job.id, job.leaseToken!, workerId, safeError ?? 'delivery failed', this.baseDelayMs);
      const outcome: WebhookDeliveryOutcome = record.status === 'dead_letter' ? 'dead_letter' : 'retry_scheduled';
      await this.history.record({
        deliveryId,
        tenantId: job.tenantId,
        subscriptionId,
        jobId: job.id,
        eventId,
        eventType,
        attempt: record.attempts,
        outcome,
        statusCode,
        error: safeError,
        url: redactedUrl,
        signatureTimestamp: timestampSeconds,
        occurredAt: new Date(this.now()).toISOString(),
      });
      results.push({
        jobId: job.id,
        eventId,
        attempt: record.attempts,
        outcome,
        statusCode,
        error: safeError,
      });
    }

    return results;
  }

  /** Next retry delay the outbox will use for an attempt count, in milliseconds. */
  retryDelayMs(attempt: number): number {
    return computeOutboxBackoffMs(attempt, this.baseDelayMs);
  }

  deliveriesFor(
    principal: OutboxPrincipal,
    tenantId: string,
    filter: { eventId?: string; subscriptionId?: string } = {},
  ): Promise<WebhookDeliveryRecord[]> | WebhookDeliveryRecord[] {
    if (principal.role !== 'operator' && principal.tenantId !== tenantId) {
      throw new WebhookDeliveryAuthError();
    }
    return this.history.list(tenantId, filter);
  }

  /** Re-queue a dead-lettered delivery, keeping the original event id. */
  replayDeadLetter(principal: OutboxPrincipal, jobId: string): OutboxJobRecord {
    return this.outbox.replayDeadLetter(principal, jobId);
  }

  deadLettersFor(principal: OutboxPrincipal, tenantId: string) {
    return this.outbox.inspectDeadLetter(principal, tenantId);
  }

  private async retire(
    job: OutboxJobRecord,
    workerId: string,
    subscriptionId: string,
    eventId: string,
    eventType: WebhookEventType,
    reason: string,
    statusCode: number | null,
    attempt: number,
    detail: { deliveryId?: string; redactedUrl?: string; signatureTimestamp?: number } = {},
  ): Promise<void> {
    // A permanent rejection is a completed decision, not a failure: completing
    // the job stops the retry loop while the delivery history keeps the receipt.
    this.outbox.completeJob(job.id, job.leaseToken!, workerId);
    await this.history.record({
      deliveryId: detail.deliveryId ?? `whd_${randomBytes(10).toString('hex')}`,
      tenantId: job.tenantId,
      subscriptionId,
      jobId: job.id,
      eventId,
      eventType,
      attempt,
      outcome: 'dead_letter',
      statusCode,
      error: String(redactOutboxDiagnostics(reason)).slice(0, 300),
      url: detail.redactedUrl ?? '',
      signatureTimestamp: detail.signatureTimestamp ?? Math.floor(this.now() / 1000),
      occurredAt: new Date(this.now()).toISOString(),
    });
  }
}

export { generateWebhookSecret, DEFAULT_WEBHOOK_TOLERANCE_SECONDS };
