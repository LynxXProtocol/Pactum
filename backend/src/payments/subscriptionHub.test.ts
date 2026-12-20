import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SubscriptionHub, type SubscriberSocket } from './subscriptionHub';

const ALICE = 'GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR';
const BOB = 'GCATS5YOVB6ROX2WUNKGNQ2MP3GMXDMKSG2O4N5CLX3A6W4PZGZZI55U';

class FakeSocket implements SubscriberSocket {
  readyState = 1;
  frames: Array<Record<string, unknown>> = [];
  closed: Array<{ code?: number; reason?: string }> = [];
  send(data: string) {
    this.frames.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(code?: number, reason?: string) {
    this.readyState = 3;
    this.closed.push({ code, reason });
  }
}

function setup(overrides: ConstructorParameters<typeof SubscriptionHub>[0] = {}) {
  let clock = 10_000;
  const hub = new SubscriptionHub({ now: () => clock, ...overrides });
  return { hub, advance: (ms: number) => (clock += ms) };
}

describe('SubscriptionHub authorization membership (PACT-085)', () => {
  it('rejects unsubscribed users events and out-of-scope subscriptions', () => {
    const { hub } = setup();
    const aliceSocket = new FakeSocket();
    const bobSocket = new FakeSocket();
    hub.registerClient({
      connectionId: 'a',
      address: ALICE,
      allowedPacts: ['1'],
      socket: aliceSocket,
    });
    hub.registerClient({ connectionId: 'b', address: BOB, allowedPacts: ['2'], socket: bobSocket });

    // Alice may not subscribe to Bob's pact; no partial state change.
    assert.equal(
      hub.handleClientMessage('a', JSON.stringify({ type: 'subscribe', pacts: ['2'] })),
      false,
    );
    assert.deepEqual(aliceSocket.frames.at(-1), { type: 'error', code: 'FORBIDDEN' });
    assert.equal(hub.publish({ type: 'attested', commitmentId: '2', sequence: 1 }), 0);

    // Alice subscribes to her own pact and receives only that pact.
    assert.equal(
      hub.handleClientMessage('a', JSON.stringify({ type: 'subscribe', pacts: ['1'] })),
      true,
    );
    assert.equal(hub.publish({ type: 'attested', commitmentId: '1', sequence: 2 }), 1);
    assert.equal(hub.publish({ type: 'attested', commitmentId: '2', sequence: 3 }), 0);
    const events = aliceSocket.frames.filter((f) => f.type === 'attested');
    assert.equal(events.length, 1);
    assert.equal(events[0].commitmentId, '1');
    assert.equal(bobSocket.frames.filter((f) => f.type === 'attested').length, 0);
  });

  it('fails closed on malformed input and unsupported messages', () => {
    const { hub } = setup();
    const socket = new FakeSocket();
    hub.registerClient({ connectionId: 'c', address: ALICE, allowedPacts: ['1'], socket });
    for (const raw of [
      '',
      'not-json',
      '[]',
      JSON.stringify({ type: 'subscribe', pacts: '1' }),
      JSON.stringify({ type: 'subscribe', pacts: ['1'], since: -1 }),
      JSON.stringify({ type: 'subscribe', pacts: ['1'], since: 1.5 }),
      JSON.stringify({ type: 'drop_all' }),
    ]) {
      assert.equal(hub.handleClientMessage('c', raw), false);
    }
    assert.ok(socket.frames.some((f) => f.code === 'INVALID_MESSAGE'));
    assert.ok(socket.frames.some((f) => f.code === 'UNSUPPORTED_MESSAGE'));
    assert.equal(hub.getStats().subscriptions, 0);
  });

  it('is idempotent for duplicate event sequences and ignores malformed events', () => {
    const { hub } = setup();
    const socket = new FakeSocket();
    hub.registerClient({ connectionId: 'c', address: ALICE, allowedPacts: ['1'], socket });
    hub.handleClientMessage('c', JSON.stringify({ type: 'subscribe', pacts: ['1'] }));
    assert.equal(hub.publish({ type: 'attested', commitmentId: '1', sequence: 5 }), 1);
    assert.equal(hub.publish({ type: 'attested', commitmentId: '1', sequence: 5 }), 0);
    assert.equal(hub.publish('broken'), 0);
    assert.equal(hub.publish({ type: 'attested', sequence: 6 }), 0);
    assert.equal(hub.publish({ type: 'attested', commitmentId: '1', sequence: -2 }), 0);
    assert.equal(socket.frames.filter((f) => f.type === 'attested').length, 1);
  });
});

describe('SubscriptionHub reconnect and limits (PACT-085)', () => {
  it('replays events from the last observed position', () => {
    const { hub } = setup();
    const first = new FakeSocket();
    hub.registerClient({ connectionId: 'c', address: ALICE, allowedPacts: ['1'], socket: first });
    hub.handleClientMessage('c', JSON.stringify({ type: 'subscribe', pacts: ['1'] }));
    hub.publish({ type: 'created', commitmentId: '1', sequence: 10 });
    hub.publish({ type: 'attested', commitmentId: '1', sequence: 11 });
    // First connection observed cursor 11 (both events).
    assert.equal(first.frames.filter((f) => f.sequence !== undefined).length, 2);

    const second = new FakeSocket();
    const reg = hub.registerClient({
      connectionId: 'c',
      address: ALICE,
      allowedPacts: ['1'],
      socket: second,
    });
    assert.equal(reg.ok, true);
    if (reg.ok) assert.equal(reg.reconnected, true);
    // Reconnect from cursor 10: only sequence 11 should replay.
    hub.handleClientMessage(
      'c',
      JSON.stringify({ type: 'subscribe', pacts: ['1'], since: 10, resume: true }),
    );
    const replayed = second.frames.filter((f) => f.sequence !== undefined);
    assert.equal(replayed.length, 1);
    assert.equal(replayed[0].sequence, 11);
    const status = second.frames.find((f) => f.type === 'status' && f.state === 'reconnected');
    assert.ok(status);
    assert.equal(status?.from, 10);
    assert.equal(status?.to, 11);
  });

  it('reports stale status when the cursor predates the retained buffer', () => {
    const { hub } = setup({ eventBufferSize: 2 });
    for (let seq = 1; seq <= 5; seq++) {
      hub.publish({ type: 'created', commitmentId: '1', sequence: seq });
    }
    const socket = new FakeSocket();
    hub.registerClient({ connectionId: 'c', address: ALICE, allowedPacts: ['1'], socket });
    hub.handleClientMessage(
      'c',
      JSON.stringify({ type: 'subscribe', pacts: ['1'], since: 0, resume: true }),
    );
    assert.ok(socket.frames.some((f) => f.type === 'status' && f.state === 'stale'));
    assert.ok(
      socket.frames.some(
        (f) => f.type === 'status' && f.state === 'stale' && f.reason === 'CURSOR_EXPIRED',
      ),
    );
    const replayed = socket.frames.filter((f) => f.sequence !== undefined);
    assert.deepEqual(
      replayed.map((f) => f.sequence),
      [4, 5],
    );
  });

  it('limits concurrent connections globally and per address', () => {
    const { hub } = setup({ maxConnections: 2, maxConnectionsPerAddress: 1 });
    const a = new FakeSocket();
    assert.equal(
      hub.registerClient({ connectionId: 'a1', address: ALICE, allowedPacts: ['1'], socket: a }).ok,
      true,
    );
    const duplicate = new FakeSocket();
    assert.deepEqual(
      hub.registerClient({
        connectionId: 'a2',
        address: ALICE,
        allowedPacts: ['1'],
        socket: duplicate,
      }),
      { ok: false, code: 'TOO_MANY_CONNECTIONS_FOR_ADDRESS' },
    );
    const b = new FakeSocket();
    assert.equal(
      hub.registerClient({ connectionId: 'b1', address: BOB, allowedPacts: ['2'], socket: b }).ok,
      true,
    );
    const c = new FakeSocket();
    assert.deepEqual(
      hub.registerClient({ connectionId: 'c1', address: ALICE, allowedPacts: ['3'], socket: c }),
      { ok: false, code: 'TOO_MANY_CONNECTIONS' },
    );
  });

  it('reports stale clients after missed heartbeats', () => {
    let clock = 1_000;
    const hub = new SubscriptionHub({ now: () => clock, staleAfterMs: 5_000 });
    const socket = new FakeSocket();
    hub.registerClient({ connectionId: 'c', address: ALICE, allowedPacts: ['1'], socket });
    clock += 4_000;
    assert.deepEqual(hub.markStale(), []);
    clock += 2_000;
    assert.deepEqual(hub.markStale(), ['c']);
    assert.equal(hub.isStale('c'), true);
    assert.ok(socket.frames.some((f) => f.type === 'status' && f.state === 'stale'));
    hub.recordPong('c');
    assert.equal(hub.isStale('c'), false);
  });
});
