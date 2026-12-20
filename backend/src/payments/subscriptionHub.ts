/**
 * Authorization, replay and client-limit state for authenticated status
 * subscriptions (PACT-085 / issue #436).
 *
 * The hub is transport agnostic so it can be unit tested without Redis or a
 * live socket. All decisions fail closed: malformed frames never change state,
 * unauthorized pact ids are rejected as a whole, and events are only delivered
 * to clients whose signed token scope and subscription both include the pact.
 */

export interface SubscriberSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface SubscriptionHubOptions {
  maxConnections?: number;
  maxConnectionsPerAddress?: number;
  maxSubscriptionsPerConnection?: number;
  eventBufferSize?: number;
  staleAfterMs?: number;
  now?: () => number;
}

export interface RegisterClientInput {
  connectionId: string;
  address: string;
  allowedPacts: string[];
  socket: SubscriberSocket;
}

export type RegisterClientResult =
  | { ok: true; connectionId: string; reconnected: boolean }
  | { ok: false; code: 'TOO_MANY_CONNECTIONS' | 'TOO_MANY_CONNECTIONS_FOR_ADDRESS' };

interface ClientState {
  connectionId: string;
  address: string;
  allowedPacts: Set<string>;
  subscribed: Set<string>;
  socket: SubscriberSocket;
  cursor: number;
  lastSeenAt: number;
  stale: boolean;
  subscribedOnce: boolean;
}

interface RetainedEvent {
  pactId: string;
  sequence: number;
  payload: string;
}

export interface HubStats {
  connections: number;
  staleConnections: number;
  subscriptions: number;
  retainedEvents: number;
}

const OPEN = 1;
const MAX_MESSAGE_BYTES = 16 * 1024;
const PACT_ID = /^[A-Za-z0-9:_.-]{1,128}$/;
const MAX_PACTS_PER_SUBSCRIBE = 100;

function sendFrame(client: ClientState, frame: Record<string, unknown>): void {
  if (client.socket.readyState !== OPEN) return;
  try {
    client.socket.send(JSON.stringify(frame));
  } catch {
    // A failed send is handled by the socket close path; never log payloads.
  }
}

export class SubscriptionHub {
  private readonly clients = new Map<string, ClientState>();
  private readonly buffers = new Map<string, RetainedEvent[]>();
  private readonly maxConnections: number;
  private readonly maxConnectionsPerAddress: number;
  private readonly maxSubscriptionsPerConnection: number;
  private readonly eventBufferSize: number;
  private readonly staleAfterMs: number;
  private readonly now: () => number;

