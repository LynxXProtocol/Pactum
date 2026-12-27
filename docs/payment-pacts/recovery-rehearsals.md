# Payment Pacts Destructive Recovery and Reconciliation Rehearsals (PACT-155)

This document defines the isolated staging rehearsal protocol, observed incident timelines, invariant checks, accountability guarantees, rollback procedures, and evidence-retention boundaries for Pactum payment pact recovery and reconciliation (`PACT-155` / issue `#521`).

## Overview

The rehearsal suite exercises real `@pactum/settlement` state machines (`IdempotentSettlementExecutor`, `InMemorySettlementExecutionStore`, `DeliveryLedger`, `DisputeFreezeCoordinator`, `ResolverAllocator`, `DepositReconciler`, `AuthorityBoundaryGuard`, and `assertPerPactFundsConservation`) together with the backup/restore engine in `deploy/payment-pacts/recovery.mjs` across five destructive failure scenarios:

1. **Killed workers** (`killed_workers`): worker crash mid-broadcast, premature lease steal rejection, fencing-lease takeover after expiry, zombie-worker fencing rejection, and canonical recovery.
2. **Provider outage** (`provider_outage`): sustained escrow/RPC provider outage failing closed without balance mutation, outsider authorization rejection, post-outage idempotent recovery, and explicit accountability for pacts remaining unsettled during the outage.
3. **Lost response** (`lost_response`): broadcast lands on-chain while the RPC response drops; same-key retry recovers canonically without re-broadcast; fresh-key retry fails closed (`PACT_ALREADY_SETTLED`); contradictory canonical inspection fails closed (`CONTRADICTORY_CANONICAL_STATE`) and quarantines the pact while blocking subsequent retries (`ATTEMPT_IN_FLIGHT`).
4. **Restore** (`restore`): tamper-evident backup creation, destructive wipe of the primary projection store, fail-closed rejection of tampered DB snapshots, tampered evidence blobs, missing KMS keys, and unapproved event sources, clean restore within `RPO <= 300s` and `RTO <= 1800s`, out-of-order / duplicate canonical event replay, and stray third-party deposit isolation.
5. **Resolver absence** (`resolver_absence`): dispute freeze invalidating prior release authorizations, primary resolver unresponsive past the `7200s` SLA, fail-closed rejection of outsider resolution, unilateral cancellation, admin fund redirection, and frozen mutual-cancel bypass, recovery via PACT-004 zero-overlap backup resolver rotation, and late-returning primary resolver rejection (`PACT_ALREADY_SETTLED`).

Canonical committed evidence artifact:

- **Path:** `tests/payment-pacts/rehearsals/rehearsal-evidence.json`
- **Schema version:** `pact-155.v1`
- **Environment:** `isolated-staging-deterministic`
- **Network / Pinned Ledger:** Stellar `testnet`, ledger `6292302`
- **Canonical Evidence Digest (SHA-256):** `3672c33f1c1833a55ed89161824bba7ba3dc50b415365169e01a051a91009e49`

## Global Invariant Summary

Every rehearsal run evaluates seven global invariants across all rehearsed pacts:

