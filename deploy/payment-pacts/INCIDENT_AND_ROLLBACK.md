# Payment Pacts Deployment Rollback & Incident Procedures (PACT-142 / #466)

This runbook defines how Pactum recovers from a bad application or worker release while preserving all unsettled escrow obligations and keeping Soroban contract upgrades strictly separated.

## 1. Three-Lane Separation Invariant

| Operational Lane                                                                                               | What Can Change During Incident                                                                                      | Unsettled Funds & Contracts                                                                                                        | Recovery Mechanism                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. App & Worker Rollback** (`docker-compose.yml`, `deploy/payment-pacts/staging/docker-compose.staging.yml`) | Stateless API, UI, `backend/src/workers/indexer.ts`, `backend/src/indexer/ttl-monitor.ts` containers/images          | **Never mutated or forfeited.** Additive-only DB migrations; never run destructive `DROP` down-migrations on projection tables     | Pin and redeploy previous known-good image tags; re-verify `/ready`                                                                                                                 |
| **2. Constrained Intake Pause** (`PACT-047` / `#489`)                                                          | New commitment/binding intake paused (`pause_intake` on `RegistryContract` + HTTP `503 INTAKE_PAUSED` at API intake) | **Exits stay open:** delivery approval, disputes, refunds, `finalize_binding`, self-pay exits, and `TtlMonitor` TTL bumps continue | `pause_intake` by `admin` or `pause_guardian`; `unpause_intake` only after clean reconciliation                                                                                     |
| **3. Contract Upgrades** (`docs/upgradeability.md`)                                                            | `RegistryContract` Wasm hash via `TimelockContract` (`MIN_DELAY = 604800s` / 7 days)                                 | Existing unsettled pacts remain bound to their canonical escrow & terms                                                            | Guardian executes `cancel` veto on queued upgrade proposals (`contracts/scripts/propose-upgrade.sh`, `verify-proposal.sh`, `execute-upgrade.sh`); never hot-swapped in app rollback |

## 2. Incident Ownership Matrix

Every incident declaration fails closed unless all four roles are explicitly assigned:

| Role                                                | Responsibility                                                                                                                                                         |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Incident Commander**                              | Declares incident severity, coordinates timeline, approves phase transitions                                                                                           |
| **Intake Pause Owner** (`pause_guardian` / `admin`) | Executes `pause_intake` on-chain and enables API intake pause while confirming exits and `TtlMonitor` remain active                                                    |
| **Reconciliation Owner**                            | Replays canonical Soroban events (`deploy/payment-pacts/recovery.mjs` + `PACT-074` reconciler), verifies unsettled totals (`bigint` stroops), and gates intake unpause |
| **User Communication Owner**                        | Publishes privacy-safe status notice (`INTAKE_PAUSED_EXITS_OPEN` -> `RECOVERED_PENDING_UNPAUSE` -> `NORMAL`) without exposing private agreement terms or addresses     |

## 3. Incident Containment & Rollback Sequence

1. **Contain (Intake Pause, Keep Exits + TTL Alive):**
   - Pause new pact intake (`pause_intake`) so no new agreements enter a degraded release.
   - Keep `backend/src/indexer/ttl-monitor.ts` and settlement exit paths (deliveries, approvals, disputes, refunds) active so Soroban persistent entries do not expire and users can always exit.
   - User Communication Owner publishes the `INTAKE_PAUSED_EXITS_OPEN` notice (API returns `503 INTAKE_PAUSED` on new intake).
2. **Rollback Stateless App & Workers:**
   - Roll back API, UI, and worker images (`api`, `ui`, `indexer`, `ttl-monitor`) to the last known-good release tag (`rollbackTargetTag`).
   - Database migrations follow `additive-only` policy; if projection rows drifted, truncate/rebuild projections via `rebuildPaymentProjectionFromEvents` rather than deleting canonical records.
   - If a contract upgrade was also queued in `TimelockContract`, the guardian vetoes it via `cancel`; app rollback never attempts to bypass the 7-day timelock.
3. **Reconcile Unsettled Obligations Before Resuming:**
   - Run `evaluateRecoveryReconciliation` against canonical on-chain escrow balances and approved Soroban events.
   - **Fail-closed gate:** While `reconciliation.clean === false` (any discrepancy or `unverifiable` gap), `canResumeIntake` remains `false` and intake remains paused.
4. **Verify & Resume:**
   - Once `reconciliation.clean === true` and `canonicalUnsettledTotalStroops` matches pre-incident obligations, unpause intake (`unpause_intake`) and publish `NORMAL` notice.

## 4. Dependency Interface Assumptions

| Dependency        | Status | Interface Assumption                                                                                                                                              |
| ----------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PACT-047` (#489) | Merged | `RegistryContract::pause_intake` / `unpause_intake` blocks new intake while keeping `resolve_dispute`, refunds, and exits open (`contracts/registry/src/lib.rs`). |
| `PACT-135` (#513) | Merged | Reuses `rebuildPaymentProjectionFromEvents` and `reconcileUnsettledFunds` from [`deploy/payment-pacts/recovery.mjs`](./recovery.mjs).                             |
| `PACT-138` (#462) | Open   | Assumes release builds tag immutable `api`/`ui`/`indexer` artifacts (`badReleaseTag` / `rollbackTargetTag`) without touching on-chain escrows.                    |

## 5. Reproducible Tabletop Exercise

Follows failed release `v1.4.2-rc1` through intake pause, rollback to `v1.4.1`, discrepancy gate blocking premature unpause, canonical replay reconciliation preserving `210,000,000` stroops of unsettled escrow, and safe resume:

```bash
node deploy/payment-pacts/incident-rollback.mjs --tabletop deploy/payment-pacts/tabletop-incident.fixture.json --check
node --test deploy/payment-pacts/incident-rollback.test.mjs
cd backend && node -r ts-node/register --test src/indexer/ttl-monitor.test.ts
```
