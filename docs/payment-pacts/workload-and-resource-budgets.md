# Payment Pacts Pilot Workload & Resource Budgets (PACT-140 / #464)

This document defines the **measured pilot limits**, **resource budgets**, and **saturation / graceful degradation contracts** for Pactum Payment Pacts on Stellar **testnet**, replacing earlier unverified `10,000 req/s` (`P99 < 15 ms`) load-test targets in `backend/examples/load-test-cagg.js` and `backend/scripts/load-reputation.js`.

## 1. Why the 10k-RPS Claim Was Replaced

The legacy load scripts targeted `10,000 req/s` at `P99 < 15 ms` against a single cached reputation `GET` endpoint without modeling:

- Per-actor API rate limits (`100 req/min` standard reads, `10 req/min` strict writes in `backend/src/middleware/rateLimiter.ts`)
- Fee-sponsorship caps (`50 tx/day`, `1,200 tx/month`, `300,000,000 stroops/month` in `deploy/payment-pacts/benchmark-evidence.sample.json`)
- Soroban RPC rate/retry limits and `FinalityIndexer` ledger batch quotas
- Soroban contract CPU instruction, memory, and ledger write-byte budgets
- Browser responsiveness (`< 16 ms` AST typing validation, virtualized/paginated inbox DOM bounds, and off-thread local ZK proof worker budgets)

## 2. Measured Pilot Limits (`tests/payment-pacts/workload-budget.config.json`)

| Domain                | Metric                                                             | Measured Pilot Limit                                                              | Legacy Claim Replaced        |
| --------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ---------------------------- |
| API Read / Inbox      | Target RPS / P95 / P99                                             | `25 rps` / `<= 25 ms` / `<= 50 ms` (`0%` error)                                   | `10,000 rps` / `P99 < 15 ms` |
| API Write / Delivery  | Target RPS / P95 / P99                                             | `15 rps` / `<= 40 ms` / `<= 80 ms` (`0%` error)                                   | Unbounded                    |
| API Rate Limits       | Read / Write per actor                                             | `100 rpm` / `10 rpm` (`429` + `Retry-After`)                                      | Unmodeled                    |
| Sponsorship Quota     | Daily tx / Monthly tx / Stroops                                    | `50/day` / `1,200/mo` / `300M stroops/mo` (`402` + self-pay)                      | Unmodeled                    |
| Soroban RPC / Indexer | RPC RPS / Retries / Batch cap                                      | `20 rps` / `<= 3` retries / `50` ledgers/sync                                     | Unmodeled                    |
| Contract Resources    | `create_commitment` / `bind_escrow` / `attest` / `resolve_dispute` | Per-op CPU `<= 3.5M–6.5M`, mem `<= 1.5–2.5 MiB`, write `<= 1.5–2.5 KiB`           | Unenforced (`println!` only) |
| Browser & Local ZK    | AST 50-rule / Flow / Inbox / ZK prep                               | `<= 16 ms` / `<= 8 ms` / `<= 16 ms` (`<= 50` page, `<= 30` DOM rows) / `<= 50 ms` | Unchecked end-to-end         |

## 3. Saturation & Graceful Degradation Behavior

1. **API Write/Read Saturation:** Excess requests from an actor past `10 req/min` (write) or `100 req/min` (read) are shed immediately with `HTTP 429` and a positive integer `Retry-After` header rather than queueing until timeout or returning `HTTP 5xx`.
2. **Fee Sponsorship Exhaustion:** Once daily (`50 tx`) or monthly (`1,200 tx` / `300,000,000 stroops`) caps are reached, sponsorship fails explicitly with `HTTP 402` (`SPONSORSHIP_EXHAUSTED`, `selfPayAvailable: true`) so users can self-pay or retry after reset.
3. **Soroban RPC Saturation:** `SorobanRpcPool` deprioritizes `429` / `TRY_AGAIN_LATER` / `5xx` nodes and fails over to healthy nodes; if every node is exhausted, `RpcPoolExhaustedError` surfaces explicitly instead of hanging.
4. **Indexer Backlog Quota:** `FinalityIndexer` bounds each sync cycle to `maxBatchSize` finalized ledgers (`<= 50` in pilot) and preserves the canonical checkpoint atomically if an RPC `429` occurs mid-sync.
5. **Browser & Local ZK Saturation:** Paginated inbox slices stay capped at `<= 50` items (`<= 30` virtualized DOM rows), AST form evaluation stays under `16 ms`, and `runLocalProof` / `LocalProofClient` cancel cleanly with `LocalProofError('CANCELLED')` on `AbortSignal` or `WORKER_FAILED` on worker OOM without leaking witness inputs.

## 4. Dependency Interface Assumptions

| Dependency           | Status                           | Interface Assumption Used                                                                                                                                                                                                                                                                                  |
| -------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PACT-077` (#428)    | Open                             | `GET /api/v1/pacts?cursor=&limit=<=50` returns paginated pact summaries with `nextCursor` and `asOfLedger`.                                                                                                                                                                                                |
| `PACT-083` (#434)    | Open                             | Action-specific rate limiting enforces actor/source buckets returning `429` + `Retry-After` and bounded degraded fallback when cache is unavailable.                                                                                                                                                       |
| `PACT-099` (#440)    | Open                             | Role-aware inbox renders `<= 50` items per page and `<= 30` virtualized DOM rows with explicit loading/empty/error/stale states.                                                                                                                                                                           |
| `PACT-133` (#511)    | Merged                           | Reuses testnet-only isolation and `deploy/payment-pacts/benchmark-evidence.sample.json` sponsorship/volume caps.                                                                                                                                                                                           |
| `contracts/registry` | Baseline compile error on `main` | `contracts/registry/src/lib.rs` currently fails compilation on `main` (`emit_settlement_lifecycle` signature mismatch); contract resource checks evaluate deterministic metering fixtures aligned with `contracts/registry/src/test.rs` (`gas_benchmark_create_and_attest`) and Soroban protocol ceilings. |

## 5. Exact Commands & Reproducible Artifacts

```bash
# Build workspace packages required by the pilot harness
npm --prefix packages/domain run build
npm --prefix packages/settlement run build

# Run the Payment Pacts workload & resource budget test suite
npm --prefix tests/payment-pacts run test:budget

# Run the live pilot workload benchmark and verify all limits + saturation contracts
npm --prefix tests/payment-pacts run budget:measure

# Regenerate the privacy-safe JSON report fixture
npm --prefix tests/payment-pacts run budget:report

# Adjacent module checks
cd backend && node -r ts-node/register --test src/indexer/listener.test.ts
cd frontend && node --test tests/unit/workloadBudget.test.ts
npm --prefix zk test
```

Committed artifacts:

- Policy: [`tests/payment-pacts/workload-budget.config.json`](../../tests/payment-pacts/workload-budget.config.json)
- Evaluator & harness: [`tests/payment-pacts/ts/workload_budget.ts`](../../tests/payment-pacts/ts/workload_budget.ts), [`tests/payment-pacts/ts/pilot_harness.ts`](../../tests/payment-pacts/ts/pilot_harness.ts)
- CLI runner: [`tests/payment-pacts/workload-budget-runner.mjs`](../../tests/payment-pacts/workload-budget-runner.mjs)
- Committed load report fixture: [`tests/payment-pacts/fixtures/pilot-load-report.json`](../../tests/payment-pacts/fixtures/pilot-load-report.json)
