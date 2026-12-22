/**
 * Issue #365 — privacy-safe structured logging for Payment Pacts.
 *
 * Validation plan coverage:
 * 1. Seed sensitive markers (evidence URLs, tokens, plaintext terms, signing
 *    material) and verify they never reach structured logs, logger output, or
 *    HTTP request/error logs.
 * 2. Happy path: operation IDs, correlation IDs, support references, and state
 *    changes are recorded with safe digests/metadata preserved.
 * 3. Malformed input: log-injection operation IDs fail closed; circular refs,
 *    deep objects, BigInts, buffers, and non-Error throwables serialize safely.
 * 4. Main failure path: validation errors, network/provider failures, and
 *    retryable vs non-retryable failures are explicitly distinguished.
 * 5. Compatibility: existing PaymentPactService, logger.redactSensitiveData,
 *    requestLogger, and errorHandler callers continue working unchanged.
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import { z } from 'zod';
import {
  FixedClock,
  sha256Hex,
  toBytes,
  type PactSnapshot,
  type SettlementPolicy,
} from '@pactum/settlement';

import { runWithCorrelation, withCorrelationContext } from '../logger/correlation';
import { logger, redactSensitiveData } from '../logger/logger';
import { correlationIdMiddleware } from '../middleware/correlationId';
import { errorHandler } from '../middleware/errorHandler';
import { requestLogger } from '../middleware/requestLogger';
import { createPaymentsRouter } from '../routes/payments';
import { AppError } from './errors';
import { InMemoryPactStore, InMemoryPolicyStore, PaymentPactService } from './service';
import {
  classifyFailure,
  parseOperationId,
  PaymentStructuredLogger,
  REDACTED_BINARY,
  REDACTED_EVIDENCE_URL,
  REDACTED_SECRET_KEY,
  REDACTED_SIGNING_MATERIAL,
  REDACTED_TOKEN,
  REDACTED_VALUE,
  redactPathForLogs,
  redactSensitiveString,
  redactSensitiveValue,
  type StructuredPaymentLogEntry,
} from './structuredLogger';

// Synthetic test markers (never real credentials or production data).
const MARKER_EVIDENCE_URL =
  'https://storage.example.test/evidence/pact-99/file.pdf?X-Amz-Signature=MARKER_AMZ_SIG_991';
const MARKER_S3_URL = 's3://private-evidence-bucket/pacts/MARKER_S3_OBJECT_882.pdf';
const MARKER_IPFS_URL = 'ipfs://QmMARKER_IPFS_CID_773';
const MARKER_JWT =
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJNQVJLRVJfSldUX1BBWUxPQUQifQ.MARKER_JWT_SIG_664';
const MARKER_BEARER = 'Bearer MARKER_BEARER_TOKEN_555';
const MARKER_QUERY_TOKEN = 'MARKER_QUERY_TOKEN_446';
const MARKER_RECEIPT_TOKEN = 'MARKER_RECEIPT_CAP_337';
const MARKER_PLAINTEXT_TERMS = 'MARKER_PRIVATE_AGREEMENT_TERMS_228_CONFIDENTIAL';
const MARKER_STELLAR_SECRET = 'SCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const MARKER_PEM_KEY =
  '-----BEGIN PRIVATE KEY-----\nMARKER_PEM_KEY_BODY_119\n-----END PRIVATE KEY-----';
const MARKER_SIGNED_XDR = 'AAAAAgAAAAMARKER_SIGNED_XDR_ENVELOPE_001==';
const MARKER_BINARY_SECRET = 'MARKER_RAW_BINARY_KEY_MATERIAL_002';

const ALL_MARKERS = [
  'MARKER_AMZ_SIG_991',
  'MARKER_S3_OBJECT_882',
  'MARKER_IPFS_CID_773',
  'MARKER_JWT_SIG_664',
  'MARKER_BEARER_TOKEN_555',
  MARKER_QUERY_TOKEN,
  MARKER_RECEIPT_TOKEN,
  MARKER_PLAINTEXT_TERMS,
  MARKER_STELLAR_SECRET,
  'MARKER_PEM_KEY_BODY_119',
  'MARKER_SIGNED_XDR_ENVELOPE_001',
  MARKER_BINARY_SECRET,
];

function assertNoSensitiveMarkers(serialized: string): void {
  for (const marker of ALL_MARKERS) {
    assert.equal(
      serialized.includes(marker),
      false,
      `Expected log output not to contain sensitive marker "${marker}", got: ${serialized}`,
    );
  }
}

describe('Privacy-safe structured logging (issue #365)', () => {
  it('redacts seeded evidence URLs, tokens, plaintext terms, and signing material from all log surfaces', () => {
    const entries: StructuredPaymentLogEntry[] = [];
    const paymentLog = new PaymentStructuredLogger({
      now: () => '2026-12-20T00:00:00.000Z',
      generateOperationId: () => 'op_fixed_0001',
      sink: (entry) => entries.push(entry),
    });

    const poisonedDetails = {
      pactId: 'pact-safe-001',
      termsDigest: 'a'.repeat(64),
      contentDigest: 'b'.repeat(64),
      evidenceDigest: 'c'.repeat(64),
      evidenceId: 'ev-safe-001',
      evidenceUrl: MARKER_EVIDENCE_URL,
      signedUrl: MARKER_EVIDENCE_URL,
      s3Location: `Uploaded to ${MARKER_S3_URL} and ${MARKER_IPFS_URL}`,
      accessToken: MARKER_JWT,
      operatorToken: MARKER_QUERY_TOKEN,
      authorization: MARKER_BEARER,
      plaintextTerms: MARKER_PLAINTEXT_TERMS,
      agreementTerms: MARKER_PLAINTEXT_TERMS,
      deliveryContent: MARKER_PLAINTEXT_TERMS,
      deliveryEvidence: MARKER_EVIDENCE_URL,
      signingMaterial: MARKER_PEM_KEY,
      signedXdr: MARKER_SIGNED_XDR,
      privateKey: MARKER_STELLAR_SECRET,
      rawBytes: Buffer.from(MARKER_BINARY_SECRET, 'utf8'),
      nested: {
        inlineNote: `Auth ${MARKER_BEARER} jwt=${MARKER_JWT} key=${MARKER_STELLAR_SECRET} url=${MARKER_EVIDENCE_URL}`,
        receiptLink: `/api/pacts/public-receipts/${MARKER_RECEIPT_TOKEN}?token=${MARKER_QUERY_TOKEN}`,
        pemDump: MARKER_PEM_KEY,
      },
    };

    const opEntry = paymentLog.logOperation({
      event: 'payment.delivery_submitted',
      message: `Submitting delivery with ${MARKER_EVIDENCE_URL} and ${MARKER_STELLAR_SECRET} and ${MARKER_JWT}`,
      pactId: 'pact-safe-001',
      supportId: 'sup_0123456789abcdef0123456789abcdef',
      action: 'submit_delivery',
      outcome: 'succeeded',
      details: poisonedDetails,
    });

    const errWithSecrets = new Error(
      `Provider failed fetching ${MARKER_EVIDENCE_URL} with ${MARKER_BEARER} and ${MARKER_PEM_KEY}`,
    );
    const failEntry = paymentLog.logFailure({
      action: 'submit_delivery',
      pactId: 'pact-safe-001',
      error: errWithSecrets,
      details: poisonedDetails,
    });

    const serialized = JSON.stringify([opEntry, failEntry, entries]);
    assertNoSensitiveMarkers(serialized);

    // Safe support identifiers and digests must be preserved.
    assert.equal(opEntry.operationId, 'op_fixed_0001');
    assert.equal(opEntry.pactId, 'pact-safe-001');
    assert.equal(opEntry.supportId, 'sup_0123456789abcdef0123456789abcdef');
    assert.equal(opEntry.details?.termsDigest, 'a'.repeat(64));
    assert.equal(opEntry.details?.contentDigest, 'b'.repeat(64));
    assert.equal(opEntry.details?.evidenceDigest, 'c'.repeat(64));
    assert.equal(opEntry.details?.evidenceId, 'ev-safe-001');

    // Sensitive keys and buffers are explicitly replaced with redaction placeholders.
    assert.equal(opEntry.details?.evidenceUrl, REDACTED_VALUE);
    assert.equal(opEntry.details?.plaintextTerms, REDACTED_VALUE);
    assert.equal(opEntry.details?.signedXdr, REDACTED_VALUE);
    assert.equal(opEntry.details?.rawBytes, REDACTED_BINARY);
    assert.ok(opEntry.message.includes(REDACTED_EVIDENCE_URL));
    assert.ok(opEntry.message.includes(REDACTED_SECRET_KEY));
    assert.ok(opEntry.message.includes(REDACTED_TOKEN));
    assert.ok(String(failEntry.details?.errorMessage).includes(REDACTED_SIGNING_MATERIAL));
  });

  it('records operation IDs, correlation context, and state transitions suitable for support', () => {
    const entries: StructuredPaymentLogEntry[] = [];
    const paymentLog = new PaymentStructuredLogger({
      now: () => '2026-12-20T00:00:00.000Z',
      generateOperationId: () => 'op_generated_1234',
      sink: (entry) => entries.push(entry),
    });

    const entry = runWithCorrelation({ correlationId: 'corr-support-1', requestId: 'req-1' }, () =>
      withCorrelationContext({ operationId: 'op_ctx_5678' }, () =>
        paymentLog.logStateChange({
          pactId: 'pact-support-1',
          supportId: 'sup_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          action: 'delivery.approved',
          fromState: 'delivered',
          toState: 'approved',
          actor: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          revision: 2,
          details: {
            contentDigest: 'd'.repeat(64),
            plaintextTerms: MARKER_PLAINTEXT_TERMS,
          },
        }),
      ),
    );

    assert.equal(entry.event, 'payment.state_changed');
    assert.equal(entry.operationId, 'op_ctx_5678');
    assert.equal(entry.correlationId, 'corr-support-1');
    assert.equal(entry.requestId, 'req-1');
    assert.equal(entry.supportId, 'sup_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    assert.equal(entry.pactId, 'pact-support-1');
    assert.equal(entry.fromState, 'delivered');
    assert.equal(entry.toState, 'approved');
    assert.equal(entry.outcome, 'succeeded');
    assert.equal(entry.details?.revision, 2);
    assert.equal(entry.details?.contentDigest, 'd'.repeat(64));
    assert.equal(entry.details?.plaintextTerms, REDACTED_VALUE);
    assertNoSensitiveMarkers(JSON.stringify(entry));
  });

  it('handles malformed operation IDs, circular references, deep nesting, and BigInts safely', () => {
    assert.equal(parseOperationId('op_valid-123.abc:1'), 'op_valid-123.abc:1');
    assert.equal(parseOperationId('bad\ninjected'), null);
    assert.equal(parseOperationId('has spaces'), null);
    assert.equal(parseOperationId('x'.repeat(129)), null);
    assert.equal(parseOperationId(123), null);

    const entries: StructuredPaymentLogEntry[] = [];
    const paymentLog = new PaymentStructuredLogger({
      now: () => '2026-12-20T00:00:00.000Z',
      generateOperationId: () => 'op_safe_fallback',
      sink: (entry) => entries.push(entry),
    });

    const circular: Record<string, unknown> = {
      amountStroops: 100_000_000n,
      createdAt: new Date('2026-12-20T00:00:00.000Z'),
      token: MARKER_QUERY_TOKEN,
    };
    circular.self = circular;

    // Deeply nested object beyond max depth
    let deep: Record<string, unknown> = { leaf: 'ok' };
    for (let i = 0; i < 8; i++) {
      deep = { nested: deep };
    }

    const entry = paymentLog.logOperation({
      event: 'payment.edge_case',
      operationId: 'bad\r\ninjection attempt',
      correlationId: 'bad correlation id!',
      details: { circular, deep, empty: null, missing: undefined },
    });

    assert.equal(entry.operationId, 'op_safe_fallback');
    assert.equal(entry.correlationId, undefined);
    const serialized = JSON.stringify(entry);
    assert.ok(serialized.includes('"amountStroops":"100000000"'));
    assert.ok(serialized.includes('"[Circular]"'));
    assert.ok(serialized.includes('"[MaxDepth]"'));
    assertNoSensitiveMarkers(serialized);
  });

  it('distinguishes validation errors, network/provider failures, and retryable failures', () => {
    // Validation errors -> non-retryable
    const zodErr = (() => {
      try {
        z.object({ revision: z.number().int().min(1) }).parse({ revision: 0 });
      } catch (e) {
        return e;
      }
    })();
    assert.deepEqual(classifyFailure(zodErr), {
      failureCategory: 'validation',
      retryable: false,
      errorCode: 'VALIDATION_ERROR',
    });

    assert.deepEqual(
      classifyFailure(new AppError({ code: 'DIGEST_MISMATCH' })),
      { failureCategory: 'validation', retryable: false, errorCode: 'DIGEST_MISMATCH' },
    );

    // Permission / conflict / state errors -> non-retryable
    assert.deepEqual(
      classifyFailure(new AppError({ code: 'SELLER_ROLE_REQUIRED' })),
      { failureCategory: 'permission', retryable: false, errorCode: 'SELLER_ROLE_REQUIRED' },
    );
    assert.deepEqual(
      classifyFailure(new AppError({ code: 'REVISION_CONFLICT' })),
      { failureCategory: 'conflict', retryable: false, errorCode: 'REVISION_CONFLICT' },
    );
    assert.deepEqual(
      classifyFailure(new AppError({ code: 'DEADLINE_NOT_ELAPSED' })),
      { failureCategory: 'state', retryable: false, errorCode: 'DEADLINE_NOT_ELAPSED' },
    );

    // Network failures -> retryable
    const netErr = Object.assign(new Error('connect ETIMEDOUT 10.0.0.1:443'), {
      code: 'ETIMEDOUT',
    });
    assert.deepEqual(classifyFailure(netErr), {
      failureCategory: 'network',
      retryable: true,
      errorCode: 'ETIMEDOUT',
    });

    const fetchErr = new TypeError('fetch failed');
    assert.deepEqual(classifyFailure(fetchErr), {
      failureCategory: 'network',
      retryable: true,
      errorCode: 'TypeError',
    });

    // Provider failures -> retryable for 503/429/SERVICE_UNAVAILABLE, non-retryable for config
    assert.deepEqual(
      classifyFailure(new AppError({ code: 'SERVICE_UNAVAILABLE' })),
      { failureCategory: 'provider', retryable: true, errorCode: 'SERVICE_UNAVAILABLE' },
    );
    assert.deepEqual(
      classifyFailure(new AppError({ code: 'RATE_LIMITED' })),
      { failureCategory: 'provider', retryable: true, errorCode: 'RATE_LIMITED' },
    );
    assert.deepEqual(
      classifyFailure({ code: 'OPERATOR_AUTH_NOT_CONFIGURED', status: 503 }),
      {
        failureCategory: 'provider',
        retryable: false,
        errorCode: 'OPERATOR_AUTH_NOT_CONFIGURED',
      },
    );

    // Verify logFailure emits appropriate level & classification
    const entries: StructuredPaymentLogEntry[] = [];
    const paymentLog = new PaymentStructuredLogger({
      generateOperationId: () => 'op_fail_1',
      sink: (entry) => entries.push(entry),
    });

    const valLog = paymentLog.logFailure({ action: 'submit_delivery', error: zodErr });
    assert.equal(valLog.level, 'warn');
    assert.equal(valLog.failureCategory, 'validation');
    assert.equal(valLog.retryable, false);

    const netLog = paymentLog.logFailure({ action: 'submit_transaction', error: netErr });
    assert.equal(netLog.level, 'error');
    assert.equal(netLog.failureCategory, 'network');
    assert.equal(netLog.retryable, true);
  });

  it('redacts request paths with query tokens, receipt capabilities, and evidence paths', () => {
    assert.equal(
      redactPathForLogs(`/ws?token=${MARKER_JWT}`),
      `/ws?token=${REDACTED_VALUE}`,
    );
    assert.equal(
      redactPathForLogs(`/api/pacts/public-receipts/${MARKER_RECEIPT_TOKEN}?sig=abc`),
      '/api/pacts/public-receipts/:token',
    );
    assert.equal(
      redactPathForLogs(`/api/v1/evidence/ev-123?read_token=${MARKER_QUERY_TOKEN}`),
      '/api/v1/evidence/:evidenceId',
    );
    assert.equal(redactPathForLogs('/api/v1/pacts/pact-1/deliveries'), '/api/v1/pacts/pact-1/deliveries');
  });

  it('preserves compatibility with PaymentPactService, shared logger, requestLogger, and errorHandler', async () => {
    // 1. Existing redactSensitiveData contract
    const redacted = redactSensitiveData({
      pactId: 'pact-compat-1',
      evidenceUrl: MARKER_EVIDENCE_URL,
      note: `secret ${MARKER_STELLAR_SECRET}`,
    }) as Record<string, unknown>;
    assert.equal(redacted.pactId, 'pact-compat-1');
    assert.equal(redacted.evidenceUrl, REDACTED_VALUE);
    assert.equal(redacted.note, `secret ${REDACTED_SECRET_KEY}`);

    // 2. Shared logger emits JSON in production with zero marker leakage
    const capturedConsole: string[] = [];
    const origInfo = console.info;
    const origWarn = console.warn;
    const origError = console.error;
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    console.info = (...args: unknown[]) => capturedConsole.push(args.map(String).join(' '));
    console.warn = (...args: unknown[]) => capturedConsole.push(args.map(String).join(' '));
    console.error = (...args: unknown[]) => capturedConsole.push(args.map(String).join(' '));

    const BUYER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
    const SELLER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665';
    const ESCROW = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const POLICY_ID = 'policy-log-v1';

    const stateEntries: StructuredPaymentLogEntry[] = [];
    const injectedLogger = new PaymentStructuredLogger({
      sink: (entry) => {
        stateEntries.push(entry);
        logger.info(entry.message, { ...entry });
      },
    });

    const service = new PaymentPactService({
      pacts: new InMemoryPactStore([
        {
          pactId: 'pact-log-001',
          network: 'testnet',
          asset: { code: 'XLM', issuer: null },
          amount: 100_000_000n,
          escrowAddress: ESCROW,
          buyer: BUYER,
          seller: SELLER,
          termsDigest: sha256Hex(toBytes('public-terms-digest')),
          dueAt: 1_700_010_000,
          fundingState: 'funded',
          lifecycle: 'active',
          acceptedPolicyId: POLICY_ID,
          acceptedPolicyVersion: 1,
        } satisfies PactSnapshot,
      ]),
      policies: new InMemoryPolicyStore([
        {
          policyId: POLICY_ID,
          version: 1,
          revisionLimit: 5,
          deadlineGraceSeconds: 3600,
          supportedNetworks: ['testnet'],
          supportedAssets: ['native'],
          remedies: ['refund', 'dispute'],
        } satisfies SettlementPolicy,
      ]),
      clock: new FixedClock(1_700_000_000),
      paymentLogger: injectedLogger,
    });

    const app = express();
    app.use(correlationIdMiddleware);
    app.use(express.json());
    app.use(requestLogger);
    app.use('/api/v1/pacts', createPaymentsRouter(service));
    app.use(errorHandler);

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;

      // Existing caller without X-Correlation-Id submitting sensitive content & evidence URL
      const submitRes = await fetch(
        `${base}/api/v1/pacts/pact-log-001/deliveries?token=${MARKER_QUERY_TOKEN}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Actor-Address': SELLER,
            'Idempotency-Key': 'idem-log-1',
          },
          body: JSON.stringify({
            expectedRevision: 1,
            content: MARKER_PLAINTEXT_TERMS,
            evidence: MARKER_EVIDENCE_URL,
          }),
        },
      );
      assert.equal(submitRes.status, 201);
      const submitBody = (await submitRes.json()) as {
        correlationId: string;
        revision: { revision: number };
      };
      assert.ok(submitBody.correlationId.length > 0);
      assert.equal(submitBody.revision.revision, 1);

      // Validation failure path through errorHandler
      const badRes = await fetch(
        `${base}/api/v1/pacts/pact-log-001/deliveries?token=${MARKER_QUERY_TOKEN}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Actor-Address': SELLER,
            'Idempotency-Key': 'idem-log-2',
          },
          body: JSON.stringify({ expectedRevision: 0, content: '', evidence: '' }),
        },
      );
      assert.equal(badRes.status, 400);

      // Verify state change entry was recorded with operationId & correlationId
      assert.equal(stateEntries.length, 1);
      assert.match(stateEntries[0].operationId, /^op_/);
      assert.equal(stateEntries[0].correlationId, submitBody.correlationId);
      assert.equal(stateEntries[0].fromState, 'funded');
      assert.equal(stateEntries[0].toState, 'delivered');

      // Verify every captured console JSON line is valid JSON and leaks zero markers
      assert.ok(capturedConsole.length >= 3);
      for (const line of capturedConsole) {
        assert.doesNotThrow(() => JSON.parse(line));
        assertNoSensitiveMarkers(line);
      }

      // Verify errorHandler logged failureCategory=validation, retryable=false
      const rejectionLine = capturedConsole
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((obj) => obj.code === 'VALIDATION_ERROR');
      assert.ok(rejectionLine, 'expected VALIDATION_ERROR log entry');
      assert.equal(rejectionLine.failureCategory, 'validation');
      assert.equal(rejectionLine.retryable, false);
      assert.equal(
        rejectionLine.path,
        `/api/v1/pacts/pact-log-001/deliveries?token=${REDACTED_VALUE}`,
      );
    } finally {
      console.info = origInfo;
      console.warn = origWarn;
      console.error = origError;
      if (prevNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it('redactSensitiveString leaves benign URLs and text intact while scrubbing secrets', () => {
    assert.equal(
      redactSensitiveString('See https://docs.pactum.io/errors for details'),
      'See https://docs.pactum.io/errors for details',
    );
    assert.equal(
      redactSensitiveString(`Download ${MARKER_EVIDENCE_URL}`),
      `Download ${REDACTED_EVIDENCE_URL}`,
    );
    assert.equal(
      redactSensitiveString(`Header: ${MARKER_BEARER}`),
      `Header: Bearer ${REDACTED_TOKEN}`,
    );
    assert.deepEqual(redactSensitiveValue(null), null);
    assert.deepEqual(redactSensitiveValue(42), 42);
  });
});
