# Verifiable completion and paid-history reputation semantics

Specification for PACT-005 / issue #395. Policy version: **`pact-005.v1`**.

The policy separates objective paid receipts from subjective quality claims. A paid
receipt answers "was this pact settled with verified evidence, and how?" It does not
answer "was the work good?" Ratings, reviews, and quality scores are outside this
policy and never change a paid-history result.

For a reader-facing explanation of the categories, minimum history, abuse limitations,
and prohibited interpretations, see the [reputation interpretation guide](payment-pacts/reputation-interpretation.md).

## 1. Current behavior and scope boundary

Before this change:

- `contracts/registry/src/reputation.rs` stores issuer-only legacy outcome counters:
  `fulfilled_count`, `late_count`, `breached_count`. It has no paid, refunded,
  split-resolved, cancelled, or quality fields.
- `contracts/registry/src/trust_score.rs` computes a legacy 0..100 time-decayed score
  from those counters, with a baseline of 50 for no history.
- `backend/src/reputation` maps TimescaleDB snapshots to the legacy API shape.
- `zk/src/score.ts` computes a separate legacy 0..1000 score from the same counters,
  with 0 for no history.

Those legacy contracts remain unchanged so existing callers stay compatible. The new
policy lives in [`backend/src/reputation/paid-history`](../backend/src/reputation/paid-history)
and is intentionally not wired into an HTTP route or database migration here. The
primary owner of settlement projection and storage is PACT-117 (issue #506); the
scoring presentation layer is PACT-118 (issue #507); repeated-party eligibility UI and
projection is PACT-119 (issue #508).

### PACT-002 rules and PACT-117 projection dependency

PACT-002 (pact lifecycle and authorization matrix) is defined as `pact-002.v1`.
This policy still works against a documented final-record fixture interface, not a
live event store, because PACT-117 owns the settlement projector:

```ts
interface PaidPactRecord {
  pactId: string;
  subject: string;        // party whose completion history is evaluated
  counterparty: string;   // other party in the pact
  category: 'paid' | 'late' | 'split_resolved' | 'refunded' | 'disputed' | 'cancelled' | 'legacy';
  dueAt: string;          // ISO-8601 timestamp
  finalizedAt: string;    // ISO-8601 timestamp
  paidAmountMinor: number;    // non-negative safe integer, minor units
  refundAmountMinor: number;  // non-negative safe integer, minor units
  evidence: { kind: EvidenceKind; verified: boolean; reference?: string };
  legacyOutcome?: 'fulfilled' | 'late' | 'breached'; // only for category `legacy`
}
```

The upstream projector must supply one final record per pact, with verified evidence.
The policy does not authorize actions, move funds, or decide whether a pact is
disputed; it evaluates outcomes after settlement finalization by PACT-117.

## 2. Category rules

| Category | Accepted evidence | Amount and timing rules | Qualifying completion? | Effect |
|---|---|---|---|---|
| `paid` | `settlement_receipt` | `paid > 0`, `refund == 0`, `finalizedAt <= dueAt` | Yes | Counts as paid on time |
| `late` | `settlement_receipt` | `paid > 0`, `refund == 0`, `finalizedAt > dueAt` | Yes | Counts as late completion |
| `split_resolved` | `split_resolution` | `paid > 0` and `refund > 0` | Yes | Counts as split resolution, not on-time paid |
| `refunded` | `refund_receipt` | `paid > 0`, `refund == paid` | No | Recorded as refunded; never a completion |
| `disputed` | `dispute_record` | Non-negative amounts; unpaid/unresolved | No | Recorded as disputed; never a completion |
| `cancelled` | `cancellation_record` | `paid == 0`, `refund == 0` | No | Neutral cancellation; not a breach |
| `legacy` | `legacy_attestation` | `paid == 0`, `refund == 0`, valid `legacyOutcome` | No | Kept separate; a legacy attestation is not a paid receipt |

Additional rejection rules, checked in this order:

1. `invalid_record`: missing or malformed fields, unknown category/evidence kind,
   non-integer or negative amounts, invalid timestamps, or `legacyOutcome` on the wrong
   category.
2. `subject_mismatch`: record `subject` does not match the queried subject.
3. `unverified_evidence`: `evidence.verified` is not `true`.
4. `evidence_kind_mismatch`: evidence kind does not match the category.
5. `self_dealing`: normalized `subject` equals normalized `counterparty`.
6. `category_terms_mismatch`: category fails its amount/timing rule.
7. `duplicate_conflict`: two records share a `pactId` but differ in any canonical field.

Party addresses are trimmed and upper-cased before comparison. Identical duplicate
records count once; quality-only extra fields are ignored and do not create a conflict.
Every copy of a conflicting `pactId` is rejected, independent of input order.

## 3. Minimum history and repeated-counterparty rule

Constants in `backend/src/reputation/paid-history/types.ts`:

- `MIN_QUALIFYING_COMPLETED_PACTS = 3`
- `MIN_DISTINCT_COUNTERPARTIES = 2`
- `MAX_COUNTED_PACTS_PER_COUNTERPARTY = 2`

Qualifying completions are `paid`, `late`, and `split_resolved` records that passed
validation and are not self-dealing. They are sorted by `(finalizedAt, pactId)` and
then only the first two per counterparty enter the counted totals. Extra qualifying
pacts with the same counterparty stay in `categories` but are reported as
`qualifying.repeatedCounterpartyExcluded` and do not help meet either threshold.

Eligibility is `eligible = true` only when:

- counted qualifying completions >= 3; and
- counted distinct counterparties >= 2.

Otherwise `reasonCodes` contains `insufficient_qualifying_history` and/or
`insufficient_distinct_counterparties`. This is an eligibility fact, not a universal
trust rating. A subject with no history is not eligible.

Self-dealing records (`subject == counterparty`) are rejected with `self_dealing`
before category counting, so they cannot inflate either threshold.

## 4. Private and public boundaries

`evaluatePaidHistory` and `toPublicPaidHistory` return only the allowlisted public
summary:

- **Public:** `policyVersion`, queried `subject` address, `eligible`, eligibility
  `reasonCodes`, threshold `requirements`, aggregate `categories`, aggregate
  `qualifying` counts, and aggregate `diagnostics` counts/rejection-reason totals.
- **Private, never returned:** pact IDs, counterparty addresses, amounts, timestamps,
  evidence references, legacy outcome details, quality claims/ratings/reviews, and
  private agreement data. Rejection reasons are diagnosed by aggregate counts and
  reason codes only.

Existing legacy representations (`Reputation`, `ReputationV2`, contract trust score,
and ZK trust score) are not mixed into this summary and must be labeled legacy rather
than presented as paid-history completion.

## 5. Worked examples and deterministic fixtures

Fixtures are in
[`backend/src/reputation/paid-history/fixtures.ts`](../backend/src/reputation/paid-history/fixtures.ts).
All addresses are synthetic test strings. Tests are in
[`backend/src/reputation/paid-history/paid-history.test.ts`](../backend/src/reputation/paid-history/paid-history.test.ts)
and, for the PACT-119 projection, uncertainty, idempotency, and collusion-bound
coverage,
[`backend/src/reputation/paid-history/paid-history-projection.test.ts`](../backend/src/reputation/paid-history/paid-history-projection.test.ts).

| Fixture | What it proves | Expected public result |
|---|---|---|
| `eligible-paid-history` | Three on-time paid pacts across three counterparties qualify | `eligible: true`; categories `paid: 3`; qualifying total 3 |
| `cancellations` | Cancellations are neutral and refunds are not completions | `eligible: false`; `cancelled: 3`, `paid: 1`, `refunded: 1`; both insufficiency reasons |
| `split-resolution` | Final split resolutions qualify; an unresolved dispute does not | `eligible: true`; `splitResolved: 3`, `disputed: 1`; qualifying total 3 |
| `self-dealing` | Four self-wallet paid records are rejected and cannot inflate two real pacts | `eligible: false`; `paid: 2`; `rejectedRecords: 4`; `{ self_dealing: 4 }` |
| `repeated-counterparty` | Five pacts with one counterparty count at most two | `eligible: true`; `paid: 6`; qualifying total 3; `repeatedCounterpartyExcluded: 3` |
| `legacy-refunded-disputed-and-quality-claims` | Legacy attestations, refunds, disputes, and quality claims never become paid completions | `eligible: false`; `paid: 2`, `legacy: 1`, `refunded: 1`, `disputed: 1`; insufficient history |

## 6. PACT-119 uncertainty envelope and durable projection

Policy `pact-005.v1` answers *whether* a subject is eligible. PACT-119 (issue #508)
adds the two remaining in-scope behaviors without changing eligibility:

1. store reasons and expose uncertainty instead of a universal trust rating; and
2. turn eligibility into a durable, idempotent, replay-safe projection.

### 6.1 Uncertainty envelope

`computePaidHistoryUncertainty(summary)` in
[`uncertainty.ts`](../backend/src/reputation/paid-history/uncertainty.ts) derives a
`PaidHistoryUncertainty` from the public summary only. It contains counts and reason
codes, never names, addresses, amounts, or timestamps.

- `level`: `high` | `moderate` | `low`.
  - `high`: no verified records were accepted.
  - `moderate`: the subject is ineligible, or is eligible but sits exactly on a
    threshold or was shaped by exclusions, rejections, or conflicts.
  - `low`: eligible with margin above both thresholds and no cap exclusions,
    rejections, or conflicts.
- `factors`: an ordered subset of the canonical factor list
  (`PAID_HISTORY_UNCERTAINTY_FACTOR_ORDER`): `no_verified_history`, `ineligible`,
  `at_completion_threshold`, `at_counterparty_threshold`, `counterparty_cap_applied`,
  `rejected_records_present`, `duplicate_conflicts_present`,
  `identity_diversity_unverified`.
- `qualifyingCompletionsNeeded`, `distinctCounterpartiesNeeded`: distance to each
  threshold (0 when met).
- `countedExcludedByCap`: qualifying pacts left out of the counted totals by the
  per-counterparty cap.

`identity_diversity_unverified` is always present. The policy cannot prove that two
distinct counterparties are not one controlling entity, so `low` is the floor and a
projection never claims to have identified every human. `low` is not a trust rating; it
is the least-uncertain eligibility statement the policy can make.

### 6.2 Projection and store

`projectPaidHistory` in
[`projection.ts`](../backend/src/reputation/paid-history/projection.ts) produces a
`PaidHistoryProjection`: the public summary plus `projectionVersion` (`pact-119.v1`),
the uncertainty envelope, a SHA-256 `digest`, and an injected-clock `projectedAt`. The
digest covers the deterministic public content (including the uncertainty envelope) and
excludes `projectedAt`, so projection identity is `(policyVersion, subject, digest)`.

`PaidHistoryProjector` reads final records through the agreed PACT-117 read boundary
(`PaidPactRecordRepository`), evaluates, and stores through
`PaidHistoryProjectionStore`:

- `save` is idempotent on `(subject, digest)` and returns `created`, `unchanged`
  (no write), or `updated`; `revision` is a monotonic per-subject audit handle that
  advances only when the digest changes.
- Concurrent `project` calls for one subject share a single repository read and write.
- Failures raise a typed, retryable `PaidHistoryProjectionError`
  (`repository_unavailable` / `store_unavailable`); nothing is written on failure, and
  retrying the same subject recovers cleanly.

This module does not own a database table or migration. PACT-117 (issue #506) owns the
durable settlement projection and its storage; this module integrates only through the
`PaidPactRecordRepository` interface. Deterministic in-memory implementations of both
interfaces live in
[`memory.ts`](../backend/src/reputation/paid-history/memory.ts) for tests and for
default wiring until PACT-117 lands.

### 6.3 Abuse-resistance fixtures

[`collusion.fixtures.ts`](../backend/src/reputation/paid-history/collusion.fixtures.ts)
models cheap-inflation strategies and pins the hard upper bound each hits. Synthetic,
non-funded test strings only:

| Fixture | Strategy | Bound |
|---|---|---|
| `single-counterparty-flood` | 200 paid pacts, one counterparty | counted (`qualifying.total`) <= `MAX_COUNTED_PACTS_PER_COUNTERPARTY`; ineligible |
| `closed-ring-two-counterparties` | 100 pacts each for two counterparties | counted <= `2 * MAX_COUNTED_PACTS_PER_COUNTERPARTY`; eligible, but leaves the identity-diversity uncertainty |
| `duplicate-replay-flood` | one pact replayed 500 times | counted <= 1; ineligible |
| `conflicting-replay-flood` | one pact ID with 500 conflicting payloads | counted == 0; all rejected |
| `self-dealing-ring` | 100 self-wallet pacts plus 2 arms-length | counted <= 2; ineligible |

The bounded result is a limit, not a clean win: the closed ring still reaches the
eligibility floor, which is exactly why the projection surfaces the residual
identity-diversity uncertainty instead of a single trust number.

## 7. Freshness and cache reconciliation (PACT-126 / issue #458)

Public paid-history claims must stay aligned with the indexed settlement state. Two
behaviors were added without changing the `pact-005.v1` summary semantics:

1. **Versioned cache keys and invalidation after final facts/corrections.**
   `backend/src/reputation/paid-history/readModel.ts` adds a Redis cache-aside read
   model for `GET /reputation/:address/paid-history`.

   - Keys are `paid_history:<policyVersion>:<subject>`, so bumping
     `PAID_HISTORY_POLICY_VERSION` (and the mirrored
     `PAID_HISTORY_CACHE_KEY_VERSION`) orphans every previously written entry instead
     of serving superseded counts under a new policy.
   - A cached entry is served only when its embedded policy version, subject, and
     SHA-256 digest over the canonical public summary all verify. A foreign-version
     entry, a subject mismatch, a corrupt digest, or a Redis read failure is a miss
     and the summary is rebuilt from the projection and corrections. Cache failures
     therefore degrade to slower reads, never to resurrected counts.
   - Invalidation triggers: a newly projected final settlement fact deletes the
     subject's entry (`CacheInvalidatingPaidHistoryProjectorStore` wrapping the
     PACT-117 store boundary; duplicates and excluded outcomes do not invalidate), and
     the corrections route reconciles the entry in place after an appended
     correction, so an idempotent correction replay cannot republish pre-correction
     counts. A missed delete is bounded by `PAID_HISTORY_CACHE_TTL_SECONDS`
     (default 60s).
   - One shared correction service (backed by the invalidating projector store) serves
     the reputation router, the PACT-127 public-receipts router, and the read model, so
     every paid-history consumer reconciles the same versioned cache.
   - The PACT-088 certificate export evaluates paid history through the read model and
     reports `verifiedData.freshnessStatus` / `verifiedData.freshnessReasons`
     alongside its existing verified fields.
   - The legacy trust-score cache key is versioned the same way
     (`trust_score:v1:<address>` via `REPUTATION_CACHE_KEY_VERSION` in
     `backend/src/cache/reputationCache.ts`).

2. **Explicit stale status when the indexer cannot establish freshness.**
   `backend/src/reputation/paid-history/freshness.ts` compares the ledger evidence
   behind a summary against the deterministic indexer watermark and attaches a
   `freshness` envelope to paid-history responses:

   - `freshness.status`: `fresh` | `stale`.
   - `freshness.reasons`, deterministically ordered:
     `indexer_watermark_read_failed` (checkpoint read threw),
     `indexer_watermark_unavailable` (no committed checkpoint),
     `fact_ledger_unknown` (an active final fact carries no ledger attribution),
     `settlement_projection_behind` (a fact's ledger exceeds the watermark).
   - `freshness.indexedLedgerSequence`: the committed watermark ledger when known,
     `null` otherwise. The envelope carries status, reason codes, and ledger numbers
     only, so it is diagnosable without exposing private settlement data.

   Interface assumptions: the watermark is read from the `indexer_checkpoint` table
   owned by the deterministic indexer stack that PACT-074 reconciliation also reads;
   final facts arrive through the PACT-117 projector boundary with optional ledger
   attribution; corrections arrive through the append-only correction log. None of
   those dependencies is re-implemented here.

   Response-contract change (additive): `GET /reputation/:address/paid-history` and
   the `POST /reputation/:address/paid-history/corrections` response now include the
   `freshness` envelope next to the unchanged public summary fields, and the GET
   response carries `X-Paid-History-Cache` and `X-Paid-History-Freshness` headers.
   Existing summary fields and the `pact-005.v1` policy version are unchanged.

Tests live in
[`freshness-cache.test.ts`](../backend/src/reputation/paid-history/freshness-cache.test.ts)
and cover cache-aside reuse, invalidation after final facts, correction
reconciliation plus idempotent replay, foreign-version/subject/digest misses, Redis
read/write failures, and every stale reason code. The certificate route suite
(`backend/src/routes/reputation.certificate.test.ts`) asserts that exported
certificates carry the freshness envelope and that a self-declared actor header cannot
authenticate; it runs as part of `npm test` from `backend/`.

## 8. Validation commands

From `backend/`:

```bash
npm test
```

This compiles with `tsconfig.indexer-test.json` and runs every `*.test.js` under
`dist-indexer-test/src`, including the paid-history fixture, edge-case, and privacy
tests.

Observed result on Node `v24.18.0` after
`npm ci --ignore-scripts --no-audit --no-fund --engine-strict=false` (the workspace
pins Node `>=26.15.1 <27` via `.nvmrc`/`engines`, so a supported Node must be used for
an unmodified `npm ci`): `tests 170`, `pass 166`, `fail 0`, `skipped 4` (the 4 skipped
tests are pre-existing PostgreSQL integration tests). The focused reputation run
(cache + paid-history suites, including the PACT-126 freshness/cache suite) reports
79 passing tests with 0 failures; the PACT-126 additions are the 7 tests in
[`freshness-cache.test.ts`](../backend/src/reputation/paid-history/freshness-cache.test.ts)
plus 2 new versioned-key/invalidation tests in
`backend/src/cache/reputationCache.test.ts`.

`npm run test:indexer` shells out to the POSIX `find` command, so on plain Windows
PowerShell run the compiled suites directly instead:

```powershell
npx tsc -p tsconfig.indexer-test.json
$files = Get-ChildItem -Recurse -Path dist-indexer-test/src -Filter *.test.js | ForEach-Object { $_.FullName }
node --test $files
```

The PACT-119 and PACT-126 suites can also be run on their own:

```powershell
node --test dist-indexer-test/src/reputation/paid-history/paid-history.test.js dist-indexer-test/src/reputation/paid-history/paid-history-projection.test.js dist-indexer-test/src/reputation/paid-history/freshness-cache.test.js
```

Observed result for that focused run: `tests 79`, `pass 79`, `fail 0`, `skipped 0`.
The backend production build also compiles cleanly:

```powershell
node ..\node_modules\typescript\bin\tsc
```

From `zk/` (legacy score remains unchanged and is labeled legacy):

```bash
npm test
```

Observed result after `npm ci --ignore-scripts`: `tests 29`, `pass 29`, `fail 0`.
The circuit suite is skipped because `build/` artifacts were not generated.

Rust contract sources are untouched by this change; run `cargo test` in
`contracts/registry` only when a Rust toolchain is available.
