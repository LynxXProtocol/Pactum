import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SettlementError, type SettlementErrorCode } from '@pactum/settlement';
import { z } from 'zod';
import { AppError, toAppError } from './errors';
import { redactSensitiveData } from '../logger/logger';

const ALL_SETTLEMENT_CODES: SettlementErrorCode[] = [
  'PACT_NOT_FOUND',
  'POLICY_NOT_FOUND',
  'POLICY_MISMATCH',
  'SELLER_ROLE_REQUIRED',
  'BUYER_ROLE_REQUIRED',
  'PACT_NOT_FUNDED',
  'PACT_ALREADY_SETTLED',
  'PACT_FROZEN',
  'INSUFFICIENT_FUNDS',
  'DELIVERY_EMPTY',
  'DIGEST_MISMATCH',
  'IDEMPOTENCY_KEY_REUSED',
  'REVISION_CONFLICT',
  'REVISION_LIMIT_EXCEEDED',
  'REVISION_NOT_FOUND',
  'STALE_REVISION',
  'APPROVAL_REQUIRED',
  'INVALID_REQUEST',
  'CANONICAL_DUE_TIME_MISMATCH',
  'DEADLINE_NOT_ELAPSED',
  'DELIVERY_ALREADY_SUBMITTED',
  'UNSUPPORTED_NETWORK',
  'UNSUPPORTED_ASSET',
  'NO_SUPPORTED_REMEDY',
  'ESCALATION_NOT_AVAILABLE',
];

describe('Unified Application Errors & Redaction (PACT-021)', () => {
  it('maps every SettlementErrorCode to a stable API code, status, and safe message', () => {
    for (const code of ALL_SETTLEMENT_CODES) {
      const domainErr = new SettlementError(code, `internal detail for ${code}`, {
        pactId: 'pact-1',
      });
      const appErr = toAppError(domainErr);
      assert.equal(appErr.code, code);
      assert.equal(appErr.status, domainErr.status);
      assert.ok(appErr.safeMessage.length > 0);
      assert.notEqual(appErr.safeMessage, `internal detail for ${code}`);

      const envelope = appErr.toApiEnvelope('corr-test-1');
      assert.equal(envelope.error.code, code);
      assert.equal(envelope.error.correlationId, 'corr-test-1');
      assert.equal(envelope.error.details?.pactId, 'pact-1');
    }
  });

  it('uses a safe fallback for newer settlement error codes', () => {
    const mapped = toAppError(new SettlementError('NETWORK_MISMATCH', 'private provider detail'));
    assert.equal(mapped.code, 'NETWORK_MISMATCH');
    assert.equal(mapped.safeMessage, 'Payment pact operation rejected.');
    assert.doesNotMatch(
      JSON.stringify(mapped.toApiEnvelope('corr-test')),
      /private provider detail/,
    );
  });

  it('maps ZodError and SyntaxError to 400 with safe details', () => {
    const schema = z.object({ count: z.number().int().min(1) });
    let zodErr: unknown;
    try {
      schema.parse({ count: 0 });
    } catch (e) {
      zodErr = e;
    }

    const mappedZod = toAppError(zodErr);
    assert.equal(mappedZod.code, 'VALIDATION_ERROR');
    assert.equal(mappedZod.status, 400);
    assert.ok(Array.isArray(mappedZod.details?.fields));

    const jsonErr = Object.assign(new SyntaxError('Unexpected token'), { status: 400 });
    const mappedJson = toAppError(jsonErr);
    assert.equal(mappedJson.code, 'INVALID_JSON');
    assert.equal(mappedJson.status, 400);
  });

  it('never exposes internal error messages or secrets on unexpected 500 errors', () => {
    const secret = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const boom = new Error(`DB connection failed with secret ${secret}`);
    const mapped = toAppError(boom);
    assert.equal(mapped.code, 'INTERNAL_ERROR');
    assert.equal(mapped.status, 500);
    assert.equal(mapped.safeMessage, 'An unexpected internal error occurred.');

    const envelope = mapped.toApiEnvelope('corr-500');
    assert.equal(JSON.stringify(envelope).includes(secret), false);
    assert.equal(JSON.stringify(envelope).includes('DB connection failed'), false);
  });

  it('redacts sensitive keys and Stellar secret keys from log/detail objects', () => {
    const fakeSecret = 'SBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
    const redacted = redactSensitiveData({
      pactId: 'pact-1',
      privateKey: 'super-secret',
      token: 'jwt-token',
      ciphertext: 'encrypted-bytes',
      nested: {
        seedPhrase: 'word1 word2',
        note: `leaked ${fakeSecret}`,
      },
    }) as Record<string, any>;

    assert.equal(redacted.pactId, 'pact-1');
    assert.equal(redacted.privateKey, '[REDACTED]');
    assert.equal(redacted.token, '[REDACTED]');
    assert.equal(redacted.ciphertext, '[REDACTED]');
    assert.equal(redacted.nested.seedPhrase, '[REDACTED]');
    assert.equal(redacted.nested.note, 'leaked [REDACTED_SECRET_KEY]');
  });
});
