/**
 * Dependency Outage & Settlement Monitoring (PACT-136 / #514).
 *
 * Aggregates RPC, escrow provider, indexer, durable outbox, fee sponsorship,
 * TTL monitor, and money reconciliation signals into a fail-closed
 * `statusTrust` verdict (`trusted` | `stale_warning` | `untrusted_quarantined`)
 * and redacted, actionable operator alerts without private terms or credentials.
 */
import { createHash } from 'node:crypto';

export type MonitoringSeverity = 'critical' | 'warning' | 'info';
export type DependencyHealthState = 'ok' | 'degraded' | 'down';
export type StatusTrustLevel = 'trusted' | 'stale_warning' | 'untrusted_quarantined';
export type MonitoringComponent =
  | 'rpc'
  | 'provider'
  | 'indexer'
  | 'outbox'
  | 'sponsor'
  | 'ttl_monitor'
  | 'reconciliation';

export interface MonitoringThresholds {
  rpcMaxLatencyMs: number;
  rpcMaxLedgerStallSec: number;
  providerMaxLatencyMs: number;
  providerMaxErrorRate: number;
  indexerMaxLagLedgers: number;
  indexerMaxStallSec: number;
  outboxMaxPendingCount: number;
  outboxMaxOldestPendingSec: number;
  outboxMaxDeadLetterCount: number;
  outboxMaxExpiredLeaseCount: number;
  sponsorWarnUtilizationRatio: number;
  ttlMaxFailedAddresses: number;
  settlementStallAgeSec: number;
}

