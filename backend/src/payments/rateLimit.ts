/**
 * Distributed action-specific rate limiting for Payment Pacts (PACT-083).
 *
 * - Rate-limits by validated actor and network source (IP) so abuse is capped
 *   per identity and per origin.
 * - Uses Redis when available for distributed enforcement across processes.
 * - Degrades to process-local limiting when Redis is unavailable, and marks the
 *   response with `X-RateLimit-Degraded: local` so operators can detect it.
 * - Returns retry guidance (`Retry-After`, JSON `retryAfterSeconds`) on 429.
 *
 * This module intentionally fails closed on malformed/unsupported identity
 * input: callers must supply a validated actor id; requests with missing or
 * invalid actor identity are rejected before the protected action runs.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Minimal Redis-like surface used by the distributed limiter. */
export interface RateLimitRedisClient {
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<unknown>;
  pttl(key: string): Promise<number>;
}

type LogLike = { warn: (msg: string, ctx?: unknown) => void; error: (msg: string, err?: unknown, ctx?: unknown) => void };
const log: LogLike = {
  warn: (msg, ctx) => console.warn(`[rate-limit] ${msg}`, ctx ?? ''),
  error: (msg, err, ctx) => console.error(`[rate-limit] ${msg}`, err ?? '', ctx ?? ''),
};

export const STELLAR_ACTOR = /^[GC][A-Z2-7]{55}$/u;
export const SAFE_ACTOR_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/u;

const SWEEP_INTERVAL_MS = 60_000;

export type RateLimitAction = 'invitation' | 'upload' | 'sponsorship';

export interface ActionRateLimitPolicy {
  action: RateLimitAction;
  /** Max requests per actor within the window. */
  actorMax: number;
  /** Max requests per network source within the window. */
  sourceMax: number;
  windowMs: number;
  message: string;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
  bucket: 'actor' | 'source';
  degraded: boolean;
}

export interface RateLimitStore {
  consume(key: string, windowMs: number, max: number): Promise<RateLimitDecision>;
}

interface ConsumeState {
  count: number;
  resetAtMs: number;
}

function decision(
  bucket: 'actor' | 'source',
  limit: number,
  state: ConsumeState,
  now: number,
  degraded: boolean,
): RateLimitDecision {
  const remaining = Math.max(0, limit - state.count);
  const retryAfterSeconds = Math.max(1, Math.ceil((state.resetAtMs - now) / 1000));
  return {
    allowed: state.count <= limit,
    limit,
    remaining,
    resetAtMs: state.resetAtMs,
    retryAfterSeconds,
    bucket,
    degraded,
  };
}

/** Process-local sliding/fixed-window fallback. Safe only within one process. */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, ConsumeState>();
  private lastSweep = 0;

  async consume(key: string, windowMs: number, max: number): Promise<RateLimitDecision> {
    const now = Date.now();
    this.sweep(now);
    const existing = this.entries.get(key);
    const state: ConsumeState =
      existing && existing.resetAtMs > now
        ? { count: existing.count + 1, resetAtMs: existing.resetAtMs }
        : { count: 1, resetAtMs: now + windowMs };
    this.entries.set(key, state);
    const bucket: 'actor' | 'source' = key.startsWith('source:') ? 'source' : 'actor';
    return decision(bucket, max, state, now, false);
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < SWEEP_INTERVAL_MS) return;
    this.lastSweep = now;
    for (const [key, value] of this.entries) {
      if (value.resetAtMs <= now) this.entries.delete(key);
    }
  }
}

/**
 * Redis-backed fixed window counter.
 *
 * Uses INCR + PEXPIRE so the limit is shared across processes. On Redis errors
 * it delegates to the local fallback store and marks decisions as degraded.
 */
export class RedisRateLimitStore implements RateLimitStore {
  private readonly fallback = new MemoryRateLimitStore();

  constructor(private readonly redis: RateLimitRedisClient) {}

  async consume(key: string, windowMs: number, max: number): Promise<RateLimitDecision> {
    const now = Date.now();
    const redisKey = `ratelimit:${key}`;
    try {
      const client = this.redis;
      const count = await client.incr(redisKey);
      let ttlMs = await client.pttl(redisKey);
      if (count === 1 || ttlMs < 0) {
        await client.pexpire(redisKey, windowMs);
        ttlMs = windowMs;
      }
      const resetAtMs = now + Math.max(1, ttlMs);
      const bucket: 'actor' | 'source' = key.startsWith('source:') ? 'source' : 'actor';
      return decision(bucket, max, { count, resetAtMs }, now, false);
    } catch (error) {
      log.warn('Rate limit Redis unavailable; using local degraded limiter', {
        key: redisKey,
        error: error instanceof Error ? error.message : String(error),
      });
      const degraded = await this.fallback.consume(key, windowMs, max);
      return { ...degraded, degraded: true };
    }
  }
}

export function createRateLimitStore(redis?: unknown): RateLimitStore {
  if (!redis) return new MemoryRateLimitStore();
  const candidate = redis as { incr?: unknown; pexpire?: unknown; pttl?: unknown };
  if (
    typeof candidate.incr === 'function' &&
    typeof candidate.pexpire === 'function' &&
    typeof candidate.pttl === 'function'
  ) {
    return new RedisRateLimitStore(candidate as RateLimitRedisClient);
  }
  return new MemoryRateLimitStore();
}

export function clientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return first || req.socket.remoteAddress || 'unknown';
}

export function normalizeActor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (STELLAR_ACTOR.test(trimmed)) return trimmed.toUpperCase();
  if (SAFE_ACTOR_ID.test(trimmed)) return trimmed;
  return null;
}

