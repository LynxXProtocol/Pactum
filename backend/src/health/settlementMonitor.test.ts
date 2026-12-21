import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_MONITORING_THRESHOLDS,
  SettlementMonitorError,
  evaluateSettlementHealth,
  renderSettlementPrometheusMetrics,
  sanitizeTelemetryDetails,
  type SettlementHealthSnapshot,
} from './settlementMonitor';

function healthySnapshot(overrides: Partial<SettlementHealthSnapshot> = {}): SettlementHealthSnapshot {
  return {
    observedAtIso: '2026-12-21T10:00:00.000Z',
    network: 'testnet',
    correlationId: 'health-corr-1',
    rpc: {
      reachable: true,
      latencyMs: 120,
      latestLedger: 6320100,
      lastLedgerAdvanceAgeSec: 5,
    },
    provider: {
      providerId: 'tw-single-release@1.0+pact-bridge',
      reachable: true,
      latencyMs: 200,
      errorRate: 0,
      quarantinedAttemptCount: 0,
      timedOutAttemptCount: 0,
      stalledPactIds: [],
    },
    indexer: {
      running: true,
      indexedLedger: 6320099,
      lastAdvanceAgeSec: 6,
      stalledPactIds: [],
    },
    outbox: {
      pendingCount: 0,
      oldestPendingAgeSec: 0,
      expiredLeaseCount: 0,
      deadLetterCount: 0,
      stalledPactIds: [],
    },
    sponsor: {
      enforced: true,
      enabled: true,
      misconfigured: false,
      dailyTxRatio: 0.1,
      monthlyTxRatio: 0.1,
      monthlyStroopsRatio: 0.1,
      exhaustedCount: 0,
    },
    ttlMonitor: {
      healthy: true,
      nearExpiryCount: 0,
      failedCount: 0,
    },
    reconciliation: {
      clean: true,
      openDiscrepancies: 0,
      unverifiableGaps: 0,
      discrepantPactIds: [],
    },
    activePendingPacts: [],
    ...overrides,
  };
}

test('returns healthy trusted report when all dependencies are healthy', () => {
  const report = evaluateSettlementHealth(healthySnapshot());
  assert.equal(report.status, 'healthy');
  assert.equal(report.statusTrust, 'trusted');
  assert.equal(report.alerts.length, 0);
  assert.deepEqual(report.stalledPactIds, []);
});

test('flags untrusted_quarantined when reconciliation has discrepancies or provider has quarantined attempts', () => {
  const report = evaluateSettlementHealth(
    healthySnapshot({
      provider: {
        providerId: 'tw-single-release@1.0+pact-bridge',
        reachable: true,
        latencyMs: 250,
        errorRate: 0.01,
        quarantinedAttemptCount: 1,
        timedOutAttemptCount: 0,
        stalledPactIds: ['pact-q-1'],
      },
      reconciliation: {
        clean: false,
        openDiscrepancies: 1,
        unverifiableGaps: 0,
        discrepantPactIds: ['pact-r-1'],
      },
    }),
  );

  assert.equal(report.status, 'critical');
  assert.equal(report.statusTrust, 'untrusted_quarantined');
  assert.deepEqual(report.stalledPactIds, ['pact-q-1', 'pact-r-1']);
  assert.ok(report.alerts.some((a) => a.code === 'SETTLEMENT_ATTEMPT_QUARANTINED'));
  assert.ok(report.alerts.some((a) => a.code === 'RECONCILIATION_DISCREPANCY'));
});

test('flags stale_warning for sponsor exhaustion or outbox backlog without falsifying reconciliation', () => {
  const report = evaluateSettlementHealth(
    healthySnapshot({
      sponsor: {
        enforced: true,
        enabled: true,
        misconfigured: false,
        dailyTxRatio: 1,
        monthlyTxRatio: 0.4,
        monthlyStroopsRatio: 0.5,
        exhaustedCount: 2,
      },
    }),
  );

  assert.equal(report.status, 'degraded');
  assert.equal(report.statusTrust, 'stale_warning');
  assert.ok(report.alerts.some((a) => a.code === 'SPONSORSHIP_EXHAUSTED'));
});

test('rejects invalid thresholds fail-closed', () => {
  assert.throws(
    () =>
      evaluateSettlementHealth(healthySnapshot(), {
        ...DEFAULT_MONITORING_THRESHOLDS,
        indexerMaxLagLedgers: -5,
      }),
    (err: unknown) => err instanceof SettlementMonitorError && err.code === 'INVALID_MONITORING_CONFIG',
  );
});

test('redacts private keys, tokens, and private terms from telemetry details', () => {
  const sanitized = sanitizeTelemetryDetails({
    pactId: 'pact-1',
    secretKey: 'SDJHRQF4GCMIIKAAAQ6IHY42X73FQFLHUULAPSKKD4DFDM7UXWWCRHBE',
    agreementText: 'confidential terms',
    token: 'Bearer supersecrettokenvalue1234567890',
    message: 'Bearer supersecrettokenvalue1234567890',
  });

  assert.equal(sanitized.pactId, 'pact-1');
  assert.equal(sanitized.secretKey, '[REDACTED]');
  assert.equal(sanitized.agreementText, '[REDACTED]');
  assert.equal(sanitized.token, '[REDACTED]');
  assert.equal(String(sanitized.message).includes('supersecrettokenvalue'), false);
});

test('renders Prometheus metrics for status trust, stalled pacts, and alerts', () => {
  const report = evaluateSettlementHealth(
    healthySnapshot({
      outbox: {
        pendingCount: 5,
        oldestPendingAgeSec: 400,
        expiredLeaseCount: 1,
        deadLetterCount: 0,
        stalledPactIds: ['pact-lease-1'],
      },
    }),
  );
  const prom = renderSettlementPrometheusMetrics(report);
  assert.match(prom, /pactum_settlement_status_trust 0/);
  assert.match(prom, /pactum_settlement_stalled_pacts_total 1/);
  assert.match(prom, /code="OUTBOX_LEASE_EXPIRED"/);
});