export const DEFAULT_MONITORING_THRESHOLDS: Readonly<MonitoringThresholds> = Object.freeze({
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

export interface SettlementHealthSnapshot {
  observedAtIso: string;
  network: 'testnet' | 'futurenet' | 'mainnet';
  correlationId?: string;
  rpc: {
    reachable: boolean;
    latencyMs: number;
    latestLedger: number;
    lastLedgerAdvanceAgeSec: number;
  };
  provider: {
    providerId: string;
    reachable: boolean;
    latencyMs: number;
    errorRate: number;
    quarantinedAttemptCount: number;
    timedOutAttemptCount: number;
    stalledPactIds?: string[];
  };
  indexer: {
    running: boolean;
    indexedLedger: number;
    lastAdvanceAgeSec: number;
    stalledPactIds?: string[];
  };
  outbox: {
    pendingCount: number;
    oldestPendingAgeSec: number;
    expiredLeaseCount: number;
    deadLetterCount: number;
    stalledPactIds?: string[];
  };
  sponsor: {
    enforced: boolean;
    enabled: boolean;
    misconfigured?: boolean;
    dailyTxRatio: number;
    monthlyTxRatio: number;
    monthlyStroopsRatio: number;
    exhaustedCount: number;
  };
  ttlMonitor: {
    healthy: boolean;
    nearExpiryCount: number;
    failedCount: number;
  };
  reconciliation: {
    clean: boolean;
    openDiscrepancies: number;
    unverifiableGaps: number;
    discrepantPactIds?: string[];
  };
  activePendingPacts?: Array<{
    pactId: string;
    state: 'funding_pending' | 'awaiting_confirmation' | 'disputed';
    ageSec: number;
  }>;
}

export interface MonitoringAlert {
  readonly alertId: string;
  readonly code: string;
  readonly severity: MonitoringSeverity;
  readonly component: MonitoringComponent;
  readonly summary: string;
  readonly responderAction: string;
  readonly runbookRef: string;
  readonly correlationId: string | null;
  readonly metrics: Readonly<Record<string, number | boolean | string>>;
}

export interface SettlementMonitoringReport {
  readonly version: 'pact-136.v1';
  readonly observedAtIso: string;
  readonly network: string;
  readonly status: 'healthy' | 'degraded' | 'critical';
  readonly statusTrust: StatusTrustLevel;
  readonly stalledPactIds: readonly string[];
  readonly dependencyStates: Readonly<Record<MonitoringComponent extends 'ttl_monitor' ? never : never, DependencyHealthState>> & {
    readonly rpc: DependencyHealthState;
    readonly provider: DependencyHealthState;
    readonly indexer: DependencyHealthState;
    readonly outbox: DependencyHealthState;
    readonly sponsor: DependencyHealthState;
    readonly ttlMonitor: DependencyHealthState;
    readonly reconciliation: DependencyHealthState;
  };
  readonly metrics: {
    readonly lagLedgers: number;
    readonly openDiscrepancies: number;
    readonly unverifiableGaps: number;
    readonly outboxPendingCount: number;
    readonly outboxDeadLetterCount: number;
    readonly quarantinedAttemptCount: number;
    readonly stalledPactCount: number;
  };
  readonly alerts: readonly MonitoringAlert[];
}

export class SettlementMonitorError extends Error {
  constructor(
    public readonly code: 'INVALID_MONITORING_CONFIG' | 'TELEMETRY_SECRET_LEAK',
    message: string,
  ) {
    super(message);
    this.name = 'SettlementMonitorError';
  }
}

const SENSITIVE_KEY_PATTERN =
  /(secret|seed|mnemonic|privatekey|password|token|apikey|authorization|agreementtext|privateterms|evidence)/i;
const STELLAR_SECRET_RE = /\bS[A-Z2-7]{55}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._-]{16,}/gi;

export function sanitizeTelemetryDetails(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      out[k] = v.replace(STELLAR_SECRET_RE, '[REDACTED]').replace(BEARER_RE, 'Bearer [REDACTED]');
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        typeof item === 'string'
          ? item.replace(STELLAR_SECRET_RE, '[REDACTED]').replace(BEARER_RE, 'Bearer [REDACTED]')
          : item,
      );
    } else if (v && typeof v === 'object') {
      out[k] = sanitizeTelemetryDetails(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function validateThresholds(raw: Partial<MonitoringThresholds> = {}): MonitoringThresholds {
  const t: MonitoringThresholds = { ...DEFAULT_MONITORING_THRESHOLDS, ...raw };
  const positive: Array<keyof MonitoringThresholds> = [
    'rpcMaxLatencyMs',
    'rpcMaxLedgerStallSec',
    'providerMaxLatencyMs',
    'indexerMaxLagLedgers',
    'indexerMaxStallSec',
    'outboxMaxPendingCount',
    'outboxMaxOldestPendingSec',
    'settlementStallAgeSec',
  ];
  for (const k of positive) {
    if (!Number.isFinite(t[k]) || t[k] <= 0) {
      throw new SettlementMonitorError(
        'INVALID_MONITORING_CONFIG',
        `Threshold "${k}" must be a positive finite number`,
      );
    }
  }
  if (!Number.isFinite(t.providerMaxErrorRate) || t.providerMaxErrorRate <= 0 || t.providerMaxErrorRate > 1) {
    throw new SettlementMonitorError(
      'INVALID_MONITORING_CONFIG',
      'Threshold "providerMaxErrorRate" must be in (0, 1]',
    );
  }
  if (
    !Number.isFinite(t.sponsorWarnUtilizationRatio) ||
    t.sponsorWarnUtilizationRatio <= 0 ||
    t.sponsorWarnUtilizationRatio > 1
  ) {
    throw new SettlementMonitorError(
      'INVALID_MONITORING_CONFIG',
      'Threshold "sponsorWarnUtilizationRatio" must be in (0, 1]',
    );
  }
  for (const k of ['outboxMaxDeadLetterCount', 'outboxMaxExpiredLeaseCount', 'ttlMaxFailedAddresses'] as const) {
    if (!Number.isInteger(t[k]) || t[k] < 0) {
      throw new SettlementMonitorError(
        'INVALID_MONITORING_CONFIG',
        `Threshold "${k}" must be a non-negative integer`,
      );
    }
  }
  return t;
}

function buildAlert(params: Omit<MonitoringAlert, 'alertId'>): MonitoringAlert {
  const alertId = createHash('sha256')
    .update(`pact-136.v1:${params.component}:${params.code}`)
    .digest('hex')
    .slice(0, 16);
  return Object.freeze({ alertId, ...params });
}

export function evaluateSettlementHealth(
  snapshot: SettlementHealthSnapshot,
  rawThresholds?: Partial<MonitoringThresholds>,
): SettlementMonitoringReport {
  const thresholds = validateThresholds(rawThresholds);
  const corr = snapshot.correlationId ?? null;
  const alerts: MonitoringAlert[] = [];
  const stalled = new Set<string>();

  for (const list of [
    snapshot.provider.stalledPactIds,
    snapshot.indexer.stalledPactIds,
    snapshot.outbox.stalledPactIds,
    snapshot.reconciliation.discrepantPactIds,
  ]) {
    if (Array.isArray(list)) {
      for (const id of list) {
        if (id.trim()) stalled.add(id.trim());
      }
    }
  }

  let rpcState: DependencyHealthState = 'ok';
  if (!snapshot.rpc.reachable) {
    rpcState = 'down';
    alerts.push(
      buildAlert({
        code: 'RPC_UNREACHABLE',
        severity: 'critical',
        component: 'rpc',
        summary: 'Soroban RPC endpoint is unreachable.',
        responderAction: 'Verify SOROBAN_RPC_URL health and pause new intake if outage persists.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#rpc-outage',
        correlationId: corr,
        metrics: { latencyMs: snapshot.rpc.latencyMs },
      }),
    );
  } else if (snapshot.rpc.lastLedgerAdvanceAgeSec > thresholds.rpcMaxLedgerStallSec) {
    rpcState = 'down';
    alerts.push(
      buildAlert({
        code: 'RPC_LEDGER_STALLED',
        severity: 'critical',
        component: 'rpc',
        summary: 'Soroban RPC latest ledger has stopped advancing.',
        responderAction: 'Fail over to verified secondary RPC endpoint for the pinned network.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#rpc-outage',
        correlationId: corr,
        metrics: { lastLedgerAdvanceAgeSec: snapshot.rpc.lastLedgerAdvanceAgeSec },
      }),
    );
  } else if (snapshot.rpc.latencyMs > thresholds.rpcMaxLatencyMs) {
    rpcState = 'degraded';
    alerts.push(
      buildAlert({
        code: 'RPC_HIGH_LATENCY',
        severity: 'warning',
        component: 'rpc',
        summary: 'Soroban RPC latency exceeded threshold.',
        responderAction: 'Inspect RPC rate limits and polling load.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#rpc-outage',
        correlationId: corr,
        metrics: { latencyMs: snapshot.rpc.latencyMs },
      }),
    );
  }

  let providerState: DependencyHealthState = 'ok';
  if (!snapshot.provider.reachable) {
    providerState = 'down';
    alerts.push(
      buildAlert({
        code: 'PROVIDER_OUTAGE',
        severity: 'critical',
        component: 'provider',
        summary: 'Escrow provider boundary is unreachable.',
        responderAction: 'Keep reservations locked and run reconcileAfterOutage before retry.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#provider-outage',
        correlationId: corr,
        metrics: { providerId: snapshot.provider.providerId },
      }),
    );
  } else if (
    snapshot.provider.errorRate > thresholds.providerMaxErrorRate ||
    snapshot.provider.latencyMs > thresholds.providerMaxLatencyMs
  ) {
    providerState = 'degraded';
    alerts.push(
      buildAlert({
        code: 'PROVIDER_DEGRADED',
        severity: 'warning',
        component: 'provider',
        summary: 'Escrow provider error rate or latency exceeded threshold.',
        responderAction: 'Monitor 5xx ratio and pause intake if provider continues degrading.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#provider-outage',
        correlationId: corr,
        metrics: { errorRate: snapshot.provider.errorRate, latencyMs: snapshot.provider.latencyMs },
      }),
    );
  }

  if (snapshot.provider.quarantinedAttemptCount > 0) {
    providerState = 'down';
    alerts.push(
      buildAlert({
        code: 'SETTLEMENT_ATTEMPT_QUARANTINED',
        severity: 'critical',
        component: 'provider',
        summary: 'PACT-036 settlement attempt quarantined due to canonical contradiction.',
        responderAction: 'Reconcile quarantined attempt against canonical Soroban ledger effects.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#quarantined-settlement',
        correlationId: corr,
        metrics: { quarantinedAttemptCount: snapshot.provider.quarantinedAttemptCount },
      }),
    );
  }

  const lagLedgers = Math.max(0, snapshot.rpc.latestLedger - snapshot.indexer.indexedLedger);
  let indexerState: DependencyHealthState = 'ok';
  if (!snapshot.indexer.running || snapshot.indexer.lastAdvanceAgeSec > thresholds.indexerMaxStallSec) {
    indexerState = 'down';
    alerts.push(
      buildAlert({
        code: 'INDEXER_CURSOR_STALLED',
        severity: 'critical',
        component: 'indexer',
        summary: 'Payment projection indexer cursor stalled.',
        responderAction: 'Mark projections stale, inspect indexer logs, and run PACT-074 reconciliation.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#indexer-stall',
        correlationId: corr,
        metrics: { lastAdvanceAgeSec: snapshot.indexer.lastAdvanceAgeSec, lagLedgers },
      }),
    );
  }
  if (lagLedgers > thresholds.indexerMaxLagLedgers) {
    if (indexerState === 'ok') indexerState = 'degraded';
    alerts.push(
      buildAlert({
        code: 'INDEXER_LAG_EXCEEDED',
        severity: lagLedgers > thresholds.indexerMaxLagLedgers * 2 ? 'critical' : 'warning',
        component: 'indexer',
        summary: 'Indexer ledger lag exceeded threshold.',
        responderAction: 'Inspect indexer poll interval and DB write latency.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#indexer-stall',
        correlationId: corr,
        metrics: { lagLedgers },
      }),
    );
  }

  let outboxState: DependencyHealthState = 'ok';
  if (snapshot.outbox.deadLetterCount > thresholds.outboxMaxDeadLetterCount) {
    outboxState = 'down';
    alerts.push(
      buildAlert({
        code: 'OUTBOX_DEAD_LETTER',
        severity: 'critical',
        component: 'outbox',
        summary: 'Durable outbox has dead-lettered jobs.',
        responderAction: 'Inspect redacted dead-letter jobs and replay once downstream recovers.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#outbox-backlog',
        correlationId: corr,
        metrics: { deadLetterCount: snapshot.outbox.deadLetterCount },
      }),
    );
  }
  if (snapshot.outbox.expiredLeaseCount > thresholds.outboxMaxExpiredLeaseCount) {
    if (outboxState === 'ok') outboxState = 'degraded';
    alerts.push(
      buildAlert({
        code: 'OUTBOX_LEASE_EXPIRED',
        severity: 'warning',
        component: 'outbox',
        summary: 'Outbox worker leases expired before job completion.',
        responderAction: 'Check worker health and allow fencing-token lease takeover.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#outbox-backlog',
        correlationId: corr,
        metrics: { expiredLeaseCount: snapshot.outbox.expiredLeaseCount },
      }),
    );
  }
  if (
    snapshot.outbox.pendingCount > thresholds.outboxMaxPendingCount ||
    snapshot.outbox.oldestPendingAgeSec > thresholds.outboxMaxOldestPendingSec
  ) {
    if (outboxState === 'ok') outboxState = 'degraded';
    alerts.push(
      buildAlert({
        code: 'OUTBOX_BACKLOG_HIGH',
        severity: 'warning',
        component: 'outbox',
        summary: 'Outbox pending depth or age exceeded threshold.',
        responderAction: 'Scale outbox workers or inspect downstream delivery sink.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#outbox-backlog',
        correlationId: corr,
        metrics: {
          pendingCount: snapshot.outbox.pendingCount,
          oldestPendingAgeSec: snapshot.outbox.oldestPendingAgeSec,
        },
      }),
    );
  }

  let sponsorState: DependencyHealthState = 'ok';
  const maxSponsorRatio = Math.max(
    snapshot.sponsor.dailyTxRatio,
    snapshot.sponsor.monthlyTxRatio,
    snapshot.sponsor.monthlyStroopsRatio,
  );
  if (snapshot.sponsor.misconfigured) {
    sponsorState = 'down';
    alerts.push(
      buildAlert({
        code: 'SPONSOR_MISCONFIGURED',
        severity: 'critical',
        component: 'sponsor',
        summary: 'Sponsorship budget is misconfigured while enforced.',
        responderAction: 'Fix sponsorship caps and verify with cost-model.mjs --check-caps.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#sponsor-exhaustion',
        correlationId: corr,
        metrics: { enforced: snapshot.sponsor.enforced },
      }),
    );
  } else if (snapshot.sponsor.exhaustedCount > 0 || maxSponsorRatio >= 1) {
    sponsorState = 'degraded';
    alerts.push(
      buildAlert({
        code: 'SPONSORSHIP_EXHAUSTED',
        severity: 'warning',
        component: 'sponsor',
        summary: 'Sponsorship cap exhausted; self-pay fallback (HTTP 402) active.',
        responderAction: 'Review cost-model evidence before raising caps or keep self-pay active.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#sponsor-exhaustion',
        correlationId: corr,
        metrics: { exhaustedCount: snapshot.sponsor.exhaustedCount },
      }),
    );
  } else if (maxSponsorRatio >= thresholds.sponsorWarnUtilizationRatio) {
    sponsorState = 'degraded';
    alerts.push(
      buildAlert({
        code: 'SPONSORSHIP_CAP_NEAR_LIMIT',
        severity: 'warning',
        component: 'sponsor',
        summary: 'Sponsorship utilization crossed warning threshold.',
        responderAction: 'Audit sponsorship traffic and review pilot cap sizing.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#sponsor-exhaustion',
        correlationId: corr,
        metrics: { maxRatio: maxSponsorRatio },
      }),
    );
  }

  let ttlState: DependencyHealthState = 'ok';
  if (!snapshot.ttlMonitor.healthy || snapshot.ttlMonitor.failedCount > thresholds.ttlMaxFailedAddresses) {
    ttlState = 'degraded';
    alerts.push(
      buildAlert({
        code: 'TTL_MONITOR_FAILURE',
        severity: 'warning',
        component: 'ttl_monitor',
        summary: 'Soroban TTL monitor reported failed archival bumps.',
        responderAction: 'Verify ORACLE_PRIVATE_KEY balance/sponsorship budget and RPC health.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#ttl-monitor',
        correlationId: corr,
        metrics: {
          nearExpiryCount: snapshot.ttlMonitor.nearExpiryCount,
          failedCount: snapshot.ttlMonitor.failedCount,
        },
      }),
    );
  }

  let reconciliationState: DependencyHealthState = 'ok';
  if (
    !snapshot.reconciliation.clean ||
    snapshot.reconciliation.openDiscrepancies > 0 ||
    snapshot.reconciliation.unverifiableGaps > 0
  ) {
    reconciliationState = 'down';
    alerts.push(
      buildAlert({
        code: 'RECONCILIATION_DISCREPANCY',
        severity: 'critical',
        component: 'reconciliation',
        summary: 'Money reconciliation is not clean; block intake unpause.',
        responderAction: 'Run PACT-074 archival backfill and recovery.mjs reconciliation.',
        runbookRef: 'deploy/payment-pacts/SETTLEMENT_MONITORING.md#reconciliation-mismatch',
        correlationId: corr,
        metrics: {
          openDiscrepancies: snapshot.reconciliation.openDiscrepancies,
          unverifiableGaps: snapshot.reconciliation.unverifiableGaps,
        },
      }),
    );
  }

  if (Array.isArray(snapshot.activePendingPacts)) {
    for (const pact of snapshot.activePendingPacts) {
      if (pact.ageSec > thresholds.settlementStallAgeSec) {
        stalled.add(pact.pactId);
      }
    }
  }

  const stalledPactIds = [...stalled].sort();
  if (stalledPactIds.length > 0) {
    alerts.push(
      buildAlert({
        code: 'STALLED_PACT_DETECTED',
        severity: 'critical',
        component: 'reconciliation',
        summary: 'Stalled or discrepant pacts detected; flag read status as untrusted.',
        responderAction: 'Display stale-status warning and reconcile canonical escrow state.',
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
    snapshot.provider.quarantinedAttemptCount > 0 ||
    rpcState === 'down' ||
    indexerState === 'down' ||
    stalledPactIds.length > 0;

  const statusTrust: StatusTrustLevel = isUntrusted
    ? 'untrusted_quarantined'
    : hasCritical || hasWarning
      ? 'stale_warning'
      : 'trusted';

  return Object.freeze({
    version: 'pact-136.v1',
    observedAtIso: snapshot.observedAtIso,
    network: snapshot.network,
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
      openDiscrepancies: snapshot.reconciliation.openDiscrepancies,
      unverifiableGaps: snapshot.reconciliation.unverifiableGaps,
      outboxPendingCount: snapshot.outbox.pendingCount,
      outboxDeadLetterCount: snapshot.outbox.deadLetterCount,
      quarantinedAttemptCount: snapshot.provider.quarantinedAttemptCount,
      stalledPactCount: stalledPactIds.length,
    }),
    alerts: Object.freeze(alerts),
  });
}

export function renderSettlementPrometheusMetrics(report: SettlementMonitoringReport): string {
  const trustNumeric =
    report.statusTrust === 'trusted' ? 2 : report.statusTrust === 'stale_warning' ? 1 : 0;
  const lines = [
    '# HELP pactum_settlement_status_trust Settlement status trust level (2=trusted, 1=stale_warning, 0=untrusted_quarantined)',
    '# TYPE pactum_settlement_status_trust gauge',
    `pactum_settlement_status_trust ${trustNumeric}`,
    '# HELP pactum_settlement_stalled_pacts_total Number of stalled or discrepant pacts detected',
    '# TYPE pactum_settlement_stalled_pacts_total gauge',
    `pactum_settlement_stalled_pacts_total ${report.stalledPactIds.length}`,
  ];
  for (const alert of report.alerts) {
    lines.push(
      `pactum_settlement_monitoring_alert{code="${alert.code}",severity="${alert.severity}",component="${alert.component}"} 1`,
    );
  }
  return `${lines.join('\n')}\n`;
}