export function actorFromRequest(req: Request): string | null {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const headerActor = req.get('x-actor-id') ?? req.get('x-stellar-address');
  return (
    normalizeActor(body.actor) ||
    normalizeActor(body.issuer) ||
    normalizeActor(body.partyA) ||
    normalizeActor(headerActor)
  );
}

function setRateHeaders(res: Response, decisionResult: RateLimitDecision, policy: ActionRateLimitPolicy): void {
  res.set('X-RateLimit-Limit', String(decisionResult.limit));
  res.set('X-RateLimit-Remaining', String(Math.max(0, decisionResult.remaining)));
  res.set('X-RateLimit-Reset', String(Math.ceil(decisionResult.resetAtMs / 1000)));
  res.set('X-RateLimit-Action', policy.action);
  res.set('X-RateLimit-Scope', decisionResult.bucket);
  if (decisionResult.degraded) {
    res.set('X-RateLimit-Degraded', 'local');
  }
}

function deny(
  res: Response,
  status: number,
  code: string,
  message: string,
  options: {
    retryAfterSeconds?: number;
    details?: Record<string, string | number | boolean>;
    degraded?: boolean;
  } = {},
): void {
  if (options.retryAfterSeconds !== undefined) {
    res.set('Retry-After', String(options.retryAfterSeconds));
  }
  if (options.degraded) {
    res.set('X-RateLimit-Degraded', 'local');
  }
  res.status(status).json({
    error: status === 429 ? 'Too Many Requests' : 'Bad Request',
    code,
    message,
    retryable: status === 429,
    ...(options.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: options.retryAfterSeconds }
      : {}),
    ...(options.details ? { details: options.details } : {}),
  });
}

export interface ActionRateLimiterOptions {
  policy: ActionRateLimitPolicy;
  store: RateLimitStore;
  getActor?: (req: Request) => string | null;
  getSource?: (req: Request) => string;
}

/**
 * Creates middleware enforcing an action-specific limit by actor and by source.
 * Actor identity is required; missing/invalid actor input fails closed with 400.
 */
export function createActionRateLimiter(options: ActionRateLimiterOptions): RequestHandler {
  const getActor = options.getActor ?? actorFromRequest;
  const getSource = options.getSource ?? clientIp;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const actor = getActor(req);
    if (!actor) {
      deny(
        res,
        400,
        'RATE_LIMIT_ACTOR_REQUIRED',
        'A valid actor identity is required for this action.',
        {
          details: { action: options.policy.action, field: 'actor' },
        },
      );
      return;
    }

    const source = getSource(req) || 'unknown';
    const actorKey = `actor:${options.policy.action}:${actor}`;
    const sourceKey = `source:${options.policy.action}:${source}`;

    try {
      const [actorDecision, sourceDecision] = await Promise.all([
        options.store.consume(actorKey, options.policy.windowMs, options.policy.actorMax),
        options.store.consume(sourceKey, options.policy.windowMs, options.policy.sourceMax),
      ]);

      const blocking = !actorDecision.allowed
        ? actorDecision
        : !sourceDecision.allowed
          ? sourceDecision
          : null;
      const visible = blocking ?? (actorDecision.remaining <= sourceDecision.remaining ? actorDecision : sourceDecision);
      // Preserve the most restrictive scope in headers.
      const headerDecision = visible;
      setRateHeaders(res, headerDecision, options.policy);

      if (blocking) {
        deny(res, 429, 'RATE_LIMIT_EXCEEDED', options.policy.message, {
          retryAfterSeconds: blocking.retryAfterSeconds,
          details: {
            action: options.policy.action,
            scope: blocking.bucket,
            limit: blocking.limit,
            windowMs: options.policy.windowMs,
          },
          degraded: actorDecision.degraded || sourceDecision.degraded,
        });
        return;
      }

      // Attach decision for downstream diagnostics without exposing private data.
      (res.locals as Record<string, unknown>).rateLimit = {
        action: options.policy.action,
        actorScopeRemaining: actorDecision.remaining,
        sourceScopeRemaining: sourceDecision.remaining,
        degraded: actorDecision.degraded || sourceDecision.degraded,
      };

      next();
    } catch (error) {
      // Cache/store failure: fail closed for this protected action class.
      log.error('Rate limit evaluation failed closed', error, {
        action: options.policy.action,
      });
      deny(
        res,
        503,
        'RATE_LIMIT_UNAVAILABLE',
        'Rate limiting is temporarily unavailable. Please retry later.',
        { retryAfterSeconds: Math.ceil(options.policy.windowMs / 1000) },
      );
    }
  };
}

export const ACTION_RATE_LIMIT_POLICIES: Record<RateLimitAction, ActionRateLimitPolicy> = {
  invitation: {
    action: 'invitation',
    actorMax: 20,
    sourceMax: 40,
    windowMs: 60 * 60 * 1000,
    message:
      'Too many invitations for this actor or network source. Please retry after the rate limit window resets.',
  },
  upload: {
    action: 'upload',
    actorMax: 30,
    sourceMax: 60,
    windowMs: 15 * 60 * 1000,
    message:
      'Too many uploads for this actor or network source. Please retry after the rate limit window resets.',
  },
  sponsorship: {
    action: 'sponsorship',
    actorMax: 10,
    sourceMax: 20,
    windowMs: 60 * 60 * 1000,
    message:
      'Too many sponsorship requests for this actor or network source. Please retry after the rate limit window resets.',
  },
};
