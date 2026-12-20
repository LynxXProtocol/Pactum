import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import { WebSocketService, type RedisSubscriberLike } from './WebSocketService';
import { signSubscriptionToken } from '../payments/subscriptionAuth';
import { SubscriptionHub } from '../payments/subscriptionHub';

const SECRET = 'test-secret-for-pactum-subscriptions-32-chars';
const ALICE = 'GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR';
const BOB = 'GCATS5YOVB6ROX2WUNKGNQ2MP3GMXDMKSG2O4N5CLX3A6W4PZGZZI55U';

class FakeRedis implements RedisSubscriberLike {
  private listener?: (channel: string, message: string) => void;
  subscribe() {
    return undefined;
  }
  on(event: string, listener: (...args: any[]) => void) {
    if (event === 'message') this.listener = listener as (channel: string, message: string) => void;
    return this;
  }
  emit(channel: string, message: string) {
    this.listener?.(channel, message);
  }
  disconnect() {
    return undefined;
  }
}

function token(sub: string, pacts: string[], jti: string, secret = SECRET): string {
  return signSubscriptionToken(
    { sub, pacts, exp: Math.floor(Date.now() / 1000) + 300, jti },
    secret,
  );
}

async function startService(options: { maxConnectionsPerAddress?: number } = {}) {
  const server = http.createServer();
  const redis = new FakeRedis();
  const hub = new SubscriptionHub(options);
  const service = new WebSocketService(server, {
    redisSubscriber: redis,
    hub,
    tokenSecret: SECRET,
    heartbeatIntervalMs: 60_000,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return {
    url: `ws://127.0.0.1:${address.port}/ws`,
    redis,
    service,
    close: async () => {
      service.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function openClient(url: string) {
  const ws = new WebSocket(url);
  const frames: Array<Record<string, unknown>> = [];
  ws.on('message', (data) => frames.push(JSON.parse(data.toString()) as Record<string, unknown>));
  return { ws, frames };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('WebSocketService authenticated subscriptions (PACT-085)', () => {
  it('rejects missing or invalid tokens and sends no events', async () => {
    const ctx = await startService();
    try {
      const unauth = openClient(ctx.url);
      await waitFor(() => unauth.frames.length > 0);
      assert.deepEqual(unauth.frames[0], {
        type: 'error',
        code: 'UNAUTHORIZED',
        reason: 'MISSING_TOKEN',
      });
      await waitFor(() => unauth.ws.readyState === WebSocket.CLOSED);

      const bad = openClient(`${ctx.url}?token=garbage`);
      await waitFor(() => bad.frames.length > 0);
      assert.equal(bad.frames[0].code, 'UNAUTHORIZED');
      await waitFor(() => bad.ws.readyState === WebSocket.CLOSED);

      ctx.redis.emit(
        'pactum:events',
        JSON.stringify({ type: 'created', commitmentId: '1', sequence: 1 }),
      );
      assert.equal(unauth.frames.length, 1);
      assert.equal(bad.frames.length, 1);
    } finally {
      await ctx.close();
    }
  });

  it('delivers only authorized pact events and supports resume from cursor', async () => {
    const ctx = await startService();
    try {
      const alice = openClient(`${ctx.url}?token=${token(ALICE, ['1'], 'alice-session')}`);
      await waitFor(() => alice.frames.some((f) => f.type === 'status' && f.state === 'connected'));
      alice.ws.send(JSON.stringify({ type: 'subscribe', pacts: ['1'] }));
      await waitFor(() => alice.frames.some((f) => f.type === 'subscribed'));

      const bob = openClient(`${ctx.url}?token=${token(BOB, ['2'], 'bob-session')}`);
      await waitFor(() => bob.frames.some((f) => f.type === 'status' && f.state === 'connected'));
      bob.ws.send(JSON.stringify({ type: 'subscribe', pacts: ['2'] }));
      await waitFor(() => bob.frames.some((f) => f.type === 'subscribed'));

      ctx.redis.emit(
        'pactum:events',
        JSON.stringify({ type: 'attested', commitmentId: '1', sequence: 20 }),
      );
      ctx.redis.emit(
        'pactum:events',
        JSON.stringify({ type: 'disputed', commitmentId: '2', sequence: 21 }),
      );
      await waitFor(
        () =>
          alice.frames.some((f) => f.sequence === 20) && bob.frames.some((f) => f.sequence === 21),
      );
      assert.equal(
        alice.frames.some((f) => f.sequence === 21),
        false,
      );
      assert.equal(
        bob.frames.some((f) => f.sequence === 20),
        false,
      );

      // Reconnect Alice from cursor 20 after another event arrives.
      alice.ws.close();
      ctx.redis.emit(
        'pactum:events',
        JSON.stringify({ type: 'resolved', commitmentId: '1', sequence: 22 }),
      );
      const aliceAgain = openClient(`${ctx.url}?token=${token(ALICE, ['1'], 'alice-session-2')}`);
      await waitFor(() =>
        aliceAgain.frames.some((f) => f.type === 'status' && f.state === 'connected'),
      );
      aliceAgain.ws.send(
        JSON.stringify({ type: 'subscribe', pacts: ['1'], since: 20, resume: true }),
      );
      await waitFor(() =>
        aliceAgain.frames.some((f) => f.type === 'status' && f.state === 'reconnected'),
      );
      const replayed = aliceAgain.frames.filter((f) => f.sequence !== undefined);
      assert.deepEqual(
        replayed.map((f) => f.sequence),
        [22],
      );
      aliceAgain.ws.close();
    } finally {
      await ctx.close();
    }
  });

  it('reports malformed frames and enforces per-address client limits', async () => {
    const ctx = await startService({ maxConnectionsPerAddress: 1 });
    try {
      const first = openClient(`${ctx.url}?token=${token(ALICE, ['1'], 'a1')}`);
      await waitFor(() => first.frames.some((f) => f.type === 'status' && f.state === 'connected'));
      first.ws.send('not-json');
      await waitFor(() => first.frames.some((f) => f.code === 'INVALID_MESSAGE'));

      const second = openClient(`${ctx.url}?token=${token(ALICE, ['1'], 'a2')}`);
      await waitFor(() => second.frames.length > 0);
      assert.equal(second.frames[0].code, 'TOO_MANY_CONNECTIONS_FOR_ADDRESS');
      first.ws.close();
    } finally {
      await ctx.close();
    }
  });
});