  constructor(options: SubscriptionHubOptions = {}) {
    this.maxConnections = options.maxConnections ?? 500;
    this.maxConnectionsPerAddress = options.maxConnectionsPerAddress ?? 5;
    this.maxSubscriptionsPerConnection = options.maxSubscriptionsPerConnection ?? 50;
    this.eventBufferSize = Math.max(1, options.eventBufferSize ?? 200);
    this.staleAfterMs = options.staleAfterMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  public registerClient(input: RegisterClientInput): RegisterClientResult {
    if (!this.clients.has(input.connectionId)) {
      if (this.clients.size >= this.maxConnections) {
        // Reclaim explicitly stale slots before rejecting a new client.
        this.reclaimStale();
      }
      if (this.clients.size >= this.maxConnections) {
        return { ok: false, code: 'TOO_MANY_CONNECTIONS' };
      }
      const forAddress = Array.from(this.clients.values()).filter(
        (c) => c.address === input.address,
      ).length;
      if (forAddress >= this.maxConnectionsPerAddress) {
        this.reclaimStale();
      }
      const forAddressAfter = Array.from(this.clients.values()).filter(
        (c) => c.address === input.address,
      ).length;
      if (forAddressAfter >= this.maxConnectionsPerAddress) {
        return { ok: false, code: 'TOO_MANY_CONNECTIONS_FOR_ADDRESS' };
      }
    }

    const existing = this.clients.get(input.connectionId);
    const reconnected = Boolean(existing);
    if (existing) {
      // Reconnect replaces the old socket for the same session id; close it
      // without sending it any further events.
      if (existing.socket !== input.socket && existing.socket.readyState === OPEN) {
        try {
          existing.socket.close(4001, 'replaced_by_reconnect');
        } catch {
          // ignore
        }
      }
      existing.socket = input.socket;
      existing.address = input.address;
      existing.allowedPacts = new Set(input.allowedPacts);
      existing.lastSeenAt = this.now();
      existing.stale = false;
      existing.subscribed = new Set(
        Array.from(existing.subscribed).filter((id) => existing.allowedPacts.has(id)),
      );
    } else {
      this.clients.set(input.connectionId, {
        connectionId: input.connectionId,
        address: input.address,
        allowedPacts: new Set(input.allowedPacts),
        subscribed: new Set(),
        socket: input.socket,
        cursor: 0,
        lastSeenAt: this.now(),
        stale: false,
        subscribedOnce: false,
      });
    }

    const client = this.clients.get(input.connectionId)!;
    sendFrame(client, {
      type: 'status',
      state: reconnected ? 'reconnecting' : 'connected',
      connectionId: client.connectionId,
    });
    return { ok: true, connectionId: client.connectionId, reconnected };
  }

  public removeClient(connectionId: string): void {
    this.clients.delete(connectionId);
  }

  public recordPong(connectionId: string): void {
    const client = this.clients.get(connectionId);
    if (!client) return;
    client.lastSeenAt = this.now();
    client.stale = false;
  }

  /**
   * Marks connections whose heartbeat is overdue as stale and reports this to
   * the client. Returns the ids that are now stale.
   */
  public markStale(): string[] {
    const now = this.now();
    const staleIds: string[] = [];
    for (const client of this.clients.values()) {
      if (!client.stale && now - client.lastSeenAt >= this.staleAfterMs) {
        client.stale = true;
        staleIds.push(client.connectionId);
        sendFrame(client, {
          type: 'status',
          state: 'stale',
          connectionId: client.connectionId,
          reason: 'HEARTBEAT_TIMEOUT',
        });
      }
    }
    return staleIds;
  }

  private reclaimStale(): void {
    for (const [id, client] of this.clients) {
      if (this.now() - client.lastSeenAt >= this.staleAfterMs) {
        this.clients.delete(id);
        try {
          client.socket.close(4000, 'stale');
        } catch {
          // ignore
        }
      }
    }
  }

  public isStale(connectionId: string): boolean {
    return this.clients.get(connectionId)?.stale ?? false;
  }

  /**
   * Handles a decoded client frame. Returns true when the frame was a valid
   * subscription request that was authorized, false otherwise. Never throws.
   */
  public handleClientMessage(connectionId: string, raw: string): boolean {
    const client = this.clients.get(connectionId);
    if (!client) return false;
    client.lastSeenAt = this.now();
    client.stale = false;

    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_MESSAGE_BYTES) {
      sendFrame(client, { type: 'error', code: 'INVALID_MESSAGE' });
      return false;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      sendFrame(client, { type: 'error', code: 'INVALID_MESSAGE' });
      return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendFrame(client, { type: 'error', code: 'INVALID_MESSAGE' });
      return false;
    }
    const message = parsed as Record<string, unknown>;

    if (message.type === 'ping') {
      sendFrame(client, {
        type: 'status',
        state: client.stale ? 'stale' : 'connected',
        connectionId: client.connectionId,
      });
      return false;
    }

    if (message.type !== 'subscribe') {
      sendFrame(client, { type: 'error', code: 'UNSUPPORTED_MESSAGE' });
      return false;
    }

    const pacts = message.pacts;
    if (
      !Array.isArray(pacts) ||
      pacts.length === 0 ||
      pacts.length > MAX_PACTS_PER_SUBSCRIBE ||
      !pacts.every((p) => typeof p === 'string' && PACT_ID.test(p))
    ) {
      sendFrame(client, { type: 'error', code: 'INVALID_MESSAGE' });
      return false;
    }

    const requested = Array.from(new Set(pacts as string[]));
    // Authorization is all-or-nothing: never partially subscribe a request
    // that includes a pact outside the signed token scope.
    if (requested.some((id) => !client.allowedPacts.has(id))) {
      sendFrame(client, { type: 'error', code: 'FORBIDDEN' });
      return false;
    }

    const sinceRaw = message.since;
    let since: number | undefined;
    if (sinceRaw !== undefined) {
      if (
        typeof sinceRaw !== 'number' ||
        !Number.isSafeInteger(sinceRaw) ||
        sinceRaw < 0
      ) {
        sendFrame(client, { type: 'error', code: 'INVALID_MESSAGE' });
        return false;
      }
      since = sinceRaw;
    }

    const resume = message.resume === true || since !== undefined;
    const wasSubscribed = client.subscribedOnce;
    if (client.subscribed.size + requested.length > this.maxSubscriptionsPerConnection) {
      if (requested.some((id) => !client.subscribed.has(id))) {
        sendFrame(client, { type: 'error', code: 'SUBSCRIPTION_LIMIT' });
        return false;
      }
    }

    client.subscribed = new Set(requested);
    client.subscribedOnce = true;

    const rollover = this.rolloverSince(requested, since);
    const replay = this.collectReplay(requested, since ?? undefined);
    for (const event of replay) {
      if (client.socket.readyState === OPEN) {
        try {
          client.socket.send(event.payload);
        } catch {
          // ignore send failures
        }
      }
    }

    const cursor = Math.max(rollover.latestSequence, replay.length > 0 ? replay[replay.length - 1].sequence : 0);
    client.cursor = cursor;

    const isReconnect = resume && (wasSubscribed || message.resume === true);
    if (isReconnect) {
      sendFrame(client, {
        type: 'status',
        state: rollover.cursorExpired ? 'stale' : 'reconnected',
        connectionId: client.connectionId,
        reason: rollover.cursorExpired ? 'CURSOR_EXPIRED' : undefined,
        from: since ?? null,
        to: cursor,
        pacts: requested,
        replayCount: replay.length,
      });
    } else {
      sendFrame(client, {
        type: 'subscribed',
        pacts: requested,
        cursor,
        replayCount: replay.length,
        stale: rollover.cursorExpired,
      });
      sendFrame(client, {
        type: 'status',
        state: 'subscribed',
        connectionId: client.connectionId,
        pacts: requested,
      });
    }
    return true;
  }