| Invariant                          | Status | Observed Verification Detail                                                                                                                                                          |
| ---------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no_double_release`                | PASS   | All 10 rehearsed pacts had `<= 1` confirmed release (`maxConfirmedReleasesPerPact = 1`, `totalConfirmedReleases = 4`) and `outflow <= credited`.                                      |
| `funds_conservation`               | PASS   | Exact conservation (`credited === released + refunded + agreedFees + remainingBalance`) verified across all 10 pacts.                                                                 |
| `accountable_recovery_path`        | PASS   | All 4 unsettled pacts (`unaccountedUnsettledPacts = 0`) carry an explicit `ownerRole`, `allowedActions`, `blockingCondition`, `nextAction`, `escalationDeadlineAt`, and `runbookRef`. |
| `authorization_boundary_enforced`  | PASS   | All 17 adversarial and fencing boundary probes rejected fail-closed with expected error codes.                                                                                        |
| `idempotent_replay_safe`           | PASS   | Duplicate retries and out-of-order replayed events converged idempotently without duplicating settlement.                                                                             |
| `rpo_rto_and_reconciliation_clean` | PASS   | Clean-environment restore and canonical reconciliation verified clean (`RPO = 120s <= 300s`, `RTO = 300s <= 1800s`, `deploy/payment-pacts/recovery.mjs` cross-check clean).           |
| `secret_hygiene`                   | PASS   | Zero Stellar secret seeds (`S...`), webhook tokens, private keys, or credentials appear in the report or evidence artifacts.                                                          |

## Unsettled Pact Accountability Matrix

No pact with a positive `remainingBalance` is left orphaned after any failure scenario:

| Scenario           | Pact ID                                     | Remaining (stroops) | Status        | Owner Role | Allowed Actions                                                                                                                  | Escalation Deadline (UTC Epoch) |
| ------------------ | ------------------------------------------- | ------------------: | ------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------: |
| `provider_outage`  | `pact-rehearsal-outage-unsettled-002`       |          `50000000` | `funded`      | `buyer`    | `await_delivery`, `escalate_deadline_refund`, `mutual_cancel`                                                                    |                    `1797450000` |
| `lost_response`    | `pact-rehearsal-lost-resp-quarantined-002`  |          `75000000` | `quarantined` | `operator` | `inspect_canonical_horizon_effects`, `verify_escrow_contract_ledger_entry`, `clear_quarantine_after_audit`                       |                    `1797450000` |
| `restore`          | `pact-rehearsal-restore-unsettled-002`      |          `80000000` | `funded`      | `buyer`    | `approve_delivery_release`, `open_dispute`, `mutual_cancel`                                                                      |                    `1797450000` |
| `resolver_absence` | `pact-rehearsal-resolver-absent-frozen-002` |         `120000000` | `frozen`      | `operator` | `rotate_designated_resolver_key_zero_overlap`, `assign_backup_resolver_without_altering_terms`, `submit_dispute_evidence_update` |                    `1797367200` |

## Observed Incident Timelines

### Scenario 1: Killed Workers

**Goal:** Prove that killing a settlement worker after broadcasting a release transaction never produces a second release, enforces fencing leases against premature takeover and zombie workers, and converges cleanly via canonical inspection.

| Offset | Phase               | Actor      | Action                                | Outcome          | Observed Detail                                                                                    |
| ------ | ------------------- | ---------- | ------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------- |
| `+0s`  | `setup`             | `worker-a` | `claim_outbox_lease`                  | `ok`             | Claimed `job-95201bc5c3dcfcc9` with lease `lease-b18c96911fd64707`.                                |
| `+5s`  | `fault_injection`   | `worker-a` | `worker_killed_mid_submission`        | `fault_injected` | `worker-a` crashed (`PROVIDER_OUTAGE`) after broadcast; persisted `status=awaiting_confirmation`.  |
| `+15s` | `adversarial_probe` | `worker-b` | `premature_lease_claim`               | `rejected`       | Rejected fail-closed with `RELEASE_IN_PROGRESS` while `leaseA` was active.                         |
| `+40s` | `recovery`          | `worker-b` | `expired_lease_takeover`              | `ok`             | `worker-b` acquired attempt `#2` with fencing token `lease-f8fd68513577f39d`.                      |
| `+40s` | `adversarial_probe` | `worker-a` | `zombie_stale_lease_completion`       | `rejected`       | Fencing rejected zombie `worker-a` with `REPLAY_DETECTED`.                                         |
| `+42s` | `recovery`          | `worker-b` | `reconcile_and_complete`              | `recovered`      | Recovered `status=paid`, `recovered=true`, `submitCalls=1`, `jobStatus=completed`.                 |
| `+44s` | `verification`      | `worker-b` | `verify_idempotent_no_double_release` | `ok`             | Same-key replay `duplicate=true`; fresh key rejected with `PACT_ALREADY_SETTLED`; `submitCalls=1`. |

**Rollback & Recovery Procedure:**

1. Freeze outbox worker autoscaling and inspect active lease rows (`status = leased`).
2. Wait for the active fencing lease TTL to expire rather than deleting in-flight attempt rows.
3. Run `IdempotentSettlementExecutor.reconcile` against canonical Soroban RPC before re-enabling retries.

### Scenario 2: Provider Outage

**Goal:** Prove that an escrow/RPC outage fails closed without corrupting balances or allowing unauthorized callers through, recovers cleanly once the provider returns, and keeps still-funded pacts explicitly accountable.

