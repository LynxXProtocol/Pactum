/**
 * PACT-083 action-specific distributed rate limits.
 *
 * Covers: actor+source limiting, retry guidance, malformed/invalid actor input,
 * and degraded fallback when Redis is unavailable.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import express from 'express';

import {
  ACTION_RATE_LIMIT_POLICIES,
  MemoryRateLimitStore,
  RedisRateLimitStore,
  createActionRateLimiter,
  createRateLimitStore,
  normalizeActor,
} from './rateLimit';
import { createProtectedActionsRouter } from './protectedActionsRoutes';

const ACTOR_A = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
const ACTOR_B = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(
  baseUrl: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const target = new URL(path, baseUrl);
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method ?? 'GET',
        headers: {
          ...(path.startsWith('/api/v1/actions/') ? {
            'x-test-subject': (options.body as { actor?: string } | undefined)?.actor ?? ACTOR_A,
          } : {}),
          ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
          ...(options.headers ?? {}),
        },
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
    if (body) req.write(body);
    req.end();
  });
}

describe('rateLimit primitives', () => {
  it('normalizes valid actors and rejects malformed/unsupported values', () => {
    assert.equal(normalizeActor(ACTOR_A), ACTOR_A);
    assert.equal(normalizeActor(` ${ACTOR_B.toLowerCase()} `), null); // lowercase/invalid form fails closed
    assert.equal(normalizeActor(''), null);
    assert.equal(normalizeActor('not an actor'), null);
    assert.equal(normalizeActor(123), null);
  });

  it('enforces actor limit with retry guidance', async () => {
    const store = new MemoryRateLimitStore();
    const policy = { ...ACTION_RATE_LIMIT_POLICIES.invitation, actorMax: 2, sourceMax: 100, windowMs: 60_000 };
    const app = express();
    app.use(express.json());
    app.post('/x', createActionRateLimiter({ policy, store }), (_req, res) => {
      res.status(200).json({ ok: true });
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      for (let i = 0; i < 2; i++) {
        const ok = await request(base, '/x', { method: 'POST', body: { actor: ACTOR_A } });
        assert.equal(ok.status, 200);
      }
      const blocked = await request(base, '/x', { method: 'POST', body: { actor: ACTOR_A } });
      assert.equal(blocked.status, 429);
      const parsed = JSON.parse(blocked.body);
      assert.equal(parsed.code, 'RATE_LIMIT_EXCEEDED');
      assert.equal(parsed.retryable, true);
      assert.equal(parsed.details.scope, 'actor');
      assert.equal(Number(blocked.headers['retry-after']) > 0, true);
      assert.equal(parsed.retryAfterSeconds > 0, true);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('limits by source as well as actor', async () => {
    const store = new MemoryRateLimitStore();
    const policy = { ...ACTION_RATE_LIMIT_POLICIES.upload, actorMax: 100, sourceMax: 2, windowMs: 60_000 };
    const app = express();
    app.use(express.json());
    app.post('/x', createActionRateLimiter({ policy, store }), (_req, res) => {
      res.status(200).json({ ok: true });
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      // different actors, same source IP -> source limit should trigger
      const a1 = await request(base, '/x', { method: 'POST', body: { actor: ACTOR_A } });
      const a2 = await request(base, '/x', { method: 'POST', body: { actor: ACTOR_B } });
      const a3 = await request(base, '/x', { method: 'POST', body: { actor: ACTOR_A } });
      assert.equal(a1.status, 200);
      assert.equal(a2.status, 200);
      assert.equal(a3.status, 429);
      const parsed = JSON.parse(a3.body);
      assert.equal(parsed.details.scope, 'source');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('does not trust arbitrary forwarded IP headers', async () => {
    const app = express();
    app.use(express.json());
    app.post('/x', createActionRateLimiter({
      policy: { ...ACTION_RATE_LIMIT_POLICIES.sponsorship, sourceMax: 1 },
      store: new MemoryRateLimitStore(),
    }), (_req, res) => res.status(200).json({ ok: true }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const first = await request(base, '/x', { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.1' }, body: { actor: ACTOR_A } });
      const second = await request(base, '/x', { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.2' }, body: { actor: ACTOR_B } });
      assert.equal(first.status, 200);
      assert.equal(second.status, 429);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('fails closed on missing or malformed actor identity', async () => {
    const store = new MemoryRateLimitStore();
    const app = express();
    app.use(express.json());
    app.post(
      '/x',
      createActionRateLimiter({ policy: ACTION_RATE_LIMIT_POLICIES.sponsorship, store }),
      (_req, res) => res.status(200).json({ ok: true }),
    );
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const missing = await request(base, '/x', { method: 'POST', body: { pactId: 'p1' } });
      assert.equal(missing.status, 400);
      assert.equal(JSON.parse(missing.body).code, 'RATE_LIMIT_ACTOR_REQUIRED');

      const malformed = await request(base, '/x', { method: 'POST', body: { actor: 'evil' } });
      assert.equal(malformed.status, 400);
      assert.equal(JSON.parse(malformed.body).code, 'RATE_LIMIT_ACTOR_REQUIRED');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('degrades to local limiting when Redis errors', async () => {
    const brokenRedis = {
      async get() {
        return null;
      },
      async setex() {
        return 'OK';
      },
      async del() {
        return 1;
      },
      async incr() {
        throw new Error('redis down');
      },
      async pexpire() {
        return 0;
      },
      async pttl() {
        return -1;
      },
    };
    const store = new RedisRateLimitStore(brokenRedis);
    const first = await store.consume('actor:invitation:A', 1000, 10);
    assert.equal(first.allowed, true);
    assert.equal(first.degraded, true);
  });

  it('uses distributed Redis counter when Redis is healthy', async () => {
    const counters = new Map<string, number>();
    const redis = {
      async get() {
        return null;
      },
      async setex() {
        return 'OK';
      },
      async del() {
        return 1;
      },
      async incr(key: string) {
        const v = (counters.get(key) ?? 0) + 1;
        counters.set(key, v);
        return v;
      },
      async pexpire() {
        return 1;
      },
      async pttl() {
        return 500;
      },
    };
    const store = createRateLimitStore(redis);
    const a = await store.consume('source:upload:1.2.3.4', 1000, 2);
    const b = await store.consume('source:upload:1.2.3.4', 1000, 2);
    const c = await store.consume('source:upload:1.2.3.4', 1000, 2);
    assert.equal(a.allowed, true);
    assert.equal(b.allowed, true);
    assert.equal(c.allowed, false);
    assert.equal(c.degraded, false);
    assert.equal(c.retryAfterSeconds, 1);
  });
});

describe('protected action routes', () => {
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const app = express();
    app.use(express.json());
    const store = new MemoryRateLimitStore();
    app.use('/api/v1/actions', (req, _res, next) => {
      const address = req.get('x-test-subject');
      if (address) req.auth = { primaryAddress: address, linkedAddresses: [], sessionId: 'test', issuedAt: 0, expiresAt: 9999999999 };
      next();
    }, createProtectedActionsRouter({ store }));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('rejects requests for another wallet', async () => {
    const res = await request(baseUrl, '/api/v1/actions/sponsorships', {
      method: 'POST', headers: { 'x-test-subject': ACTOR_A },
      body: { actor: ACTOR_B, pactId: 'pact-1', asset: 'USDC', amount: '10' },
    });
    assert.equal(res.status, 403);
  });

  it('rejects requests without an authenticated subject', async () => {
    const res = await request(baseUrl, '/api/v1/actions/invitations', {
      method: 'POST', headers: { 'x-test-subject': '' },
      body: { actor: ACTOR_A, invitee: 'example' },
    });
    assert.equal(res.status, 401);
  });

  it('accepts a valid invitation request', async () => {
    const res = await request(baseUrl, '/api/v1/actions/invitations', {
      method: 'POST',
      body: { actor: ACTOR_A, invitee: 'user@example.com', pactId: 'pact-1' },
    });
    assert.equal(res.status, 202);
    const body = JSON.parse(res.body);
    assert.equal(body.action, 'invitation');
    assert.equal(body.status, 'accepted');
    assert.match(body.id, /^act_/);
  });

  it('rejects malformed upload payload (fail closed)', async () => {
    const res = await request(baseUrl, '/api/v1/actions/uploads', {
      method: 'POST',
      body: { actor: ACTOR_A, pactId: 'pact-1', fileName: 'ok.txt', contentType: 'nope', sizeBytes: 12 },
    });
    assert.equal(res.status, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.code, 'INVALID_ACTION_REQUEST');
    assert.equal(body.retryable, false);
  });

  it('rejects sponsorship without actor identity', async () => {
    const res = await request(baseUrl, '/api/v1/actions/sponsorships', {
      method: 'POST',
      body: { pactId: 'pact-1', asset: 'USDC', amount: '10' },
    });
    assert.equal(res.status, 400);
    const body = JSON.parse(res.body);
    // The limiter rejects missing identity before payload validation.
    assert.equal(body.code, 'RATE_LIMIT_ACTOR_REQUIRED');
  });

  it('rate limits sponsorship by actor and returns retry guidance', async () => {
    // Use isolated app with tiny limit to avoid coupling to other tests.
    const app = express();
    app.use(express.json());
    const policyStore = new MemoryRateLimitStore();
    // mount custom-limited route
    app.post(
      '/s',
      createActionRateLimiter({
        policy: { ...ACTION_RATE_LIMIT_POLICIES.sponsorship, actorMax: 1, sourceMax: 100, windowMs: 60_000 },
        store: policyStore,
      }),
      (_req, res) => res.status(202).json({ ok: true }),
    );
    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const ok = await request(base, '/s', {
        method: 'POST',
        body: { actor: ACTOR_B, pactId: 'p', asset: 'USDC', amount: '1' },
      });
      assert.equal(ok.status, 202);
      const blocked = await request(base, '/s', {
        method: 'POST',
        body: { actor: ACTOR_B, pactId: 'p', asset: 'USDC', amount: '1' },
      });
      assert.equal(blocked.status, 429);
      const body = JSON.parse(blocked.body);
      assert.equal(body.code, 'RATE_LIMIT_EXCEEDED');
      assert.equal(body.details.action, 'sponsorship');
      assert.equal(typeof body.retryAfterSeconds, 'number');
      assert.ok(Number(blocked.headers['retry-after']) >= 1);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
