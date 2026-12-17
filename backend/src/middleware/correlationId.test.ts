import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { correlationIdMiddleware, CORRELATION_ID_HEADER } from './correlationId';
import { getCorrelationId, parseCorrelationId } from '../logger/correlation';

describe('correlationIdMiddleware (PACT-021)', () => {
  it('accepts valid correlation IDs and rejects malformed/injection values', () => {
    assert.equal(parseCorrelationId('req-abc_123.xyz'), 'req-abc_123.xyz');
    assert.equal(parseCorrelationId('bad\nnewline'), null);
    assert.equal(parseCorrelationId('spaces not allowed'), null);
    assert.equal(parseCorrelationId('x'.repeat(129)), null);
    assert.equal(parseCorrelationId(''), null);
  });

  it('propagates correlationId via AsyncLocalStorage and response header across concurrent requests', async () => {
    const app = express();
    app.use(correlationIdMiddleware);
    app.get('/ping', async (req, res) => {
      await new Promise((r) => setTimeout(r, 10));
      res.json({
        reqCorrelationId: req.correlationId,
        alsCorrelationId: getCorrelationId(),
      });
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;

      const [r1, r2, r3] = await Promise.all([
        fetch(`${base}/ping`, { headers: { 'X-Correlation-Id': 'corr-one-111' } }),
        fetch(`${base}/ping`, { headers: { 'X-Request-Id': 'req-two-222' } }),
        fetch(`${base}/ping`, { headers: { 'X-Correlation-Id': 'bad header with spaces!' } }),
      ]);

      const b1 = (await r1.json()) as { reqCorrelationId: string; alsCorrelationId: string };
      const b2 = (await r2.json()) as { reqCorrelationId: string; alsCorrelationId: string };
      const b3 = (await r3.json()) as { reqCorrelationId: string; alsCorrelationId: string };

      assert.equal(r1.headers.get(CORRELATION_ID_HEADER.toLowerCase()), 'corr-one-111');
      assert.equal(b1.reqCorrelationId, 'corr-one-111');
      assert.equal(b1.alsCorrelationId, 'corr-one-111');

      assert.equal(r2.headers.get(CORRELATION_ID_HEADER.toLowerCase()), 'req-two-222');
      assert.equal(b2.reqCorrelationId, 'req-two-222');
      assert.equal(b2.alsCorrelationId, 'req-two-222');

      // Malformed incoming header must fail closed and generate a UUIDv4
      assert.match(b3.reqCorrelationId, /^[0-9a-f-]{36}$/i);
      assert.equal(b3.alsCorrelationId, b3.reqCorrelationId);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
