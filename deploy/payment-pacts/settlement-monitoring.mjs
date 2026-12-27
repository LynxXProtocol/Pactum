#!/usr/bin/env node
/**
 * Dependency Outage & Settlement Monitoring Evaluator / Fault-Injection CLI (PACT-136 / #514).
 *
 * Monitors Soroban RPC, escrow provider, indexer, outbox, sponsor budget, TTL monitor,
 * and money reconciliation to detect stalled pacts before users rely on wrong status.
 *
 * Usage:
 *   node deploy/payment-pacts/settlement-monitoring.mjs --config <snapshot.json> [--format json|markdown|prometheus] [--check]
 *   node deploy/payment-pacts/settlement-monitoring.mjs --fault-injection deploy/payment-pacts/monitoring-fault-injection.fixture.json [--format json|markdown] [--check]
 *
 * Exit codes:
 *   0  Healthy / fault-injection verification passed
 *   1  Critical dependency outage, untrusted status, or fault-injection mismatch under --check
 *   2  Configuration error, invalid thresholds, or secret/private material detected in telemetry
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MONITORING_VERSION = 'pact-136.v1';

export const DEFAULT_MONITORING_THRESHOLDS = Object.freeze({
  rpcMaxLatencyMs: 2_000,
  rpcMaxLedgerStallSec: 120,
  providerMaxLatencyMs: 3_000,
  providerMaxErrorRate: 0.05,
  indexerMaxLagLedgers: 60,
  indexerMaxStallSec: 300,
  outboxMaxPendingCount: 100,
  outboxMaxOldestPendingSec: 300,
  outboxMaxDeadLetterCount: 0,
  outboxMaxExpiredLeaseCount: 0,
  sponsorWarnUtilizationRatio: 0.85,
  ttlMaxFailedAddresses: 0,
  settlementStallAgeSec: 180,
});

const STELLAR_SECRET_RE = /\bS[A-Z2-7]{55}\b/;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._-]{16,}/i;
const FORBIDDEN_FIELDS = new Set([
  'secret',
  'secretkey',
  'seed',
  'seedphrase',
  'mnemonic',
  'privatekey',
  'password',
  'accesstoken',
  'refreshtoken',
  'apikey',
  'authorization',
  'agreementtext',
  'privateterms',
  'privatesummary',
  'evidencecontent',
]);

export class MonitoringConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MonitoringConfigError';
    this.code = code;
  }
}

export function assertTelemetryRedacted(value, keyPath = 'root') {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (STELLAR_SECRET_RE.test(value) || BEARER_RE.test(value)) {
      throw new MonitoringConfigError(
        'TELEMETRY_SECRET_LEAK',
        `Secret or credential pattern detected in telemetry at ${keyPath}`,
      );
    }
    return;
  }
  if (typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertTelemetryRedacted(value[i], `${keyPath}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    const normalized = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FORBIDDEN_FIELDS.has(normalized)) {
      throw new MonitoringConfigError(
        'TELEMETRY_SECRET_LEAK',
        `Sensitive telemetry field "${k}" is forbidden at ${keyPath}`,
      );
    }
    assertTelemetryRedacted(v, `${keyPath}.${k}`);
  }
}

export function validateMonitoringThresholds(thresholds = DEFAULT_MONITORING_THRESHOLDS) {
  const merged = { ...DEFAULT_MONITORING_THRESHOLDS, ...thresholds };
  const positiveFields = [
    'rpcMaxLatencyMs',
    'rpcMaxLedgerStallSec',
    'providerMaxLatencyMs',
    'indexerMaxLagLedgers',
    'indexerMaxStallSec',
    'outboxMaxPendingCount',
    'outboxMaxOldestPendingSec',
    'settlementStallAgeSec',
  ];
  for (const field of positiveFields) {
    if (!Number.isFinite(merged[field]) || merged[field] <= 0) {
      throw new MonitoringConfigError(
        'INVALID_MONITORING_CONFIG',
        `Threshold "${field}" must be a positive finite number`,
      );
    }
  }
  if (
    !Number.isFinite(merged.providerMaxErrorRate) ||
    merged.providerMaxErrorRate <= 0 ||
    merged.providerMaxErrorRate > 1
  ) {
    throw new MonitoringConfigError(
      'INVALID_MONITORING_CONFIG',
      'Threshold "providerMaxErrorRate" must be in (0, 1]',
    );
  }
  if (
    !Number.isFinite(merged.sponsorWarnUtilizationRatio) ||
    merged.sponsorWarnUtilizationRatio <= 0 ||
    merged.sponsorWarnUtilizationRatio > 1
  ) {
    throw new MonitoringConfigError(
      'INVALID_MONITORING_CONFIG',
      'Threshold "sponsorWarnUtilizationRatio" must be in (0, 1]',
    );
  }
  for (const nonNeg of ['outboxMaxDeadLetterCount', 'outboxMaxExpiredLeaseCount', 'ttlMaxFailedAddresses']) {
    if (!Number.isInteger(merged[nonNeg]) || merged[nonNeg] < 0) {
      throw new MonitoringConfigError(
        'INVALID_MONITORING_CONFIG',
        `Threshold "${nonNeg}" must be a non-negative integer`,
      );
    }
  }
  return Object.freeze(merged);
}

function makeAlert({ code, severity, component, summary, responderAction, runbookRef, correlationId, metrics }) {
  const alertId = createHash('sha256')
    .update(`${MONITORING_VERSION}:${component}:${code}`)
    .digest('hex')
    .slice(0, 16);
  return Object.freeze({
    alertId,
    code,
    severity,
    component,
    summary,
    responderAction,
    runbookRef,
    correlationId: correlationId ?? null,
    metrics: Object.freeze({ ...metrics }),
  });
}

export function evaluateSettlementMonitoring(snapshot, rawThresholds = DEFAULT_MONITORING_THRESHOLDS) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new MonitoringConfigError('INVALID_MONITORING_CONFIG', 'Monitoring snapshot must be an object');
  }
  assertTelemetryRedacted(snapshot, 'snapshot');
  const thresholds = validateMonitoringThresholds(rawThresholds);
  const corr = typeof snapshot.correlationId === 'string' ? snapshot.correlationId : null;

  const alerts = [];
  const stalled = new Set();

  const addStalled = (ids) => {
    if (!Array.isArray(ids)) return;
    for (const id of ids) {
      if (typeof id === 'string' && id.trim().length > 0) stalled.add(id.trim());
    }
  };

  // 1. RPC checks
  const rpc = snapshot.rpc ?? {};
  let rpcState = 'ok';
  if (!rpc.reachable) {
    rpcState = 'down';
    alerts.push(
      makeAlert({
        code: 'RPC_UNREACHABLE',
        severity: 'critical',
        component: 'rpc',
        summary: 'Soroban RPC endpoint is unreachable; live chain finality cannot be confirmed.',
        responderAction:
          'Verify SOROBAN_RPC_URL health via curl getHealth; pause new intake if outage exceeds 2 consecutive checks while keeping exits open.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#rpc-outage',
        correlationId: corr,
        metrics: { latencyMs: Number(rpc.latencyMs ?? 0) },
      }),
    );
  } else {
    if (Number(rpc.lastLedgerAdvanceAgeSec ?? 0) > thresholds.rpcMaxLedgerStallSec) {
      rpcState = 'down';
      alerts.push(
        makeAlert({
          code: 'RPC_LEDGER_STALLED',
          severity: 'critical',
          component: 'rpc',
          summary: 'Soroban RPC latest ledger has stopped advancing within the stall window.',
          responderAction:
            'Inspect RPC node sync status and fail over to verified secondary RPC endpoint for the pinned network.',
          runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#rpc-outage',
          correlationId: corr,
          metrics: { lastLedgerAdvanceAgeSec: Number(rpc.lastLedgerAdvanceAgeSec ?? 0) },
        }),
      );
    } else if (Number(rpc.latencyMs ?? 0) > thresholds.rpcMaxLatencyMs) {
      rpcState = 'degraded';
      alerts.push(
        makeAlert({
          code: 'RPC_HIGH_LATENCY',
          severity: 'warning',
          component: 'rpc',
          summary: 'Soroban RPC latency exceeded threshold.',
          responderAction: 'Check RPC rate limits and reduce non-critical polling frequency.',
          runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#rpc-outage',
          correlationId: corr,
          metrics: { latencyMs: Number(rpc.latencyMs ?? 0) },
        }),
      );
    }
  }

  // 2. Provider & PACT-036 settlement execution checks
  const provider = snapshot.provider ?? {};
  let providerState = 'ok';
  addStalled(provider.stalledPactIds);
  if (!provider.reachable) {
    providerState = 'down';
    alerts.push(
      makeAlert({
        code: 'PROVIDER_OUTAGE',
        severity: 'critical',
        component: 'provider',
        summary: 'Escrow provider boundary is unreachable; preserve reservations and block blind retries.',
        responderAction:
          'Keep pending idempotency reservations locked and run EscrowProviderBoundary.reconcileAfterOutage before allowing retry.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#provider-outage',
        correlationId: corr,
        metrics: { providerId: String(provider.providerId ?? 'unknown') },
      }),
    );
  } else if (
    Number(provider.errorRate ?? 0) > thresholds.providerMaxErrorRate ||
    Number(provider.latencyMs ?? 0) > thresholds.providerMaxLatencyMs
  ) {
    providerState = 'degraded';
    alerts.push(
      makeAlert({
        code: 'PROVIDER_DEGRADED',
        severity: 'warning',
        component: 'provider',
        summary: 'Escrow provider error rate or latency exceeded threshold.',
        responderAction: 'Monitor 5xx/timeout ratio and pause new intake if error rate continues rising.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#provider-outage',
        correlationId: corr,
        metrics: {
          errorRate: Number(provider.errorRate ?? 0),
          latencyMs: Number(provider.latencyMs ?? 0),
        },
      }),
    );
  }

  if (Number(provider.quarantinedAttemptCount ?? 0) > 0) {
    providerState = 'down';
    alerts.push(
      makeAlert({
        code: 'SETTLEMENT_ATTEMPT_QUARANTINED',
        severity: 'critical',
        component: 'provider',
        summary: 'One or more PACT-036 settlement attempts entered quarantined state due to canonical contradiction.',
        responderAction:
          'Inspect quarantined execution record against canonical Soroban ledger effects; never auto-clear reservation.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#quarantined-settlement',
        correlationId: corr,
        metrics: { quarantinedAttemptCount: Number(provider.quarantinedAttemptCount) },
      }),
    );
  }

  // 3. Indexer cursor checks
  const indexer = snapshot.indexer ?? {};
  let indexerState = 'ok';
  addStalled(indexer.stalledPactIds);
  const lagLedgers = Math.max(0, Number(rpc.latestLedger ?? 0) - Number(indexer.indexedLedger ?? 0));
  if (!indexer.running || Number(indexer.lastAdvanceAgeSec ?? 0) > thresholds.indexerMaxStallSec) {
    indexerState = 'down';
    alerts.push(
      makeAlert({
        code: 'INDEXER_CURSOR_STALLED',
        severity: 'critical',
        component: 'indexer',
        summary: 'Payment projection indexer cursor has stalled; pact projections may be stale.',
        responderAction:
          'Mark read projections stale, inspect indexer worker logs and RPC connectivity, and run PACT-074 reconciliation after recovery.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#indexer-stall',
        correlationId: corr,
        metrics: {
          running: Boolean(indexer.running),
          lastAdvanceAgeSec: Number(indexer.lastAdvanceAgeSec ?? 0),
          lagLedgers,
        },
      }),
    );
  }
  if (lagLedgers > thresholds.indexerMaxLagLedgers) {
    if (indexerState === 'ok') indexerState = 'degraded';
    alerts.push(
      makeAlert({
        code: 'INDEXER_LAG_EXCEEDED',
        severity: lagLedgers > thresholds.indexerMaxLagLedgers * 2 ? 'critical' : 'warning',
        component: 'indexer',
        summary: 'Indexer ledger lag exceeded configured threshold.',
        responderAction: 'Check indexer poll interval and DB write latency; run reconciliation if archival gaps appear.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#indexer-stall',
        correlationId: corr,
        metrics: { lagLedgers },
      }),
    );
  }

  // 4. Outbox checks (PACT-076)
  const outbox = snapshot.outbox ?? {};
  let outboxState = 'ok';
  addStalled(outbox.stalledPactIds);
  if (Number(outbox.deadLetterCount ?? 0) > thresholds.outboxMaxDeadLetterCount) {
    outboxState = 'down';
    alerts.push(
      makeAlert({
        code: 'OUTBOX_DEAD_LETTER',
        severity: 'critical',
        component: 'outbox',
        summary: 'Durable outbox contains dead-lettered jobs requiring operator inspection.',
        responderAction:
          'Inspect redacted dead-letter job records, verify downstream dependency health, and replay authorized jobs once fixed.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#outbox-backlog',
        correlationId: corr,
        metrics: { deadLetterCount: Number(outbox.deadLetterCount) },
      }),
    );
  }
  if (Number(outbox.expiredLeaseCount ?? 0) > thresholds.outboxMaxExpiredLeaseCount) {
    if (outboxState === 'ok') outboxState = 'degraded';
    alerts.push(
      makeAlert({
        code: 'OUTBOX_LEASE_EXPIRED',
        severity: 'warning',
        component: 'outbox',
        summary: 'Outbox worker leases expired before job completion.',
        responderAction: 'Verify worker liveness and allow fencing-token lease takeover to drain pending jobs.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#outbox-backlog',
        correlationId: corr,
        metrics: { expiredLeaseCount: Number(outbox.expiredLeaseCount) },
      }),
    );
  }
  if (
    Number(outbox.pendingCount ?? 0) > thresholds.outboxMaxPendingCount ||
    Number(outbox.oldestPendingAgeSec ?? 0) > thresholds.outboxMaxOldestPendingSec
  ) {
    if (outboxState === 'ok') outboxState = 'degraded';
    alerts.push(
      makeAlert({
        code: 'OUTBOX_BACKLOG_HIGH',
        severity: 'warning',
        component: 'outbox',
        summary: 'Outbox queue depth or oldest pending age exceeded threshold.',
        responderAction: 'Scale outbox workers or resolve blocked downstream notification/reconciliation sink.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#outbox-backlog',
        correlationId: corr,
        metrics: {
          pendingCount: Number(outbox.pendingCount ?? 0),
          oldestPendingAgeSec: Number(outbox.oldestPendingAgeSec ?? 0),
        },
      }),
    );
  }

  // 5. Sponsor checks (PACT-133)
  const sponsor = snapshot.sponsor ?? {};
  let sponsorState = 'ok';
  if (sponsor.misconfigured) {
    sponsorState = 'down';
    alerts.push(
      makeAlert({
        code: 'SPONSOR_MISCONFIGURED',
        severity: 'critical',
        component: 'sponsor',
        summary: 'Sponsorship budget is misconfigured while enforcement is active (fail-closed).',
        responderAction: 'Fix sponsorship cap environment configuration and validate with deploy/payment-pacts/cost-model.mjs --check-caps.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#sponsor-exhaustion',
        correlationId: corr,
        metrics: { enforced: Boolean(sponsor.enforced) },
      }),
    );
  } else if (
    Number(sponsor.exhaustedCount ?? 0) > 0 ||
    Math.max(
      Number(sponsor.dailyTxRatio ?? 0),
      Number(sponsor.monthlyTxRatio ?? 0),
      Number(sponsor.monthlyStroopsRatio ?? 0),
    ) >= 1
  ) {
    sponsorState = 'degraded';
    alerts.push(
      makeAlert({
        code: 'SPONSORSHIP_EXHAUSTED',
        severity: 'warning',
        component: 'sponsor',
        summary: 'Pilot sponsorship cap exhausted; users are routed to explicit self-pay (HTTP 402).',
        responderAction: 'Review cost-model evidence before adjusting caps or keep self-pay fallback active.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#sponsor-exhaustion',
        correlationId: corr,
        metrics: { exhaustedCount: Number(sponsor.exhaustedCount ?? 0) },
      }),
    );
  } else if (
    Math.max(
      Number(sponsor.dailyTxRatio ?? 0),
      Number(sponsor.monthlyTxRatio ?? 0),
      Number(sponsor.monthlyStroopsRatio ?? 0),
    ) >= thresholds.sponsorWarnUtilizationRatio
  ) {
    sponsorState = 'degraded';
    alerts.push(
      makeAlert({
        code: 'SPONSORSHIP_CAP_NEAR_LIMIT',
        severity: 'warning',
        component: 'sponsor',
        summary: 'Sponsorship budget utilization crossed warning threshold.',
        responderAction: 'Review sponsorship traffic for abuse and re-evaluate pilot caps.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#sponsor-exhaustion',
        correlationId: corr,
        metrics: {
          maxRatio: Math.max(
            Number(sponsor.dailyTxRatio ?? 0),
            Number(sponsor.monthlyTxRatio ?? 0),
            Number(sponsor.monthlyStroopsRatio ?? 0),
          ),
        },
      }),
    );
  }

  // 6. TTL Monitor checks
  const ttlMonitor = snapshot.ttlMonitor ?? {};
  let ttlState = 'ok';
  if (!ttlMonitor.healthy || Number(ttlMonitor.failedCount ?? 0) > thresholds.ttlMaxFailedAddresses) {
    ttlState = 'degraded';
    alerts.push(
      makeAlert({
        code: 'TTL_MONITOR_FAILURE',
        severity: 'warning',
        component: 'ttl_monitor',
        summary: 'Soroban TTL monitor reported failed archival-prevention bumps.',
        responderAction: 'Verify ORACLE_PRIVATE_KEY balance/sponsorship budget and RPC health; re-run TTL scan.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#ttl-monitor',
        correlationId: corr,
        metrics: {
          nearExpiryCount: Number(ttlMonitor.nearExpiryCount ?? 0),
          failedCount: Number(ttlMonitor.failedCount ?? 0),
        },
      }),
    );
  }

  // 7. Money Reconciliation checks (PACT-074)
  const rec = snapshot.reconciliation ?? {};
  let reconciliationState = 'ok';
  addStalled(rec.discrepantPactIds);
  if (
    rec.clean === false ||
    Number(rec.openDiscrepancies ?? 0) > 0 ||
    Number(rec.unverifiableGaps ?? 0) > 0
  ) {
    reconciliationState = 'down';
    alerts.push(
      makeAlert({
        code: 'RECONCILIATION_DISCREPANCY',
        severity: 'critical',
        component: 'reconciliation',
        summary: 'Projection vs canonical escrow reconciliation is not clean; intake resume must remain blocked.',
        responderAction:
          'Hold intake paused, run PACT-074 archival backfill & deploy/payment-pacts/recovery.mjs reconciliation before unpausing.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#reconciliation-mismatch',
        correlationId: corr,
        metrics: {
          openDiscrepancies: Number(rec.openDiscrepancies ?? 0),
          unverifiableGaps: Number(rec.unverifiableGaps ?? 0),
        },
      }),
    );
  }

  // 8. Stalled pending pact detection
  if (Array.isArray(snapshot.activePendingPacts)) {
    for (const pact of snapshot.activePendingPacts) {
      if (
        pact &&
        typeof pact.pactId === 'string' &&
        Number(pact.ageSec ?? 0) > thresholds.settlementStallAgeSec
      ) {
        stalled.add(pact.pactId);
      }
    }
  }

  const stalledPactIds = [...stalled].sort();
  if (stalledPactIds.length > 0) {
    alerts.push(
      makeAlert({
        code: 'STALLED_PACT_DETECTED',
        severity: 'critical',
        component: 'reconciliation',
        summary: 'One or more pacts are stalled or discrepant; prevent users from relying on unverified status.',
        responderAction:
          'Surface stale-status warning on affected pact views and reconcile canonical chain state before permitting retry or release.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#stalled-pacts',
        correlationId: corr,
        metrics: { stalledPactCount: stalledPactIds.length },
      }),
    );
  }

  const hasCritical = alerts.some((a) => a.severity === 'critical');
  const hasWarning = alerts.some((a) => a.severity === 'warning');
  const status = hasCritical ? 'critical' : hasWarning ? 'degraded' : 'healthy';

  const isUntrusted =
    reconciliationState === 'down' ||
    Number(provider.quarantinedAttemptCount ?? 0) > 0 ||
    rpcState === 'down' ||
    indexerState === 'down' ||
    stalledPactIds.length > 0;

  const statusTrust = isUntrusted
    ? 'untrusted_quarantined'
    : hasCritical || hasWarning
      ? 'stale_warning'
      : 'trusted';

  const report = Object.freeze({
    version: MONITORING_VERSION,
    observedAtIso: String(snapshot.observedAtIso ?? new Date().toISOString()),
    network: String(snapshot.network ?? 'testnet'),
    status,
    statusTrust,
    stalledPactIds: Object.freeze(stalledPactIds),
    dependencyStates: Object.freeze({
      rpc: rpcState,
      provider: providerState,
      indexer: indexerState,
      outbox: outboxState,
      sponsor: sponsorState,
      ttlMonitor: ttlState,
      reconciliation: reconciliationState,
    }),
    metrics: Object.freeze({
      lagLedgers,
      openDiscrepancies: Number(rec.openDiscrepancies ?? 0),
      unverifiableGaps: Number(rec.unverifiableGaps ?? 0),
      outboxPendingCount: Number(outbox.pendingCount ?? 0),
      outboxDeadLetterCount: Number(outbox.deadLetterCount ?? 0),
      quarantinedAttemptCount: Number(provider.quarantinedAttemptCount ?? 0),
      stalledPactCount: stalledPactIds.length,
    }),
    alerts: Object.freeze(alerts),
  });

  assertTelemetryRedacted(report, 'report');
  return report;
}

export function toPrometheusMetrics(report) {
  const trustNumeric =
    report.statusTrust === 'trusted' ? 2 : report.statusTrust === 'stale_warning' ? 1 : 0;
  const lines = [
    '# HELP pactum_monitoring_status_trust Settlement status trust level (2=trusted, 1=stale_warning, 0=untrusted_quarantined)',
    '# TYPE pactum_monitoring_status_trust gauge',
    `pactum_monitoring_status_trust ${trustNumeric}`,
    '# HELP pactum_monitoring_stalled_pacts_total Number of stalled or discrepant pacts detected',
    '# TYPE pactum_monitoring_stalled_pacts_total gauge',
    `pactum_monitoring_stalled_pacts_total ${report.stalledPactIds.length}`,
    '# HELP pactum_indexer_lag_ledgers Indexer ledger lag behind latest RPC ledger',
    '# TYPE pactum_indexer_lag_ledgers gauge',
    `pactum_indexer_lag_ledgers ${report.metrics.lagLedgers}`,
    '# HELP pactum_outbox_dead_letters Dead-lettered durable outbox jobs',
    '# TYPE pactum_outbox_dead_letters gauge',
    `pactum_outbox_dead_letters ${report.metrics.outboxDeadLetterCount}`,
    '# HELP pactum_reconciliation_open_discrepancies Open money reconciliation discrepancies',
    '# TYPE pactum_reconciliation_open_discrepancies gauge',
    `pactum_reconciliation_open_discrepancies ${report.metrics.openDiscrepancies}`,
    '# HELP pactum_monitoring_alerts_active Active actionable monitoring alerts by code, severity, and component',
    '# TYPE pactum_monitoring_alerts_active gauge',
  ];
  for (const alert of report.alerts) {
    lines.push(
      `pactum_monitoring_alerts_active{code="${alert.code}",severity="${alert.severity}",component="${alert.component}"} 1`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export function formatMonitoringReport(report, format = 'json') {
  if (format === 'prometheus') return toPrometheusMetrics(report);
  if (format === 'markdown') {
    const rows =
      report.alerts.length === 0
        ? '| _none_ | — | — | All dependencies healthy | — |'
        : report.alerts
            .map(
              (a) =>
                `| \`${a.code}\` | ${a.severity} | ${a.component} | ${a.summary} | ${a.responderAction} |`,
            )
            .join('\n');
    return [
      `# Payment Pacts Settlement Monitoring (${report.version})`,
      '',
      `- **Status:** \`${report.status}\``,
      `- **Status Trust:** \`${report.statusTrust}\``,
      `- **Stalled Pacts:** ${report.stalledPactIds.length}`,
      '',
      '| Code | Severity | Component | Summary | Responder Action |',
      '| --- | --- | --- | --- | --- |',
      rows,
      '',
    ].join('\n');
  }
  return JSON.stringify(report, null, 2);
}

export function runFaultInjectionSuite(fixture) {
  if (!fixture || !Array.isArray(fixture.scenarios) || fixture.scenarios.length === 0) {
    throw new MonitoringConfigError(
      'INVALID_MONITORING_CONFIG',
      'Fault-injection fixture requires a non-empty scenarios array',
    );
  }
  assertTelemetryRedacted(fixture, 'faultInjectionFixture');

  const results = [];
  let finalReport = null;

  for (const scenario of fixture.scenarios) {
    const report = evaluateSettlementMonitoring(scenario.snapshot, fixture.thresholds);
    finalReport = report;
    const actualCodes = new Set(report.alerts.map((a) => a.code));
    const missingCodes = (scenario.expectAlertCodes ?? []).filter((c) => !actualCodes.has(c));
    const trustMatches = scenario.expectStatusTrust
      ? report.statusTrust === scenario.expectStatusTrust
      : true;
    const stalledMatches = Array.isArray(scenario.expectStalledPactIds)
      ? JSON.stringify(report.stalledPactIds) === JSON.stringify([...scenario.expectStalledPactIds].sort())
      : true;
    const passed = missingCodes.length === 0 && trustMatches && stalledMatches;

    results.push({
      id: scenario.id,
      passed,
      status: report.status,
      statusTrust: report.statusTrust,
      alertCodes: [...actualCodes].sort(),
      stalledPactIds: report.stalledPactIds,
      missingCodes,
    });
  }

  const passedScenarios = results.filter((r) => r.passed).length;
  const recoveredCleanly =
    finalReport !== null &&
    finalReport.status === 'healthy' &&
    finalReport.statusTrust === 'trusted' &&
    finalReport.alerts.length === 0;

  return {
    version: MONITORING_VERSION,
    ok: passedScenarios === results.length && recoveredCleanly,
    totalScenarios: results.length,
    passedScenarios,
    recoveredCleanly,
    scenarios: results,
    finalReport,
  };
}

function parseArgs(argv) {
  const args = { format: 'json', check: false, config: null, faultInjection: null };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--check') args.check = true;
    else if (token === '--format' && argv[i + 1]) args.format = argv[++i];
    else if (token === '--config' && argv[i + 1]) args.config = argv[++i];
    else if (token === '--fault-injection' && argv[i + 1]) args.faultInjection = argv[++i];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.faultInjection) {
    const fixture = JSON.parse(fs.readFileSync(path.resolve(args.faultInjection), 'utf8'));
    const summary = runFaultInjectionSuite(fixture);
    if (args.format === 'markdown') {
      console.log(formatMonitoringReport(summary.finalReport, 'markdown'));
    } else {
      console.log(JSON.stringify(summary, null, 2));
    }
    if (args.check && !summary.ok) process.exit(1);
    return;
  }

  if (!args.config) {
    throw new MonitoringConfigError(
      'INVALID_MONITORING_CONFIG',
      'Pass --config <snapshot.json> or --fault-injection <fixture.json>',
    );
  }
  const snapshot = JSON.parse(fs.readFileSync(path.resolve(args.config), 'utf8'));
  const report = evaluateSettlementMonitoring(snapshot);
  console.log(formatMonitoringReport(report, args.format));
  if (args.check && (report.status === 'critical' || report.statusTrust === 'untrusted_quarantined')) {
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(err instanceof MonitoringConfigError ? 2 : 1);
  }
}
