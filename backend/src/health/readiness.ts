/**
 * Dependency readiness for the Pactum backend services.
 *
 * The API and the background workers both depend on TimescaleDB (required) and,
 * when configured, the Redis cluster used for the reputation/attestor caches.
 * `docker-compose.yml` gates dependent services on these checks via
 * `healthcheck` + `depends_on: { condition: service_healthy }`, so a failed
 * Redis initialization must *not* be reported as a successful readiness state.
 *
 * Design notes / interface assumptions:
 *
 * - Readiness is **fail-closed**: a dependency is only reported `ok` when its
 *   probe resolves. A probe that rejects or exceeds the per-check timeout is
 *   reported `down`, which makes the overall report `not_ready`.
 * - Redis is an *optional* dependency: an unconfigured deployment legitimately
 *   serves every request straight from PostgreSQL (see `backend/.env.example`).
 *   Callers therefore pass `undefined` for `redis` when it is not configured,
 *   and the check is reported as `skipped` rather than `down`. When Redis *is*
 *   configured, an unreachable cluster is reported `down` — a configured-but-
 *   broken dependency must not masquerade as ready.
 * - The report exposes only status strings, never connection details or
 *   credential material, so it is safe to log and to serve from `/ready`.
 *
 * The module is intentionally dependency-light and framework-agnostic so both
 * the Express API (`src/index.ts`) and the workers (`src/workers/*`) can reuse
 * it with their own clients.
 */

/**
 * Outcome of a single dependency probe.
 *
 * - `ok`      – the probe resolved within the timeout.
 * - `down`    – the probe rejected or timed out.
 * - `skipped` – the dependency is optional and was not configured.
 */
export type DependencyStatus = 'ok' | 'down' | 'skipped';

export interface ReadinessChecks {
  redis: DependencyStatus;
  postgres: DependencyStatus;
}

export interface ReadinessReport {
  /** True only when no required dependency is `down`. */
  ready: boolean;
  checks: ReadinessChecks;
}

export interface ReadinessOptions {
  /**
   * Probes the Redis cluster. Omit when Redis is not configured, in which case
   * the check is reported as `skipped` (optional dependency).
   */
  redis?: () => Promise<void>;
  /** Probes PostgreSQL/TimescaleDB. Required. */
  postgres: () => Promise<void>;
  /** Per-check timeout in milliseconds. Default: 2000. */
  timeoutMs?: number;
}

export interface ReadinessResponse {
  statusCode: number;
  body: {
    status: 'ready' | 'not_ready';
    checks: ReadinessChecks;
    timestamp: string;
  };
}

export const DEFAULT_READINESS_TIMEOUT_MS = 2000;

/**
 * Races a probe against a timeout. Rejects (never resolves) on timeout so the
 * caller can map any rejection to `down`.
 */
function withTimeout(probe: () => Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('readiness probe timed out')),
      timeoutMs,
    );
    probe().then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function runProbe(probe: () => Promise<void>, timeoutMs: number): Promise<DependencyStatus> {
  try {
    await withTimeout(probe, timeoutMs);
    return 'ok';
  } catch {
    return 'down';
  }
}

/**
 * Checks every dependency concurrently and returns a fail-closed report.
 */
export async function checkReadiness(options: ReadinessOptions): Promise<ReadinessReport> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('readiness timeoutMs must be a positive number');
  }

  const [postgres, redis] = await Promise.all([
    runProbe(options.postgres, timeoutMs),
    options.redis ? runProbe(options.redis, timeoutMs) : Promise.resolve<DependencyStatus>('skipped'),
  ]);

  const ready = postgres === 'ok' && redis !== 'down';
  return { ready, checks: { redis, postgres } };
}

/**
 * Maps a readiness report to the HTTP status/body served by `GET /ready`.
 * `ready` -> 200, `not_ready` -> 503 (so Compose, Kubernetes and load balancers
 * all read the same signal).
 */
export function toReadinessResponse(
  report: ReadinessReport,
  now: Date = new Date(),
): ReadinessResponse {
  return {
    statusCode: report.ready ? 200 : 503,
    body: {
      status: report.ready ? 'ready' : 'not_ready',
      checks: report.checks,
      timestamp: now.toISOString(),
    },
  };
}