  private rolloverSince(pacts: string[], since?: number): {
    cursorExpired: boolean;
    latestSequence: number;
  } {
    let latestSequence = 0;
    let cursorExpired = false;
    for (const pactId of pacts) {
      const buffer = this.buffers.get(pactId) ?? [];
      if (buffer.length === 0) continue;
      const newest = buffer[buffer.length - 1].sequence;
      latestSequence = Math.max(latestSequence, newest);
      if (since === undefined) continue;
      const oldest = buffer[0].sequence;
      // Sequence numbers are ledger-global and can skip, so expiry means the
      // requested cursor is older than the oldest event still buffered and
      // that buffer is full (older positions may already be evicted).
      if (buffer.length >= this.eventBufferSize && since < oldest - 1) {
        cursorExpired = true;
      }
    }
    return { cursorExpired, latestSequence };
  }

  private collectReplay(pacts: string[], since?: number): RetainedEvent[] {
    if (since === undefined) return [];
    const byKey = new Map<string, RetainedEvent>();
    for (const pactId of pacts) {
      for (const event of this.buffers.get(pactId) ?? []) {
        if (event.sequence > since) {
          byKey.set(`${event.pactId}:${event.sequence}`, event);
        }
      }
    }
    return Array.from(byKey.values()).sort((a, b) =>
      a.sequence === b.sequence ? a.pactId.localeCompare(b.pactId) : a.sequence - b.sequence,
    );
  }

  /**
   * Accepts a raw Redis/indexer event, validates it, retains it for replay and
   * delivers it only to authorized subscribers. Returns the number of sockets
   * it was delivered to. Duplicate sequence numbers for the same pact are
   * idempotent (they are not retained or delivered twice).
   */
  public publish(raw: string | Record<string, unknown>): number {
    let event: Record<string, unknown>;
    if (typeof raw === 'string') {
      if (raw.length === 0 || raw.length > 64 * 1024) return 0;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
        event = parsed as Record<string, unknown>;
      } catch {
        return 0;
      }
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      event = raw;
    } else {
      return 0;
    }

    const rawId = event.commitmentId;
    if (typeof rawId !== 'string' && typeof rawId !== 'number') return 0;
    const pactId = String(rawId);
    if (!PACT_ID.test(pactId)) return 0;
    if (typeof event.type !== 'string' || event.type.length === 0) return 0;

    let sequence: number | undefined;
    if (event.sequence !== undefined) {
      if (
        typeof event.sequence !== 'number' ||
        !Number.isSafeInteger(event.sequence) ||
        event.sequence < 0
      ) {
        return 0;
      }
      sequence = event.sequence;
    }

    const buffer = this.buffers.get(pactId) ?? [];
    const lastSequence = buffer.length > 0 ? buffer[buffer.length - 1].sequence : 0;
    if (sequence === undefined) {
      sequence = lastSequence + 1;
    } else if (buffer.some((e) => e.sequence === sequence)) {
      // Idempotent: already retained and fanned out.
      return 0;
    }

    const normalized = { ...event, commitmentId: pactId, sequence };
    // Never forward address/party fields outside the subscribed contract.
    const payload = JSON.stringify(normalized);
    const retained: RetainedEvent = { pactId, sequence, payload };

    buffer.push(retained);
    while (buffer.length > this.eventBufferSize) buffer.shift();
    this.buffers.set(pactId, buffer);

    let delivered = 0;
    for (const client of this.clients.values()) {
      if (!client.subscribed.has(pactId) || !client.allowedPacts.has(pactId)) continue;
      if (sequence <= client.cursor) continue;
      if (client.socket.readyState !== OPEN) continue;
      try {
        client.socket.send(payload);
        client.cursor = sequence;
        delivered++;
      } catch {
        // ignore send failures
      }
    }
    return delivered;
  }

  public getStats(): HubStats {
    let staleConnections = 0;
    let subscriptions = 0;
    for (const client of this.clients.values()) {
      if (client.stale) staleConnections++;
      subscriptions += client.subscribed.size;
    }
    let retainedEvents = 0;
    for (const buffer of this.buffers.values()) retainedEvents += buffer.length;
    return {
      connections: this.clients.size,
      staleConnections,
      subscriptions,
      retainedEvents,
    };
  }

  public closeAll(): void {
    for (const client of this.clients.values()) {
      try {
        client.socket.close(1001, 'server_shutdown');
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }
}