| Offset  | Phase               | Actor                      | Action                               | Outcome          | Observed Detail                                                                              |
| ------- | ------------------- | -------------------------- | ------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------- |
| `+0s`   | `adversarial_probe` | `GAVPK5...BLGH` (outsider) | `unauthorized_release_during_outage` | `rejected`       | Outsider rejected with `BUYER_ROLE_REQUIRED` before reaching provider.                       |
| `+10s`  | `fault_injection`   | `escrow-provider`          | `sustained_provider_outage`          | `fault_injected` | Release failed closed with `PROVIDER_OUTAGE`; balance preserved at `100000000`.              |
| `+130s` | `recovery`          | `GBUSPA...USTG` (buyer)    | `post_outage_idempotent_retry`       | `recovered`      | Pact `pact-rehearsal-outage-recovered-001` settled cleanly (`status=paid`, `submitCalls=1`). |
| `+135s` | `verification`      | `GBUSPA...USTG` (buyer)    | `post_recovery_duplicate_retry`      | `ok`             | `duplicate=true`, `submitCalls=1`, `confirmedReleaseCount=1`.                                |

**Rollback & Recovery Procedure:**

1. Keep the circuit-breaker open while provider health checks fail; never mark unpaid executions as paid.
2. Re-run archival reconciliation (`EscrowReconciler.reconcile`) once RPC/provider recovers.
3. Surface `unverifiable_gap` alerts to operators rather than auto-advancing projections.

### Scenario 3: Lost Response

**Goal:** Prove that a dropped RPC submission response never causes double payout on retry, and that contradictory canonical inspection evidence quarantines the pact fail-closed rather than blindly confirming or re-submitting.

| Offset | Phase               | Actor                   | Action                                | Outcome          | Observed Detail                                                                                                                                   |
| ------ | ------------------- | ----------------------- | ------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `+0s`  | `fault_injection`   | `rpc-gateway`           | `drop_submission_response`            | `fault_injected` | `pactA` landed on-chain, response lost (`PROVIDER_OUTAGE`) -> persisted `status=awaiting_confirmation`.                                           |
| `+4s`  | `recovery`          | `GBUSPA...USTG` (buyer) | `retry_same_idempotency_key`          | `recovered`      | Recovered `status=paid`, `recovered=true`, `submitCallsA=1`.                                                                                      |
| `+8s`  | `verification`      | `GBUSPA...USTG` (buyer) | `retry_fresh_idempotency_key`         | `rejected`       | Fresh key rejected with `PACT_ALREADY_SETTLED`; `submitCallsA=1`.                                                                                 |
| `+16s` | `adversarial_probe` | `settlement-executor`   | `block_contradictory_canonical_state` | `rejected`       | Initial `awaiting_confirmation` (`PROVIDER_OUTAGE`) -> reconcile rejected (`CONTRADICTORY_CANONICAL_STATE`); retry blocked (`ATTEMPT_IN_FLIGHT`). |

**Rollback & Recovery Procedure:**

1. Never clear or overwrite persisted `timed_out` attempt rows before canonical inspection.
2. Re-run `IdempotentSettlementExecutor.reconcile` against a secondary Soroban RPC endpoint to disambiguate dropped responses.
3. For `quarantined` pacts, hold automated retries until an operator verifies raw Horizon/Soroban effects and contract ledger entries.

### Scenario 4: Restore

**Goal:** Prove that destroying the primary projection database can be recovered cleanly from a tamper-evident backup plus canonical event replay within RPO/RTO targets, while failing closed on tampering, missing KMS keys, and unapproved event sources, and isolating stray third-party deposits.

| Offset  | Phase               | Actor                 | Action                             | Outcome          | Observed Detail                                                                                                             |
| ------- | ------------------- | --------------------- | ---------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `+0s`   | `setup`             | `backup-orchestrator` | `create_tamper_evident_backup`     | `ok`             | Created `backupId=bkp-staging-rehearsal-001` (`manifestSha256=e3cbe76ac29cf47e...`).                                        |
| `+120s` | `fault_injection`   | `chaos-harness`       | `wipe_primary_projection_db`       | `fault_injected` | Primary projection store destroyed `120s` after the last verified snapshot.                                                 |
| `+120s` | `adversarial_probe` | `restore-runner`      | `verify_fail_closed_tamper_guards` | `rejected`       | All 4 tamper/KMS/unapproved-source probes rejected (`DIGEST_MISMATCH`, `INVALID_REQUEST`, `CONTRADICTORY_CANONICAL_STATE`). |
| `+420s` | `recovery`          | `restore-runner`      | `clean_restore_and_reconcile`      | `recovered`      | Rebuilt 3 projections; `reconciliationClean=true`; `RPO=120s`, `RTO=300s`; `strayDepositIsolated=true`.                     |

