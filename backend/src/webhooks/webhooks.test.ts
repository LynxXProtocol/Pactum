import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  WEBHOOK_DELIVERY_ID_HEADER,
  WEBHOOK_EVENT_ID_HEADER,
  WEBHOOK_EVENT_VERSION,
  WEBHOOK_SIGNATURE_HEADER,
  WebhookDeliveryAuthError,
  WebhookDeliveryService,
  WebhookDestinationError,
  buildSignatureHeader,
  classifyWebhookResponse,
  generateWebhookSecret,
  isBlockedAddress,
  parseSignatureHeader,
  redactWebhookUrl,
  validateWebhookDestination,
  verifyWebhookSignature,
  type WebhookSubscription,
  type WebhookTransportRequest,
} from './index';
import { TransactionalJobOutbox, computeOutboxBackoffMs } from '../jobs/outbox';

const SECRET = 'whsec_' + 'a'.repeat(43);
const TENANT = 'tenant-433';
const SUBSCRIPTION_ID = 'sub_1';

function subscription(overrides: Partial<WebhookSubscription> = {}): WebhookSubscription {
  return {
    id: SUBSCRIPTION_ID,
    tenantId: TENANT,
    url: 'https://partner.example.com/hooks/pactum',
    secret: SECRET,
    active: true,
    ...overrides,
  };
}

test('a signed delivery verifies, and any change to body or timestamp breaks it', () => {
  const body = JSON.stringify({ hello: 'world' });
  const header = buildSignatureHeader({ secret: SECRET, timestampSeconds: 1_700_000_000, body });

  assert.match(header, /^t=1700000000,v1=[a-f0-9]{64}$/);
  assert.deepEqual(verifyWebhookSignature({
    header,
    body,
    secrets: [SECRET],
    nowSeconds: 1_700_000_010,
  }), { valid: true, timestampSeconds: 1_700_000_000, failure: null });

  // Tampered body.
  assert.equal(
    verifyWebhookSignature({ header, body: body.replace('world', 'evil'), secrets: [SECRET], nowSeconds: 1_700_000_010 }).failure,
    'SIGNATURE_MISMATCH',
  );
  // Tampered timestamp inside the header.
  const retimestamped = header.replace('t=1700000000', 't=1700000100');
  assert.equal(
    verifyWebhookSignature({ header: retimestamped, body, secrets: [SECRET], nowSeconds: 1_700_000_100 }).failure,
    'SIGNATURE_MISMATCH',
  );
  // Wrong secret.
  assert.equal(
    verifyWebhookSignature({ header, body, secrets: ['whsec_' + 'b'.repeat(43)], nowSeconds: 1_700_000_010 }).failure,
    'SIGNATURE_MISMATCH',
  );
  // Replay outside the tolerance window, in both directions.
  assert.equal(
    verifyWebhookSignature({ header, body, secrets: [SECRET], nowSeconds: 1_700_000_000 + 301 }).failure,
    'STALE_TIMESTAMP',
  );
  assert.equal(
    verifyWebhookSignature({ header, body, secrets: [SECRET], nowSeconds: 1_700_000_000 - 301 }).failure,
    'STALE_TIMESTAMP',
  );
  assert.equal(verifyWebhookSignature({ header: null, body, secrets: [SECRET] }).failure, 'MISSING_HEADER');
  assert.equal(verifyWebhookSignature({ header: 'v1=deadbeef', body, secrets: [SECRET] }).failure, 'MALFORMED_HEADER');
});

test('secret rotation emits both signatures and either one verifies', () => {
  const previous = 'whsec_' + 'c'.repeat(43);
  const header = buildSignatureHeader({
    secret: SECRET,
    previousSecrets: [previous],
    timestampSeconds: 1_700_000_000,
    body: '{}',
  });
  const parsed = parseSignatureHeader(header);
  assert.equal(parsed.signatures.length, 2);
  assert.equal(verifyWebhookSignature({ header, body: '{}', secrets: [SECRET], nowSeconds: 1_700_000_000 }).valid, true);
  assert.equal(verifyWebhookSignature({ header, body: '{}', secrets: [previous], nowSeconds: 1_700_000_000 }).valid, true);
});

test('secrets are validated and generated with enough entropy', () => {
  const generated = generateWebhookSecret();
  assert.equal(generated.startsWith('whsec_'), true);
  assert.ok(generated.length >= 32);
  assert.notEqual(generated, generateWebhookSecret());
  assert.throws(() => buildSignatureHeader({ secret: 'short', timestampSeconds: 1, body: '{}' }));
  assert.throws(() => buildSignatureHeader({ secret: 'changeme-changeme-changeme-changeme', timestampSeconds: 1, body: '{}' }));
});

