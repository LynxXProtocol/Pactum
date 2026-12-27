import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MONITORING_THRESHOLDS,
  MONITORING_VERSION,
  MonitoringConfigError,
  assertTelemetryRedacted,
  evaluateSettlementMonitoring,
  formatMonitoringReport,
  runFaultInjectionSuite,
  toPrometheusMetrics,
  validateMonitoringThresholds,
} from './settlement-monitoring.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(__dirname, 'monitoring-fault-injection.fixture.json');

function loadFixture() {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
}

function makeHealthySnapshot(overrides = {}) {
  return {
    observedAtIso: '2026-12-21T10:00:00.000Z',
    network: 'testnet',
    correlationId: 'mon-corr-001',
    rpc: {
      reachable: true,
      latencyMs: 180,
      latestLedger: 6320100,
      lastLedgerAdvanceAgeSec: 5,
    },
    provider: {
      providerId: 'tw-single-release@1.0+pact-bridge',
      reachable: true,
      latencyMs: 240,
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
      pendingCount: 2,
      oldestPendingAgeSec: 4,
      expiredLeaseCount: 0,
      deadLetterCount: 0,
      stalledPactIds: [],
    },
    sponsor: {
      enforced: true,
      enabled: true,
      misconfigured: false,
      dailyTxRatio: 0.2,
      monthlyTxRatio: 0.15,
      monthlyStroopsRatio: 0.18,
      exhaustedCount: 0,
    },
    ttlMonitor: {
      healthy: true,
      nearExpiryCount: 1,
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

describe('Dependency Outage & Settlement Monitoring (PACT-136 / #514)', () => {
  it('reports healthy and trusted when all dependencies and reconciliation are clean', () => {
    const report = evaluateSettlementMonitoring(makeHealthySnapshot());
    assert.equal(report.version, MONITORING_VERSION);
    assert.equal(report.status, 'healthy');
    assert.equal(report.statusTrust, 'trusted');
    assert.deepEqual(report.alerts, []);
    assert.deepEqual(report.stalledPactIds, []);
  });

  it('detects stalled pacts and emits actionable alerts across RPC, provider, indexer, outbox, sponsor, TTL, and reconciliation faults', () => {
    const report = evaluateSettlementMonitoring(
      makeHealthySnapshot({
        rpc: {
          reachable: false,
          latencyMs: 5000,
          latestLedger: 6320100,
          lastLedgerAdvanceAgeSec: 360,
        },
        provider: {
          providerId: 'tw-single-release@1.0+pact-bridge',
          reachable: false,
          latencyMs: 4500,
          errorRate: 0.4,
          quarantinedAttemptCount: 1,
          timedOutAttemptCount: 2,
          stalledPactIds: ['pact-stalled-provider'],
        },
        indexer: {
          running: true,
          indexedLedger: 6319900,
          lastAdvanceAgeSec: 600,
          stalledPactIds: ['pact-stalled-indexer'],
        },
        outbox: {
          pendingCount: 150,
          oldestPendingAgeSec: 900,
          expiredLeaseCount: 2,
          deadLetterCount: 1,
          stalledPactIds: ['pact-stalled-outbox'],
        },
        sponsor: {
          enforced: true,
          enabled: true,
          misconfigured: false,
          dailyTxRatio: 1.0,
          monthlyTxRatio: 0.9,
          monthlyStroopsRatio: 0.95,
          exhaustedCount: 3,
        },
        ttlMonitor: {
          healthy: false,
          nearExpiryCount: 12,
          failedCount: 2,
        },
        reconciliation: {
          clean: false,
          openDiscrepancies: 1,
          unverifiableGaps: 1,
          discrepantPactIds: ['pact-discrepant-1'],
        },
        activePendingPacts: [
          { pactId: 'pact-stuck-confirm', state: 'awaiting_confirmation', ageSec: 420 },
        ],
      }),
    );

    assert.equal(report.status, 'critical');
    assert.equal(report.statusTrust, 'untrusted_quarantined');
    assert.deepEqual(report.stalledPactIds, [
      'pact-discrepant-1',
      'pact-stalled-indexer',
      'pact-stalled-outbox',
      'pact-stalled-provider',
      'pact-stuck-confirm',
    ]);

    const codes = new Set(report.alerts.map((a) => a.code));
    for (const expectedCode of [
      'RPC_UNREACHABLE',
      'PROVIDER_OUTAGE',
      'SETTLEMENT_ATTEMPT_QUARANTINED',
      'INDEXER_LAG_EXCEEDED',
      'INDEXER_CURSOR_STALLED',
      'OUTBOX_DEAD_LETTER',
      'OUTBOX_LEASE_EXPIRED',
      'SPONSORSHIP_EXHAUSTED',
      'TTL_MONITOR_FAILURE',
      'RECONCILIATION_DISCREPANCY',
      'STALLED_PACT_DETECTED',
    ]) {
      assert.ok(codes.has(expectedCode), `Expected alert code ${expectedCode}`);
    }

    const stalledLedgerReport = evaluateSettlementMonitoring(
      makeHealthySnapshot({
        rpc: {
          reachable: true,
          latencyMs: 180,
          latestLedger: 6320100,
          lastLedgerAdvanceAgeSec: 360,
        },
      }),
    );
    assert.equal(stalledLedgerReport.statusTrust, 'untrusted_quarantined');
    assert.ok(stalledLedgerReport.alerts.some((a) => a.code === 'RPC_LEDGER_STALLED'));

    for (const alert of report.alerts) {
      assert.ok(alert.responderAction.length > 0);
      assert.ok(alert.runbookRef.length > 0);
    }

    const prom = toPrometheusMetrics(report);
    assert.match(prom, /pactum_monitoring_status_trust 0/);
    assert.match(prom, /pactum_monitoring_stalled_pacts_total 5/);
  });

  it('rejects private agreement terms, Stellar secrets, and credentials in telemetry', () => {
    const leakedSeed = 'SDJHRQF4GCMIIKAAAQ6IHY42X73FQFLHUULAPSKKD4DFDM7UXWWCRHBE';
    assert.throws(
      () => assertTelemetryRedacted({ note: leakedSeed }),
      (err) => err instanceof MonitoringConfigError && err.code === 'TELEMETRY_SECRET_LEAK',
    );
    assert.throws(
      () => assertTelemetryRedacted({ agreementText: 'private contract terms' }),
      (err) => err instanceof MonitoringConfigError && err.code === 'TELEMETRY_SECRET_LEAK',
    );

    assert.throws(
      () =>
        evaluateSettlementMonitoring(
          makeHealthySnapshot({
            provider: {
              providerId: 'tw-single-release@1.0',
              reachable: true,
              latencyMs: 100,
              errorRate: 0,
              quarantinedAttemptCount: 0,
              timedOutAttemptCount: 0,
              privateTerms: 'confidential buyer terms',
            },
          }),
        ),
      (err) => err instanceof MonitoringConfigError && err.code === 'TELEMETRY_SECRET_LEAK',
    );
  });

  it('fails closed on invalid threshold configuration', () => {
    assert.throws(
      () =>
        validateMonitoringThresholds({
          ...DEFAULT_MONITORING_THRESHOLDS,
          rpcMaxLatencyMs: 0,
        }),
      (err) => err instanceof MonitoringConfigError && err.code === 'INVALID_MONITORING_CONFIG',
    );
    assert.throws(
      () =>
        validateMonitoringThresholds({
          ...DEFAULT_MONITORING_THRESHOLDS,
          outboxMaxDeadLetterCount: -1,
        }),
      (err) => err instanceof MonitoringConfigError && err.code === 'INVALID_MONITORING_CONFIG',
    );
  });

  it('runs the full fault-injection fixture and clears alerts after recovery', () => {
    const fixture = loadFixture();
    const summary = runFaultInjectionSuite(fixture);

    assert.equal(summary.version, MONITORING_VERSION);
    assert.equal(summary.ok, true);
    assert.equal(summary.passedScenarios, summary.totalScenarios);
    assert.equal(summary.recoveredCleanly, true);

    const markdown = formatMonitoringReport(summary.finalReport, 'markdown');
    assert.match(markdown, /trusted/);
    assertTelemetryRedacted(summary);
  });
});