**Rollback & Recovery Procedure:**

1. Retain the pre-recovery snapshot in read-only storage until canonical reconciliation reports `clean === true`.
2. Abort traffic cutover immediately if any backup checksum or KMS dependency check fails.
3. Re-run canonical event replay from the last verified checkpoint ledger; never synthesize unconfirmed chain state.
4. Cross-reference `deploy/payment-pacts/BACKUP_AND_RECOVERY.md` for storage bucket versioning and key rotation SOPs.

### Scenario 5: Resolver Absence

**Goal:** Prove that an unresponsive designated resolver past the `7200s` SLA neither unfreezes escrow nor allows unauthorized parties or admins to redirect funds, that PACT-004 zero-overlap backup-resolver rotation recovers the pact cleanly, and that a late-returning primary resolver cannot double-pay.

| Offset   | Phase               | Actor                              | Action                                             | Outcome          | Observed Detail                                                                                                                                                                                              |
| -------- | ------------------- | ---------------------------------- | -------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `+0s`    | `setup`             | `GBUSPA...USTG` (buyer)            | `open_disputes_and_freeze_releases`                | `ok`             | Froze both disputed pacts; invalidated `2` prior authorizations.                                                                                                                                             |
| `+7260s` | `fault_injection`   | `GBIK5T...JJAI` (primary resolver) | `resolver_unresponsive_past_sla`                   | `fault_injected` | Designated resolver absent for `7260s` (`> 7200s` SLA).                                                                                                                                                      |
| `+7260s` | `adversarial_probe` | `adversaries`                      | `unilateral_resolution_and_admin_diversion_probes` | `rejected`       | Unilateral cancel (`CANCELLATION_NOT_MUTUAL`), outsider resolve (`RESOLVER_ROLE_REQUIRED`), admin diversion (`SIGNER_AUTHORITY_INVALID`), and frozen mutual cancel (`PACT_FROZEN`) all rejected fail-closed. |
| `+7275s` | `recovery`          | `GCKFBE...MTGG` (backup resolver)  | `backup_resolver_rotation_and_allocation`          | `recovered`      | `pactA` refunded `95000000` + fixed fee `5000000`; replay `duplicate=true`.                                                                                                                                  |
| `+7335s` | `adversarial_probe` | `GBIK5T...JJAI` (primary resolver) | `late_resolver_double_payout_attempt`              | `rejected`       | Late primary resolver rejected with `PACT_ALREADY_SETTLED`; zero double payout.                                                                                                                              |

**Rollback & Recovery Procedure:**

1. Keep the dispute freeze active; never unfreeze or auto-release funds solely because a resolver is unresponsive.
2. Rotate the absent resolver to a pre-approved backup resolver with zero key overlap (`PACT-004`) without altering accepted terms or party addresses.
3. Revoke the absent resolver key so any late return fails closed and cannot trigger a duplicate allocation.

## Validation Commands, Expected Output, and Observed Output

Run all commands from the repository root using the pinned toolchain (Node `22.22` / npm `10.9.9` via `.nvmrc`):

### 1. Run `@pactum/settlement` typecheck, unit tests, rehearsal suite, and build

```bash
npm --workspace packages/settlement run ci
```

- **Expected output:** `tsc --noEmit` exits `0`, Vitest passes all settlement suites including `packages/settlement/tests/rehearsals.test.ts`, and `tsup` emits `packages/settlement/dist/index.mjs`.
- **Observed output (CI `settlement-tests`):** All Vitest suites pass with zero warnings/errors and verify byte-for-byte parity against `tests/payment-pacts/rehearsals/rehearsal-evidence.json`.

### 2. Verify committed rehearsal evidence and cross-check `deploy/payment-pacts/recovery.mjs`

