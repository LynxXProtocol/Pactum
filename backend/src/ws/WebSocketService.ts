import { WebSocketServer, WebSocket } from 'ws';
import { Server } from 'http';
import { randomUUID } from 'node:crypto';
import { createRedisClientFromEnv } from '../cache/reputationCache';
import { getCorrelationId } from '../logger/correlation';
import { logger } from '../logger/logger';
import {
  extractTokenFromUrl,
  getSubscriptionSecretFromEnv,
  verifySubscriptionToken,
} from '../payments/subscriptionAuth';
import {
  SubscriptionHub,
  type SubscriberSocket,
  type SubscriptionHubOptions,
} from '../payments/subscriptionHub';
import { SubscriptionHub, type SubscriptionHubOptions, type SubscriberSocket } from '../payments/subscriptionHub';
import { getSubscriptionSecretFromEnv, extractTokenFromUrl, verifySubscriptionToken } from '../payments/subscriptionAuth';

/**
 * Minimal Redis pub/sub surface used by WebSocketService. Injectable so tests
 * (and deployments without Redis in unit runs) do not need a live server.
 */
export interface RedisSubscriberLike {
  subscribe(channel: string, cb?: (err: Error | null) => void): unknown;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  disconnect(): unknown;
}

export interface WebSocketServiceOptions {
  redisSubscriber?: RedisSubscriberLike;
  hub?: SubscriptionHub;
  hubOptions?: SubscriptionHubOptions;
  tokenSecret?: string;
  heartbeatIntervalMs?: number;
  onConnectionCount?: (count: number) => void;
}

const WS_OPEN = 1;
/** WebSocket close code for policy violations (invalid/expired token). */
const CLOSE_POLICY_VIOLATION = 1008;
/** WebSocket close code for server overload / client limit. */
const CLOSE_TRY_AGAIN_LATER = 1013;

function safeSend(ws: WebSocket, frame: Record<string, unknown>): void {
  if (ws.readyState !== WS_OPEN) return;
  try {
    ws.send(JSON.stringify(frame));
  } catch {
    // Socket errors are handled by the close handler; never log frame data.
  }
}

/**
 * Authenticated status subscriptions over `GET /ws?token=***`
 *
 * Compatibility note (PACT-085): the legacy unauthenticated firehose is
 * intentionally removed. A connection without a valid scoped token receives
 * an UNAUTHORIZED error frame and is closed with 1008. Existing clients must
 * obtain a subscription token and send `{type:"subscribe", pacts, since?}`.
 */
export class WebSocketService {
  private wss: WebSocketServer;
  private redisSubscriber: RedisSubscriberLike;
  private pingInterval: NodeJS.Timeout;
  private readonly hub: SubscriptionHub;
  private readonly connectionIds = new Map<WebSocket, string>();
  private readonly tokenSecret?: string;
  private readonly heartbeatIntervalMs: number;
  private readonly onConnectionCount?: (count: number) => void;