test('destinations that could reach private infrastructure are refused', async () => {
  const ok = await validateWebhookDestination('https://partner.example.com/hooks/pactum');
  assert.equal(ok.hostname, 'partner.example.com');

  const reject = async (url: string, code: string) => {
    await assert.rejects(
      () => validateWebhookDestination(url),
      (error: unknown) => error instanceof WebhookDestinationError && error.code === code,
      `expected ${url} to be rejected with ${code}`,
    );
  };

  await reject('http://partner.example.com/hooks', 'INSECURE_SCHEME');
  await reject('https://user:pass@partner.example.com/hooks', 'EMBEDDED_CREDENTIALS');
  await reject('https://localhost/hooks', 'BLOCKED_HOST');
  await reject('https://127.0.0.1/hooks', 'BLOCKED_ADDRESS');
  await reject('https://169.254.169.254/latest/meta-data', 'BLOCKED_ADDRESS');
  await reject('https://10.1.2.3/hooks', 'BLOCKED_ADDRESS');
  await reject('https://192.168.0.5/hooks', 'BLOCKED_ADDRESS');
  await reject('https://[::1]/hooks', 'BLOCKED_ADDRESS');
  await reject('https://metadata.google.internal/computeMetadata/v1/', 'BLOCKED_HOST');
  await reject('https://partner.example.com:8080/hooks', 'DISALLOWED_PORT');
  await reject('https://*.example.com/hooks', 'BLOCKED_HOST');
  await reject('not a url', 'INVALID_URL');
  await reject(`https://${'a'.repeat(2000)}.com/hooks`, 'INVALID_URL');

  // A public name that resolves to a private address is caught when a resolver is supplied.
  await assert.rejects(
    () => validateWebhookDestination('https://rebind.example.com/hooks', {
      resolve: async () => ['10.0.0.7'],
    }),
    (error: unknown) => error instanceof WebhookDestinationError && error.code === 'BLOCKED_ADDRESS',
  );
  await assert.rejects(
    () => validateWebhookDestination('https://nxdomain.example.com/hooks', {
      resolve: async () => {
        throw new Error('ENOTFOUND');
      },
    }),
    (error: unknown) => error instanceof WebhookDestinationError && error.code === 'BLOCKED_HOST',
  );

  // Loopback is only reachable when a test opts in explicitly.
  const loopback = await validateWebhookDestination('http://127.0.0.1:8080/hooks', {
    allowInsecureLoopback: true,
    allowedPorts: [8080],
  });
  assert.equal(loopback.port, '8080');

  assert.equal(isBlockedAddress('100.64.1.1'), true);
  assert.equal(isBlockedAddress('8.8.8.8'), false);
  assert.equal(isBlockedAddress('fd00::1'), true);
  assert.equal(isBlockedAddress('2606:4700::1111'), false);
});

test('delivery history urls drop credentials and the query token', () => {
  assert.equal(redactWebhookUrl('https://partner.example.com/hooks?token=secret'), 'https://partner.example.com/hooks');
  assert.equal(redactWebhookUrl('nope'), '[invalid-url]');
});

test('response classification separates retryable from permanent', () => {
  assert.equal(classifyWebhookResponse(204), 'delivered');
  assert.equal(classifyWebhookResponse(429), 'retryable');
  assert.equal(classifyWebhookResponse(408), 'retryable');
  assert.equal(classifyWebhookResponse(503), 'retryable');
  assert.equal(classifyWebhookResponse(400), 'permanent');
  assert.equal(classifyWebhookResponse(410), 'permanent');
  assert.equal(classifyWebhookResponse(401), 'permanent');
});

function harness(options: {
  responses?: Array<number | { throws: string }>;
  subscription?: WebhookSubscription | null;
} = {}) {
  const clock = { nowMs: 1_700_000_000_000 };
  const outbox = new TransactionalJobOutbox({ now: () => clock.nowMs });
  const requests: WebhookTransportRequest[] = [];
  const responses = options.responses ? [...options.responses] : [200];
  const transport = async (request: WebhookTransportRequest) => {
    requests.push(request);
    const next = responses.length > 1 ? responses.shift()! : responses[0];
    if (typeof next === 'object') throw new Error(next.throws);
    return { statusCode: next };
  };
  const service = new WebhookDeliveryService({
    outbox,
    resolveSubscription: async (id) => (options.subscription === undefined
      ? (id === SUBSCRIPTION_ID ? subscription() : null)
      : options.subscription),
    transport,
    now: () => clock.nowMs,
    maxAttempts: 4,
    baseDelayMs: 1_000,
  });
  return { clock, outbox, requests, service };
}

