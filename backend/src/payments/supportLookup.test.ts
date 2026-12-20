/**
 * Issue #374 — correlation-aware support lookup.
 *
 * Covers the happy path, malformed input, authorization/failure paths, safe
 * public output, operator-only diagnostics, and compatibility with an existing
 * caller that sends no correlation header.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import express from 'express';

import { CORRELATION_ID_HEADER, correlationIdMiddleware } from '../middleware/correlationId';
import { isSupportError, SupportError } from './errors';
import { SupportLookupService } from './supportLookup';
import { createSupportRouter } from './supportRoutes';
import type { CreateSupportReferenceInput, SupportAuditEvent } from './types';

const FIXTURE_BUYER = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
const FIXTURE_SELLER = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
const FIXTURE_PACT_ID = 'pact-fixture-0001';
const FIXTURE_ACTION = 'submit_delivery';
const FIXTURE_INTENT_KEY = 'delivery-attempt-1';
const FIXTURE_FINGERPRINT = 'e1ddaeb5dd72dbbfd7af094745f58b7679ebc6fe87ff4bfdfd3b5cae2c81341c';
const FIXTURE_CORRELATION_ID = 'corr-fixture-0001';
const OPERATOR_TOKEN = 'fixture-operator-token-not-a-real-secret';
const FIXED_TIME = '2026-12-17T00:00:00.000Z';

function makeService(events: SupportAuditEvent[] = []): SupportLookupService {
  let counter = 0;
  return new SupportLookupService({
    now: () => FIXED_TIME,
    generateSupportId: () => {
      counter += 1;
      return `sup_${counter.toString(16).padStart(32, '0')}`;
    },
    generateCorrelationId: () => 'generated-correlation-0001',
    onEvent: (event) => events.push(event),
  });
}

function input(overrides: Partial<CreateSupportReferenceInput> = {}): CreateSupportReferenceInput {
  return {
    actor: FIXTURE_BUYER,
    pactId: FIXTURE_PACT_ID,
    action: FIXTURE_ACTION,
    intentKey: FIXTURE_INTENT_KEY,
    fingerprint: FIXTURE_FINGERPRINT,
    correlationId: FIXTURE_CORRELATION_ID,
    ...overrides,
  };
}

function expectSupportError(
  fn: () => unknown,
  code: SupportError['code'],
  status?: number,
): SupportError {
  try {
    fn();
  } catch (error) {
    assert.equal(isSupportError(error), true, 'expected a SupportError');
    const supportError = error as SupportError;
    assert.equal(supportError.code, code);
    if (status !== undefined) {
      assert.equal(supportError.status, status);
    }
    return supportError;
  }
  throw new Error(`Expected SupportError ${code}, but the call succeeded.`);
}

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

let server: http.Server | undefined;
let baseUrl = '';
let service: SupportLookupService = makeService();
let events: SupportAuditEvent[] = [];

function request(
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const target = new URL(path, baseUrl);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

before(async () => {
  events = [];
  service = makeService(events);
  const app = express();
  app.use(correlationIdMiddleware);
  app.use(express.json());
  app.get('/legacy', (_req, res) => {
    res.status(200).json({ ok: true, status: 'Pending' });
  });
  app.use('/api/v1/support', createSupportRouter(service, { token: OPERATOR_TOKEN }));
  app.use('/api/v1/support-unconfigured', createSupportRouter(service, { token: '' }));

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  assert.ok(server);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (server) {
    const activeServer = server;
    await new Promise<void>((resolve) => activeServer.close(() => resolve()));
  }
});

describe('SupportLookupService', () => {
  it('creates a support reference and links it to transaction status', () => {
    const local = makeService();
    const created = local.createReference(input());
    assert.equal(created.duplicate, false);
    assert.match(created.supportId, /^sup_[a-f0-9]{32}$/);
    assert.equal(created.correlationId, FIXTURE_CORRELATION_ID);

    const submitted = local.recordTransactionOutcome(created.supportId, {
      status: 'submitted',
      transactionRef: 'tx-fixture-0001',
    });
    assert.equal(submitted.status, 'pending');
    assert.equal(submitted.transactionStatus, 'submitted');

    const confirmed = local.recordTransactionOutcome(created.supportId, {
      status: 'confirmed',
      transactionRef: 'tx-fixture-0001',
    });
    assert.equal(confirmed.status, 'succeeded');
    assert.equal(confirmed.transactionStatus, 'confirmed');
    assert.equal(confirmed.retryable, false);
    assert.equal(confirmed.failureCategory, null);
  });

  it('replays an identical scoped intent and rejects a changed fingerprint', () => {
    const local = makeService();
    const created = local.createReference(input());
    const replay = local.createReference(input());
    assert.equal(replay.duplicate, true);
    assert.equal(replay.supportId, created.supportId);

    const conflict = expectSupportError(
      () => local.createReference(input({ fingerprint: 'b'.repeat(64) })),
      'INTENT_CONFLICT',
      409,
    );
    assert.equal(conflict.toJSON().retryable, false);

    const nextAttempt = local.createReference(input({ intentKey: 'delivery-attempt-2' }));
    assert.notEqual(nextAttempt.supportId, created.supportId);
    assert.equal(nextAttempt.duplicate, false);
  });

  it('rejects malformed intent input and does not echo private values', () => {
    const local = makeService();

    expectSupportError(
      () =>
        local.createReference({
          ...input(),
          terms: 'private agreement text',
        } as unknown as CreateSupportReferenceInput),
      'INVALID_INTENT',
      400,
    );

    expectSupportError(
      () => local.createReference(input({ action: 'submit delivery' })),
      'INVALID_INTENT',
      400,
    );
    expectSupportError(
      () => local.createReference(input({ correlationId: 'bad id' })),
      'INVALID_INTENT',
      400,
    );
    expectSupportError(() => local.createReference(input({ actor: '' })), 'INVALID_INTENT', 400);

    const created = local.createReference(input());
    expectSupportError(
      () => local.recordTransactionOutcome(created.supportId, { status: 'lost' as never }),
      'INVALID_TRANSACTION_OUTCOME',
      400,
    );
    expectSupportError(
      () => local.recordTransactionOutcome('not-a-support-id', { status: 'submitted' }),
      'INVALID_SUPPORT_ID',
      400,
    );
    expectSupportError(
      () => local.recordTransactionOutcome('sup_' + 'f'.repeat(32), { status: 'submitted' }),
      'SUPPORT_NOT_FOUND',
      404,
    );
  });

  it('classifies validation failures, network/provider failures and retryable failures', () => {
    const local = makeService();

    const validationRef = local.createReference(input({ intentKey: 'validation-intent' }));
    const validation = local.recordTransactionOutcome(validationRef.supportId, {
      status: 'failed',
      failureCategory: 'validation',
      retryable: false,
    });
    assert.equal(validation.status, 'failed');
    assert.equal(validation.failureCategory, 'validation');
    assert.equal(validation.retryable, false);
    assert.match(validation.safeMessage, /rejected before submission/u);

    expectSupportError(
      () =>
        local.recordTransactionOutcome(validationRef.supportId, {
          status: 'submitted',
        }),
      'INVALID_TRANSITION',
      409,
    );

    const providerRef = local.createReference(input({ intentKey: 'provider-intent' }));
    const provider = local.recordTransactionOutcome(providerRef.supportId, {
      status: 'failed',
      failureCategory: 'provider',
      retryable: false,
      diagnostic: {
        providerStatus: 502,
        errorCode: 'RPC_BAD_GATEWAY',
        errorMessage: 'provider-private-detail-do-not-expose',
      },
    });
    assert.equal(provider.status, 'failed');
    assert.equal(provider.retryable, false);
    assert.equal(JSON.stringify(provider).includes('provider-private-detail'), false);

    const networkRef = local.createReference(input({ intentKey: 'network-intent' }));
    const network = local.recordTransactionOutcome(networkRef.supportId, {
      status: 'failed',
      failureCategory: 'network',
      retryable: true,
      diagnostic: {
        providerStatus: 503,
        errorCode: 'RPC_TIMEOUT',
        errorMessage: 'network-private-detail-do-not-expose',
      },
    });
    assert.equal(network.status, 'needs_retry');
    assert.equal(network.failureCategory, 'network');
    assert.equal(network.retryable, true);
    assert.equal(JSON.stringify(network).includes('network-private-detail'), false);

    expectSupportError(
      () =>
        local.recordTransactionOutcome(networkRef.supportId, {
          status: 'failed',
          failureCategory: 'validation',
          retryable: true,
        }),
      'INVALID_TRANSACTION_OUTCOME',
      400,
    );

    const recovered = local.recordTransactionOutcome(networkRef.supportId, {
      status: 'submitted',
      transactionRef: 'tx-retry-0001',
    });
    assert.equal(recovered.status, 'pending');
    assert.equal(recovered.retryable, false);
    assert.equal(recovered.failureCategory, null);

    const confirmed = local.recordTransactionOutcome(networkRef.supportId, {
      status: 'confirmed',
      transactionRef: 'tx-retry-0001',
    });
    assert.equal(confirmed.status, 'succeeded');

    expectSupportError(
      () =>
        local.recordTransactionOutcome(networkRef.supportId, {
          status: 'failed',
          failureCategory: 'unknown',
          retryable: true,
        }),
      'INVALID_TRANSITION',
      409,
    );

    const diagnostics = local.getDiagnostics(providerRef.supportId);
    assert.equal(diagnostics.transaction.diagnostic.errorCode, 'RPC_BAD_GATEWAY');
    assert.equal(
      diagnostics.transaction.diagnostic.errorMessage,
      'provider-private-detail-do-not-expose',
    );
  });

  it('keeps public support IDs random and unrelated to private pact data', () => {
    const local = new SupportLookupService();
    const first = local.createReference(
      input({ pactId: 'pact-private-alpha', intentKey: 'alpha-1' }),
    );
    const second = local.createReference(
      input({ pactId: 'pact-private-beta', intentKey: 'beta-1' }),
    );

    for (const created of [first, second]) {
      assert.match(created.supportId, /^sup_[a-f0-9]{32}$/);
      assert.equal(created.supportId.includes('alpha'), false);
      assert.equal(created.supportId.includes('beta'), false);
      assert.equal(created.supportId.includes(FIXTURE_BUYER), false);
    }
    assert.notEqual(first.supportId, second.supportId);

    const unknown = expectSupportError(
      () => local.lookup('sup_' + '0'.repeat(32)),
      'SUPPORT_NOT_FOUND',
      404,
    );
    assert.deepEqual(unknown.toJSON().details, { supportId: 'sup_' + '0'.repeat(32) });
  });
});

describe('support HTTP routes', () => {
  it('public lookup returns safe status and no private fields', async () => {
    const created = service.createReference(input({ intentKey: 'http-happy-1' }));
    service.recordTransactionOutcome(created.supportId, {
      status: 'submitted',
      transactionRef: 'tx-http-0001',
    });
    service.recordTransactionOutcome(created.supportId, {
      status: 'confirmed',
      transactionRef: 'tx-http-0001',
    });

    const response = await request(`/api/v1/support/${created.supportId}`);
    assert.equal(response.status, 200);
    assert.ok(response.headers['x-correlation-id']);
    const body = JSON.parse(response.body) as Record<string, unknown>;
    assert.equal(body.apiVersion, 'v1');
    assert.equal(body.supportId, created.supportId);
    assert.equal(body.status, 'succeeded');
    assert.equal(body.transactionStatus, 'confirmed');
    assert.equal(body.retryable, false);
    assert.equal(body.failureCategory, null);
    assert.equal(typeof body.safeMessage, 'string');

    const serialized = JSON.stringify(body);
    for (const privateValue of [
      FIXTURE_BUYER,
      FIXTURE_SELLER,
      FIXTURE_PACT_ID,
      FIXTURE_ACTION,
      FIXTURE_INTENT_KEY,
      FIXTURE_FINGERPRINT,
      FIXTURE_CORRELATION_ID,
      'tx-http-0001',
    ]) {
      assert.equal(
        serialized.includes(privateValue),
        false,
        `public lookup leaked ${privateValue}`,
      );
    }
  });

  it('returns a safe 400 for malformed support IDs and a safe 404 for unknown IDs', async () => {
    const malformed = await request('/api/v1/support/not-a-support-id');
    assert.equal(malformed.status, 400);
    const malformedBody = JSON.parse(malformed.body) as Record<string, unknown>;
    assert.equal(malformedBody.code, 'INVALID_SUPPORT_ID');
    assert.equal(malformedBody.retryable, false);

    const unknown = await request(`/api/v1/support/sup_${'b'.repeat(32)}`);
    assert.equal(unknown.status, 404);
    const unknownBody = JSON.parse(unknown.body) as Record<string, unknown>;
    assert.equal(unknownBody.code, 'SUPPORT_NOT_FOUND');
    assert.equal(unknownBody.retryable, false);
  });

  it('public failure path hides provider details; operators get diagnostics with auth', async () => {
    const created = service.createReference(input({ intentKey: 'http-failure-1' }));
    service.recordTransactionOutcome(created.supportId, {
      status: 'failed',
      failureCategory: 'network',
      retryable: true,
      diagnostic: {
        providerStatus: 503,
        errorCode: 'RPC_TIMEOUT',
        errorMessage: 'private-provider-message-never-public',
      },
    });

    const publicResponse = await request(`/api/v1/support/${created.supportId}`);
    assert.equal(publicResponse.status, 200);
    const publicBody = JSON.parse(publicResponse.body) as Record<string, unknown>;
    assert.equal(publicBody.status, 'needs_retry');
    assert.equal(publicBody.failureCategory, 'network');
    assert.equal(publicBody.retryable, true);
    const publicText = JSON.stringify(publicBody);
    assert.equal(publicText.includes('private-provider-message'), false);
    assert.equal(publicText.includes('RPC_TIMEOUT'), false);
    assert.equal(publicText.includes('503'), false);

    const noAuth = await request(`/api/v1/support/${created.supportId}/diagnostics`);
    assert.equal(noAuth.status, 401);
    assert.match(String(noAuth.headers['www-authenticate'] ?? ''), /Bearer/u);
    assert.equal(JSON.parse(noAuth.body).code, 'OPERATOR_AUTH_REQUIRED');

    const wrongAuth = await request(`/api/v1/support/${created.supportId}/diagnostics`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(wrongAuth.status, 401);
    assert.equal(wrongAuth.body.includes('wrong-token'), false);

    const authorized = await request(`/api/v1/support/${created.supportId}/diagnostics`, {
      headers: { Authorization: `Bearer ${OPERATOR_TOKEN}` },
    });
    assert.equal(authorized.status, 200);
    const diagnostics = JSON.parse(authorized.body) as {
      supportId: string;
      correlationId: string;
      intent: { actor: string; pactId: string; action: string; status: string };
      transaction: {
        status: string;
        transactionRef: string | null;
        diagnostic: { errorCode: string; errorMessage: string; providerStatus: number };
      };
    };
    assert.equal(diagnostics.supportId, created.supportId);
    assert.equal(diagnostics.correlationId, FIXTURE_CORRELATION_ID);
    assert.equal(diagnostics.intent.status, 'unsigned');
    assert.equal(diagnostics.intent.actor, FIXTURE_BUYER);
    assert.equal(diagnostics.intent.pactId, FIXTURE_PACT_ID);
    assert.equal(diagnostics.transaction.diagnostic.errorCode, 'RPC_TIMEOUT');
    assert.equal(
      diagnostics.transaction.diagnostic.errorMessage,
      'private-provider-message-never-public',
    );
    assert.equal(diagnostics.transaction.diagnostic.providerStatus, 503);
  });

  it('fails closed when operator auth is not configured', async () => {
    const created = service.createReference(input({ intentKey: 'http-unconfigured-1' }));
    const response = await request(
      `/api/v1/support-unconfigured/${created.supportId}/diagnostics`,
      {
        headers: { Authorization: `Bearer ${OPERATOR_TOKEN}` },
      },
    );
    assert.equal(response.status, 503);
    const body = JSON.parse(response.body) as Record<string, unknown>;
    assert.equal(body.code, 'OPERATOR_AUTH_NOT_CONFIGURED');
    assert.equal(body.retryable, false);
  });

  it('preserves existing callers that send no correlation header', async () => {
    const legacy = await request('/legacy');
    assert.equal(legacy.status, 200);
    assert.deepEqual(JSON.parse(legacy.body), { ok: true, status: 'Pending' });
    const generated = legacy.headers['x-correlation-id']?.toString() ?? '';
    assert.match(generated, /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u);

    const supplied = await request('/legacy', {
      headers: { [CORRELATION_ID_HEADER]: 'client-correlation-0001' },
    });
    assert.equal(supplied.status, 200);
    assert.equal(supplied.headers['x-correlation-id'], 'client-correlation-0001');

    const invalid = await request('/legacy', {
      headers: { [CORRELATION_ID_HEADER]: 'bad id' },
    });
    assert.equal(invalid.status, 200);
    const replaced = invalid.headers['x-correlation-id']?.toString() ?? '';
    assert.notEqual(replaced, 'bad id');
    assert.match(replaced, /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u);
  });

  it('audit events carry correlation metadata but no private values', () => {
    const serialized = JSON.stringify(events);
    for (const privateValue of [
      FIXTURE_BUYER,
      FIXTURE_SELLER,
      FIXTURE_PACT_ID,
      FIXTURE_ACTION,
      FIXTURE_INTENT_KEY,
      FIXTURE_FINGERPRINT,
      'tx-http-0001',
      'private-provider-message',
    ]) {
      assert.equal(serialized.includes(privateValue), false, `audit event leaked ${privateValue}`);
    }
    assert.ok(events.length > 0);
    for (const event of events) {
      assert.match(event.supportId, /^sup_[a-f0-9]{32}$/);
      assert.ok(event.correlationId.length > 0);
    }
  });
});
