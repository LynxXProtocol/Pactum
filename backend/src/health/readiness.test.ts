/**
 * Tests for the reusable readiness capability (PACT-024).
 *
 * Uses the node:test runner with fully in-process probe doubles — no live
 * Redis/PostgreSQL needed, so the suite stays environment-independent.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_READINESS_TIMEOUT_MS,
  ReadinessOptions,
  checkReadiness,
  toReadinessResponse,
} from './readiness';

const ok = async (): Promise<void> => {};
const fail = async (): Promise<void> => {
  throw new Error('connection refused');
};
const hang = (): Promise<void> => new Promise<void>(() => {});

function noopProbes(): ReadinessOptions {
  return { redis: ok, postgres: ok };
}

test('reports ready when every configured dependency is reachable', async () => {
  const report = await checkReadiness(noopProbes());
  assert.deepEqual(report, { ready: true, checks: { redis: 'ok', postgres: 'ok' } });
});

test('reports not_ready when Redis is configured but unreachable', async () => {
  const report = await checkReadiness({ redis: fail, postgres: ok });
  assert.equal(report.ready, false);
  assert.equal(report.checks.redis, 'down');
  assert.equal(report.checks.postgres, 'ok');
});

test('reports not_ready when PostgreSQL is unreachable', async () => {
  const report = await checkReadiness({ redis: ok, postgres: fail });
  assert.equal(report.ready, false);
  assert.equal(report.checks.postgres, 'down');
  assert.equal(report.checks.redis, 'ok');
});

test('treats an unconfigured (optional) Redis as skipped, not down', async () => {
  const report = await checkReadiness({ postgres: ok });
  assert.equal(report.ready, true);
  assert.equal(report.checks.redis, 'skipped');
  assert.equal(report.checks.postgres, 'ok');
});

test('a probe that exceeds the timeout is reported down (fail-closed)', async () => {
  const report = await checkReadiness({ redis: hang, postgres: ok, timeoutMs: 10 });
  assert.equal(report.ready, false);
  assert.equal(report.checks.redis, 'down');
});

test('a hanging required dependency is reported down', async () => {
  const report = await checkReadiness({ postgres: hang, timeoutMs: 10 });
  assert.equal(report.ready, false);
  assert.equal(report.checks.postgres, 'down');
});

test('rejects a non-positive timeout instead of silently disabling checks', async () => {
  await assert.rejects(() => checkReadiness({ postgres: ok, timeoutMs: 0 }));
});

test('maps a ready report to HTTP 200', () => {
  const response = toReadinessResponse({ ready: true, checks: { redis: 'ok', postgres: 'ok' } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.status, 'ready');
  assert.deepEqual(response.body.checks, { redis: 'ok', postgres: 'ok' });
  assert.ok(!Number.isNaN(Date.parse(response.body.timestamp)));
});

test('maps a not_ready report to HTTP 503 with the per-dependency states', () => {
  const response = toReadinessResponse({
    ready: false,
    checks: { redis: 'down', postgres: 'ok' },
  });
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.status, 'not_ready');
  assert.deepEqual(response.body.checks, { redis: 'down', postgres: 'ok' });
});

test('exposes a documented default timeout', () => {
  assert.equal(DEFAULT_READINESS_TIMEOUT_MS, 2000);
});