test('a transient failure retries with exponential backoff, then delivers', async () => {
  const { clock, requests, service, outbox } = harness({ responses: [503, { throws: 'ECONNRESET' }, 200] });

  const { event, job } = await service.enqueuePactEvent({
    tenantId: TENANT,
    subscriptionId: SUBSCRIPTION_ID,
    type: 'pact.payment_released',
    data: { pactId: 'pact-433', outcome: 'paid', netToSellerMinor: 24_750 },
  });
  assert.equal(event.version, WEBHOOK_EVENT_VERSION);
  assert.equal(job.attempts, 0);

  const first = await service.deliverDue('worker-1');
  assert.equal(first[0].outcome, 'retry_scheduled');
  assert.equal(first[0].statusCode, 503);
  assert.deepEqual(
    outbox.inspectDeadLetter({ actorId: 'ops', tenantId: TENANT, role: 'operator' }, TENANT),
    [],
  );

  // Backoff: attempt 1 -> base delay, so the job is not due at the same instant.
  clock.nowMs += computeOutboxBackoffMs(1, 1_000) - 1;
  assert.equal((await service.deliverDue('worker-1')).length, 0);
  clock.nowMs += 1;

  const second = await service.deliverDue('worker-1');
  assert.equal(second[0].outcome, 'retry_scheduled');
  assert.equal(second[0].error, 'ECONNRESET');

  clock.nowMs += computeOutboxBackoffMs(2, 1_000);
  const third = await service.deliverDue('worker-1');
  assert.equal(third[0].outcome, 'delivered');
  assert.equal(third[0].attempt, 3);

  assert.equal(requests.length, 3);
  const last = requests[2];
  assert.equal(last.url, 'https://partner.example.com/hooks/pactum');
  assert.equal(last.headers[WEBHOOK_EVENT_ID_HEADER], event.id);
  assert.match(last.headers[WEBHOOK_DELIVERY_ID_HEADER], /^whd_[a-f0-9]{20}$/);

  // Every attempt is signed with a verifiable, body-bound signature.
  const verification = verifyWebhookSignature({
    header: last.headers[WEBHOOK_SIGNATURE_HEADER],
    body: last.body,
    secrets: [SECRET],
    nowSeconds: Math.floor(clock.nowMs / 1000),
  });
  assert.deepEqual(verification, { valid: true, timestampSeconds: Math.floor(clock.nowMs / 1000), failure: null });
  assert.equal(JSON.parse(last.body).id, event.id);

  const history = await service.deliveriesFor(
    { actorId: 'seller', tenantId: TENANT, role: 'tenant_admin' },
    TENANT,
    { eventId: event.id },
  );
  assert.deepEqual(history.map((entry) => entry.outcome), ['retry_scheduled', 'retry_scheduled', 'delivered']);
  assert.equal(history[0].url, 'https://partner.example.com/hooks/pactum');
  assert.equal(JSON.stringify(history).includes(SECRET), false, 'history must never contain the secret');
});

test('retries stop at maxAttempts and land in the dead letter queue', async () => {
  const { clock, service, outbox } = harness({ responses: [500] });
  const { job } = await service.enqueuePactEvent({
    tenantId: TENANT,
    subscriptionId: SUBSCRIPTION_ID,
    type: 'pact.payment_refunded',
    data: { pactId: 'pact-438' },
  });

  const outcomes: string[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = await service.deliverDue('worker-1');
    if (result[0]) outcomes.push(result[0].outcome);
    clock.nowMs += 60_000;
  }
  assert.deepEqual(outcomes, ['retry_scheduled', 'retry_scheduled', 'retry_scheduled', 'dead_letter']);

  const dead = outbox.inspectDeadLetter({ actorId: 'ops', tenantId: TENANT, role: 'operator' }, TENANT);
  assert.equal(dead.length, 1);
  assert.equal(dead[0].id, job.id);

  // Replay keeps the original event id so the receiver can dedupe it.
  const replayed = service.replayDeadLetter(
    { actorId: 'ops', tenantId: TENANT, role: 'operator' },
    job.id,
  );
  assert.equal(replayed.status, 'pending');
  assert.equal(replayed.payload.eventId, (await service.deliveriesFor(
    { actorId: 'ops', tenantId: TENANT, role: 'operator' },
    TENANT,
  ))[0].eventId);
});

