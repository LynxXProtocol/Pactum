# Dependency Outage & Settlement Monitoring (`PACT-136` / `#514`)

**Version:** `pact-136.v1`  
**CLI / Evaluator:** [`deploy/payment-pacts/settlement-monitoring.mjs`](./settlement-monitoring.mjs)  
**Backend Module:** [`backend/src/health/settlementMonitor.ts`](../../backend/src/health/settlementMonitor.ts)  
**Fault-Injection Fixture:** [`deploy/payment-pacts/monitoring-fault-injection.fixture.json`](./monitoring-fault-injection.fixture.json)

## 1. Purpose & Fail-Closed Status Trust Model

Stalled RPC endpoints, lagging indexers, dead-lettered outbox jobs, quarantined settlement attempts, or reconciliation discrepancies must never be presented to users as clean settlement finality. The monitoring evaluator produces an explicit `statusTrust` signal:

| `statusTrust` | Meaning | Caller / UI / Operator Behavior |
| --- | --- | --- |
| `trusted` | All dependencies healthy and `reconciliation.clean === true` | Normal reads and operations permitted |
| `stale_warning` | Non-blocking degradation (`SPONSORSHIP_EXHAUSTED`, outbox backlog, TTL failures, moderate RPC/provider latency) | Surface degraded/self-pay guidance; keep canonical reconciliation running |
| `untrusted_quarantined` | Critical outage or discrepancy (`RPC_UNREACHABLE`, `INDEXER_CURSOR_STALLED`, `SETTLEMENT_ATTEMPT_QUARANTINED`, `RECONCILIATION_DISCREPANCY`, or `stalledPactIds.length > 0`) | Display stale-status warning on affected pacts; block intake unpause until canonical reconciliation passes |

## 2. Safe Default Thresholds

| Threshold | Safe Default | Purpose |
| --- | --- | --- |
| `rpcMaxLatencyMs` | `2000` | Warn on elevated Soroban RPC response latency |
| `rpcMaxLedgerStallSec` | `120` | Page critical if RPC latest ledger stops advancing |
| `providerMaxLatencyMs` / `providerMaxErrorRate` | `3000` ms / `0.05` | Warn on elevated escrow provider latency or 5xx rate |
| `indexerMaxLagLedgers` / `indexerMaxStallSec` | `60` ledgers / `300` s | Detect lagging or stalled projection cursor |
| `outboxMaxPendingCount` / `outboxMaxOldestPendingSec` | `100` jobs / `300` s | Detect outbox queue backlog |
| `outboxMaxDeadLetterCount` / `outboxMaxExpiredLeaseCount` | `0` / `0` | Fail closed on dead-lettered jobs or expired worker leases |
| `sponsorWarnUtilizationRatio` | `0.85` | Warn before daily/monthly sponsorship caps exhaust |
| `ttlMaxFailedAddresses` | `0` | Alert on any `TtlMonitor` archival bump failure |
| `settlementStallAgeSec` | `180` | Flag pending/awaiting-confirmation pacts as stalled |

Invalid or negative thresholds throw `MonitoringConfigError` (`INVALID_MONITORING_CONFIG`, exit `2`).

## 3. Alert Catalog & Responder Actions

### `RPC_UNREACHABLE` / `RPC_LEDGER_STALLED` (`#rpc-outage`)
- **Action:** Verify `SOROBAN_RPC_URL` via `getHealth`, fail over to a verified network-pinned RPC endpoint, and pause new intake (`pause_intake`) while keeping exits open if outage exceeds 2 checks.

### `PROVIDER_OUTAGE` / `PROVIDER_DEGRADED` (`#provider-outage`)
- **Action:** Keep existing idempotency reservations locked (never blindly resubmit), then invoke `EscrowProviderBoundary.reconcileAfterOutage` once the provider responds.

### `SETTLEMENT_ATTEMPT_QUARANTINED` (`#quarantined-settlement`)
- **Action:** Inspect the quarantined `PACT-036` execution record against canonical Soroban ledger effects before clearing or retrying.

### `INDEXER_CURSOR_STALLED` / `INDEXER_LAG_EXCEEDED` (`#indexer-stall`)
- **Action:** Mark read projections stale, inspect `backend/src/workers/indexer.ts` logs and RPC reachability, and run `PACT-074` archival backfill + reconciliation after recovery.

### `OUTBOX_DEAD_LETTER` / `OUTBOX_LEASE_EXPIRED` (`#outbox-backlog`)
- **Action:** Inspect redacted `PACT-076` dead-letter job payloads (`redactOutboxDiagnostics`), verify worker liveness, and replay authorized jobs after downstream recovery.

### `SPONSORSHIP_EXHAUSTED` / `SPONSOR_MISCONFIGURED` (`#sponsor-exhaustion`)
- **Action:** Validate cap configuration with `node deploy/payment-pacts/cost-model.mjs --config deploy/payment-pacts/benchmark-evidence.sample.json --check-caps`; keep explicit HTTP `402` self-pay fallback active.

### `TTL_MONITOR_FAILURE` (`#ttl-monitor`)
- **Action:** Verify `ORACLE_PRIVATE_KEY` fee balance/sponsorship budget and RPC health, then re-run `backend/src/indexer/ttl-monitor.ts`.

### `RECONCILIATION_DISCREPANCY` & `STALLED_PACT_DETECTED` (`#reconciliation-mismatch`, `#stalled-pacts`)
- **Action:** Hold intake paused, run `deploy/payment-pacts/recovery.mjs` + `PACT-074` reconciliation until `reconciliation.clean === true`, and surface stale-status banners on affected pacts.

## 4. Privacy, Access Boundaries, Retention & Rollback

- **No private telemetry:** `assertTelemetryRedacted` and `sanitizeTelemetryDetails` strip or reject Stellar `S...` seeds, bearer tokens, private agreement terms, and raw evidence payloads. Alerts carry `alertId`, `code`, `severity`, `component`, aggregate counts, `correlationId`, and `pactId` only.
- **Access boundaries:** `/health` and `/ready` expose dependency status strings only; `/metrics` and `settlement-monitoring.mjs` alerts are operator-only telemetry surfaces; user-facing pact endpoints expose only redacted `statusTrust` / stale warnings.
- **Retention & evidence collection:** Retain redacted alert snapshots and Prometheus scrapes for at least 30 days (aligned with incident audit logs), and archive fault-injection output with commit SHAs during release checks.
- **Rollback:** Monitoring is read-only and additive. To roll back a noisy threshold change without blinding critical outages, revert only the threshold commit and re-run the fault-injection `--check` gate below.

## 5. Fault-Injection Validation & Expected Output

```bash
# Run deterministic unit + fault-injection tests
node --test deploy/payment-pacts/settlement-monitoring.test.mjs

# Run the fault-injection suite directly (exits 0 only when every fault alert fires AND final recovery clears to trusted)
node deploy/payment-pacts/settlement-monitoring.mjs \
  --fault-injection deploy/payment-pacts/monitoring-fault-injection.fixture.json \
  --check

# Compile and run backend health tests (readiness + settlementMonitor)
npm run test:health --workspace=backend
```

Expected fault-injection JSON summary: `"ok": true`, `"passedScenarios": 6`, `"totalScenarios": 6`, `"recoveredCleanly": true`.
