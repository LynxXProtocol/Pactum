# Payment Pacts pilot cost and capacity limits

This folder publishes the **measured pilot cost model** and the **operator spending/capacity caps** for the Payment Pacts pilot (issue #386). It is intentionally a deployment/operator artifact: it does not change contract behavior, does not add a new payment flow, and does not contain secrets or production credentials.

## Scope

- Estimates Soroban fee-sponsorship, reminder, storage, and infrastructure costs from **measured** benchmark evidence at a proposed pilot volume.
- Documents hard spending/capacity caps and the **user-visible behavior when sponsorship is exhausted**.
- Provides a deterministic recalculation command and a misconfiguration/failure path with rollback.

## Inputs (measured evidence)

The model is driven by a benchmark evidence JSON file. A representative, non-secret sample is included:

- `deploy/payment-pacts/benchmark-evidence.sample.json`

The evidence file is the place to record measurements taken from a real pilot/staging run:

| Field                                                        | How to measure                                                                                                                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pilotVolume.*`                                              | Count of commitments/attestations/disputes/reminders/TTL bumps over the measurement window (TimescaleDB `commitment_outcomes`/event logs + reminder worker logs). |
| `measured.soroban.avgFeeStroopsPerTx` / `p95FeeStroopsPerTx` | Mean/p95 `fee_charged` (stroops) for sponsored Soroban transactions in the window (Horizon/Soroban RPC tx records).                                               |
| `measured.storage.postgresRowBytes.*`                        | `pg_column_size` / table sampling for the listed tables at the measured volume.                                                                                   |
| `measured.storage.redisBytesPer*`                            | `MEMORY USAGE` sampling for reputation/active-pact keys.                                                                                                          |
| `measured.reminders.*`                                       | Reminder delivery attempts and per-notification provider cost (in-app channel = 0).                                                                               |
| `pricing.*`                                                  | Operator-supplied XLM/USD and infra allocation for the pilot deployment profile.                                                                                  |
| `caps.*`                                                     | Operator-configured spending/capacity limits (see below).                                                                                                         |

> Do not paste secret keys, private agreement terms, or sensitive production data into the evidence file, logs, screenshots, or PRs. Use aggregate counts and sampled measurements only.

## Recalculate estimates (validation)

From the repo root, using the attached sample benchmark evidence:

```bash
node deploy/payment-pacts/cost-model.mjs --config deploy/payment-pacts/benchmark-evidence.sample.json
```

Machine-readable output (for review artifacts / CI):

```bash
node deploy/payment-pacts/cost-model.mjs --config deploy/payment-pacts/benchmark-evidence.sample.json --format json --out deploy/payment-pacts/cost-report.json
```

Cap check (exits non-zero when any cap is exceeded):

```bash
node deploy/payment-pacts/cost-model.mjs --config deploy/payment-pacts/benchmark-evidence.sample.json --check-caps
```

The sample evidence produces a report that is within the configured caps (exit code `0` with `--check-caps`).

### Misconfigured / failure path (and rollback)

The model fails closed on bad input so an operator cannot make a cap decision from a partial report.

1. **Missing/malformed evidence (misconfigured path):**

   ```bash
   node deploy/payment-pacts/cost-model.mjs --config deploy/payment-pacts/does-not-exist.json
   ```

   Expected: exit code `2` with `Configuration error: Config file not found ...` and a pointer to this README. No report is written.

2. **Cap exceeded:** run with a tightened cap (e.g. set `caps.maxSponsoredTxPerMonth` below the observed volume) and `--check-caps`.
   Expected: exit code `3` and a `Cap check failed: ...` line naming the exceeded cap.

3. **Rollback / safe default:** sponsorship budget enforcement is **off by default** (existing behavior preserved). To enable capped sponsorship, an operator opts in with `SPONSORSHIP_BUDGET_ENFORCED=true` and a configured cap set; when enforcement is enabled, misconfiguration fails closed at startup and exhaustion returns the explicit `SPONSORSHIP_EXHAUSTED` error (no silent drop). To roll back a bad cap or evidence change, revert the evidence/cap commit and re-run the cap check against the last known-good evidence:
   ```bash
   git revert <bad-commit-sha>
   node deploy/payment-pacts/cost-model.mjs --config deploy/payment-pacts/benchmark-evidence.sample.json --check-caps
   ```
   Reverting restores the previous caps/evidence. If an operator needs immediate safety, set `SPONSORSHIP_ENABLED=false` (with enforcement on) or disable enforcement to return to legacy behavior, then redeploy.

## Spending caps (pilot)

Caps are operator-enforced limits. The values in `benchmark-evidence.sample.json` are the pilot defaults; operators must size them to their own budget and evidence.

| Cap                                | Purpose                           | Pilot default (sample)       |
| ---------------------------------- | --------------------------------- | ---------------------------- |
| `maxSponsoredTxPerDay`             | bounds burst spend / abuse        | 50 tx/day                    |
| `maxSponsoredTxPerMonth`           | bounds monthly sponsored volume   | 1200 tx/month                |
| `maxSponsoredStroopsPerMonth`      | hard monthly fee budget (stroops) | 300,000,000 stroops (30 XLM) |
| `maxReminderNotificationsPerMonth` | bounds reminder fan-out           | 10,000 / month               |
| `maxActivePacts`                   | bounds working-set / support load | 1,000 active pacts           |
| `maxStorageGb`                     | bounds Postgres allocation growth | 30 GB                        |

**Enforcement rule:** when any sponsorship cap is reached (or the sponsorship budget is exhausted), the system **stops sponsoring fees**; it does **not** create/attest on the user's behalf and does not retry indefinitely. Pact state already recorded on-chain remains valid.

## What users see when sponsorship is exhausted

This is the user-facing contract for the pilot. The API/UI must surface an explicit, actionable state (no silent failure, no hidden retry loop).

- **HTTP status:** `402 Payment Required` (sponsorship budget exhausted / not available for this action).
- **Machine-readable error code:** `SPONSORSHIP_EXHAUSTED`.
- **User message (plain language):** "Pactum can't cover the network fee for this action right now because the pilot sponsorship limit has been reached. You can still continue by paying the network fee from your own wallet, or try again after the sponsorship budget resets."
- **What still works:** viewing existing pacts, history, and reputation; exporting; any action that does not require a sponsored on-chain transaction.
- **What requires user action:** creating/attesting/disputing a pact that would need a sponsored transaction can be retried with a user-funded wallet (self-pay) when supported by the client; otherwise wait for the operator to raise/reset the cap.

Example response body (contract):

```json
{
  "error": {
    "code": "SPONSORSHIP_EXHAUSTED",
    "message": "Pactum can't cover the network fee for this action right now because the pilot sponsorship limit has been reached. You can still continue by paying the network fee from your own wallet, or try again after the sponsorship budget resets.",
    "sponsorship": {
      "sponsored": false,
      "reason": "monthly_cap_reached",
      "cap": { "metric": "maxSponsoredStroopsPerMonth", "limit": 300000000, "used": 300000000 },
      "resetsAt": "2027-01-01T00:00:00Z",
      "selfPayAvailable": true
    }
  }
}
```

Recovery behavior:

- **Operator:** top up / raise the cap only with evidence (re-run the cost model), or wait for the next budget window; confirm with `--check-caps`.
- **User:** retry with self-pay wallet funding, or retry after reset. No data loss; no pending sponsored action is silently dropped without this error.

## Dependencies and assumptions

- **PACT-062 / PACT-075 / PACT-140 / PACT-141:** this issue publishes the cost model, caps, and the exhaustion contract. Where those dependencies define the runtime sponsorship meter/enforcement or UX wiring, this work assumes their agreed interface: a sponsorship decision point that can return the `SPONSORSHIP_EXHAUSTED` payload above and a counter/ledger for `used` vs `cap`. No prerequisite work is duplicated here.
- The on-chain fee payer today is the configured oracle/indexer key (`ORACLE_PRIVATE_KEY` used by `SorobanClient` / the TTL monitor); measured `fee_charged` for those transactions is the sponsorship cost basis.
- The pilot reminder channel is in-app/polling (no paid provider cost) unless a provider is configured; provider cost is a first-class input in the evidence file.
- `ttlBumpTransactions` are counted as sponsored maintenance transactions because `TtlMonitor` submits them via the service key.

## Files

- `deploy/payment-pacts/benchmark-evidence.sample.json` — measured benchmark evidence (sample, no secrets).
- `deploy/payment-pacts/cost-model.mjs` — deterministic cost/capacity calculator + cap check.
- `deploy/payment-pacts/README.md` — this document (caps, exhaustion behavior, verification/rollback).
- `deploy/payment-pacts/INCIDENT_AND_ROLLBACK.md` — deployment rollback, intake pause, contract-upgrade separation, and tabletop recovery runbook (`PACT-142` / `#466`).
- `deploy/payment-pacts/incident-rollback.mjs` — enforceable incident/rollback gate & tabletop CLI.