test('a permanent rejection is retired immediately instead of hammering the receiver', async () => {
  const { clock, requests, service } = harness({ responses: [410] });
  const { event } = await service.enqueuePactEvent({
    tenantId: TENANT,
    subscriptionId: SUBSCRIPTION_ID,
    type: 'pact.dispute_opened',
    data: { pactId: 'pact-1' },
  });

  const result = await service.deliverDue('worker-1');
  assert.equal(result[0].outcome, 'dead_letter');
  assert.equal(result[0].statusCode, 410);

  clock.nowMs += 300_000;
  assert.equal((await service.deliverDue('worker-1')).length, 0, 'a 410 must not be retried');
  assert.equal(requests.length, 1);

  const history = await service.deliveriesFor(
    { actorId: 'ops', tenantId: TENANT, role: 'operator' },
    TENANT,
    { eventId: event.id },
  );
  assert.equal(history.length, 1);
  assert.equal(history[0].outcome, 'dead_letter');
  assert.equal(history[0].statusCode, 410);
});

test('enqueue is idempotent per subscription and event, and tenant-scoped', async () => {
  const { service, requests } = harness();
  const write = async () => {};

  const first = await service.enqueuePactEvent({
    tenantId: TENANT,
    subscriptionId: SUBSCRIPTION_ID,
    type: 'pact.accepted',
    data: { pactId: 'pact-1' },
    eventId: 'evt_fixed',
    write,
  });
  const second = await service.enqueuePactEvent({
    tenantId: TENANT,
    subscriptionId: SUBSCRIPTION_ID,
    type: 'pact.accepted',
    data: { pactId: 'pact-1' },
    eventId: 'evt_fixed',
    write,
  });
  assert.equal(second.deduplicated, true);
  assert.equal(second.job.id, first.job.id);

  await service.deliverDue('worker-1');
  assert.equal(requests.length, 1, 'a duplicate enqueue must not send twice');

  await assert.rejects(
    () => service.enqueuePactEvent({
      tenantId: 'other-tenant',
      subscriptionId: SUBSCRIPTION_ID,
      type: 'pact.accepted',
      data: { pactId: 'pact-1' },
    }),
    (error: unknown) => error instanceof WebhookDeliveryAuthError,
  );

  assert.throws(
    () => service.deliveriesFor(
      { actorId: 'someone', tenantId: 'other-tenant', role: 'tenant_admin' },
      TENANT,
    ),
    (error: unknown) => error instanceof WebhookDeliveryAuthError,
  );
});

test('a failing domain write leaves no webhook job behind', async () => {
  const { service, requests } = harness();
  await assert.rejects(
    () => service.enqueuePactEvent({
      tenantId: TENANT,
      subscriptionId: SUBSCRIPTION_ID,
      type: 'pact.funded',
      data: { pactId: 'pact-1' },
      write: async () => {
        throw new Error('domain write failed');
      },
    }),
    /domain write failed/,
  );
  assert.equal((await service.deliverDue('worker-1')).length, 0);
  assert.equal(requests.length, 0);
});

test('a subscription with an internal or inactive destination never gets a delivery', async () => {
  const blocked = harness({ subscription: subscription({ url: 'https://10.0.0.9/hooks' }) });
  await assert.rejects(
    () => blocked.service.enqueuePactEvent({
      tenantId: TENANT,
      subscriptionId: SUBSCRIPTION_ID,
      type: 'pact.funded',
      data: {},
    }),
    (error: unknown) => error instanceof WebhookDestinationError && error.code === 'BLOCKED_ADDRESS',
  );

  const inactive = harness({ subscription: subscription({ active: false }) });
  await assert.rejects(
    () => inactive.service.enqueuePactEvent({
      tenantId: TENANT,
      subscriptionId: SUBSCRIPTION_ID,
      type: 'pact.funded',
      data: {},
    }),
    /not active/,
  );

  const missing = harness({ subscription: null });
  await assert.rejects(
    () => missing.service.enqueuePactEvent({
      tenantId: TENANT,
      subscriptionId: SUBSCRIPTION_ID,
      type: 'pact.funded',
      data: {},
    }),
    (error: unknown) => error instanceof WebhookDeliveryAuthError,
  );
});