```bash
node tests/payment-pacts/rehearse.mjs check --file tests/payment-pacts/rehearsals/rehearsal-evidence.json
node --test tests/payment-pacts/rehearse.test.mjs
node --test deploy/payment-pacts/recovery.test.mjs
```

- **Expected output:**
  - `rehearse.mjs check`: `OK: all 5/5 destructive rehearsals passed and match .../tests/payment-pacts/rehearsals/rehearsal-evidence.json (digest=3672c33f1c1833a55ed89161824bba7ba3dc50b415365169e01a051a91009e49, deployRecoveryClean=true).` (exit `0`).
  - `rehearse.test.mjs`: `2/2` tests pass (evidence verification + secret hygiene + `deploy/payment-pacts/recovery.mjs` cross-check + Markdown summary rendering).
  - `recovery.test.mjs`: `2/2` tests pass (clean restore rehearsal + tamper/KMS fail-closed verification).
- **Observed output:** Exact match with expected output and digest `3672c33f1c1833a55ed89161824bba7ba3dc50b415365169e01a051a91009e49`.

### 3. Regenerate evidence or render Markdown summary on demand

```bash
# Re-generate canonical evidence JSON (only when intentionally updating rehearsal fixtures)
node tests/payment-pacts/rehearse.mjs generate --out tests/payment-pacts/rehearsals/rehearsal-evidence.json

# Print a live Markdown summary of all 5 scenarios and global invariants
node tests/payment-pacts/rehearse.mjs run --format markdown
```

## Safe Defaults, Access Boundaries, Retention, and Evidence Collection

- **Synthetic / public testnet fixtures only:** All Stellar public keys and ledger references in the rehearsal suite are synthetic or public Stellar testnet fixtures (`testnet`, ledger `6292302`). Private keys, Stellar `S...` seeds, API tokens, and production credentials are strictly prohibited and actively checked by the `secret_hygiene` invariant.
- **Access boundaries:**
  - Settlement execution enforces `BUYER_ROLE_REQUIRED`, `RESOLVER_ROLE_REQUIRED`, `SIGNER_AUTHORITY_INVALID`, `PACT_FROZEN`, and fencing lease tokens (`RELEASE_IN_PROGRESS`, `REPLAY_DETECTED`).
  - Operators and administrators cannot redirect escrowed funds away from canonical pact parties (`buyer`, `seller`, `agreedFees`) during outages or resolver absence.
  - Backup restore enforces SHA-256 manifest verification (`DIGEST_MISMATCH`), KMS key availability (`INVALID_REQUEST`), and approved canonical event sources (`CONTRADICTORY_CANONICAL_STATE`).
- **Retention and evidence collection:**
  - Staging rehearsal artifacts (`rehearsal-evidence.json` and incident timeline reports) are stored with immutable SHA-256 digests (`evidenceDigest`) for auditability and drift detection in CI.
  - Retain staging backup snapshots and reconciliation logs for at least 30 days in versioned, read-only object storage; purge any ephemeral staging databases immediately after `reconciliationClean === true` verification.
  - Never copy mainnet PII, unredacted webhook secrets, or production signing keys into staging rehearsal buckets.

## Residual Risks and Mitigations

- **In-process deterministic execution vs. live multi-node staging chaos:** The CI rehearsal suite runs deterministically in-process with injected clocks and fault adapters so it is 100% reproducible on every PR without external network flakiness. Live multi-container staging runs against real PostgreSQL/TimescaleDB and Soroban RPC endpoints should still be executed on a scheduled cadence (weekly/pre-release) using the same `rehearse.mjs` and `deploy/payment-pacts/recovery.mjs` verification gates.
- **Contradictory RPC responses require human audit:** When an RPC returns contradictory transfer proof vs. escrow balance (`CONTRADICTORY_CANONICAL_STATE`), the system intentionally quarantines the pact instead of auto-retrying. Operators must inspect raw Horizon/Soroban ledger effects before clearing quarantine; runbook SLA monitoring should alert if any pact remains `quarantined` past `escalationDeadlineAt`.
- **Governance latency on backup-resolver rotation:** During `resolver_absence`, frozen pacts remain safely locked until a PACT-004 zero-overlap backup resolver rotation is executed. Pre-staging vetted backup resolver keys minimizes operator turnaround time without weakening signer boundaries.