  constructor(server: Server, options: WebSocketServiceOptions = {}) {
    this.tokenSecret = options.tokenSecret;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;
    this.onConnectionCount = options.onConnectionCount;
    this.hub = options.hub ?? new SubscriptionHub(options.hubOptions);
    this.redisSubscriber =
      options.redisSubscriber ?? (createRedisClientFromEnv() as unknown as RedisSubscriberLike);

    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      maxPayload: 16 * 1024,
      perMessageDeflate: false,
    });

    this.wss.on('connection', (ws: WebSocket, req) => {
      const secret = this.tokenSecret ?? getSubscriptionSecretFromEnv() ?? undefined;
      const token = extractTokenFromUrl(req.url);
      const auth = verifySubscriptionToken(token, secret);
      if (!auth.ok) {
        // Only the failure code is logged, never the token or its payload.
        logger.warn('WebSocket subscription rejected', { code: auth.code });
        safeSend(ws, { type: 'error', code: 'UNAUTHORIZED', reason: auth.code });
        ws.close(CLOSE_POLICY_VIOLATION, 'unauthorized');
        return;
      }

      const connectionId = auth.claims.jti ?? randomUUID();
      const adapter: SubscriberSocket = {
        get readyState() {
          return ws.readyState;
        },
        send: (data: string) => ws.send(data),
        close: (code?: number, reason?: string) => ws.close(code, reason),
      };

      const registration = this.hub.registerClient({
        connectionId,
        address: auth.claims.sub,
        allowedPacts: auth.claims.pacts,
        socket: adapter,
      });
      if (!registration.ok) {
        logger.warn('WebSocket client limit reached', { code: registration.code });
        safeSend(ws, { type: 'error', code: registration.code });
        ws.close(CLOSE_TRY_AGAIN_LATER, 'client_limit');
        return;
      }

      this.connectionIds.set(ws, connectionId);
      this.onConnectionCount?.(this.connectionIds.size);
      (ws as WebSocket & { isAlive?: boolean }).isAlive = true;

      ws.on('pong', () => {
        (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
        this.hub.recordPong(connectionId);
      });

      ws.on('message', (data) => {
        const text = Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.isBuffer(data)
            ? data.toString('utf8')
            : Buffer.from(data as ArrayBuffer).toString('utf8');
        this.hub.handleClientMessage(connectionId, text);
      });

      ws.on('close', () => {
        this.hub.removeClient(connectionId);
        this.connectionIds.delete(ws);
        this.onConnectionCount?.(this.connectionIds.size);
      });

      ws.on('error', (err) => {
        logger.error('[WebSocket] Connection error', err);
      });
    });

    // Heartbeat: mark overdue clients stale before terminating them so the
    // failure is diagnosable and the client can resume from its last cursor.
    this.pingInterval = setInterval(() => {
      const staleIds = new Set(this.hub.markStale());
      this.wss.clients.forEach((ws) => {
        const id = this.connectionIds.get(ws);
        if (id && staleIds.has(id)) {
          this.hub.removeClient(id);
          this.connectionIds.delete(ws);
          this.onConnectionCount?.(this.connectionIds.size);
          ws.terminate();
          return;
        }
        const alive = (ws as WebSocket & { isAlive?: boolean }).isAlive !== false;
        if (!alive) {
          if (id) {
            this.hub.removeClient(id);
            this.connectionIds.delete(ws);
            this.onConnectionCount?.(this.connectionIds.size);
          }
          ws.terminate();
          return;
        }
        (ws as WebSocket & { isAlive?: boolean }).isAlive = false;
        ws.ping();
      });
    }, this.heartbeatIntervalMs);
    if (typeof this.pingInterval.unref === 'function') {
      this.pingInterval.unref();
    }

    this.redisSubscriber.subscribe('pactum:events', (err?: Error | null) => {
      if (err) {
        logger.error('[WebSocket] Failed to subscribe to redis channel', err);
      } else {
        logger.info('[WebSocket] Subscribed to pactum:events');
      }
    });

    this.redisSubscriber.on('message', (channel: string, message: string) => {
      if (channel === 'pactum:events') {
        // Publish applies validation, authorization and idempotent replay.
        this.hub.publish(message);
      }
    });

    this.redisSubscriber.on('error', (err: Error) => {
      logger.warn('WebSocket Redis subscriber error', { errorName: err.name });
    });

    this.wss.on('close', () => {
      clearInterval(this.pingInterval);
    });
  }

  private broadcast(data: string) {
    let outbound = data;
    const correlationId = getCorrelationId();
    if (correlationId) {
      try {
        const parsed = JSON.parse(data);
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          !parsed.correlationId
        ) {
          outbound = JSON.stringify({ ...parsed, correlationId });
        }
      } catch {
        // Non-JSON payload: broadcast as-is
      }
    }

    this.wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(outbound);
      }
    });
  }

  public close() {
    clearInterval(this.pingInterval);
    this.hub.closeAll();
    try {
      this.redisSubscriber.disconnect();
    } catch {
      // ignore disconnect failures during shutdown
    }
    this.connectionIds.clear();
    this.onConnectionCount?.(0);
    this.wss.close();
  }
}
