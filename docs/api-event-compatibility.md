# Versioned API and event compatibility contracts

Specification for PACT-009 / issue #393. Contract version: **`pact-009.v1`**.
Primary module: [`packages/domain`](../packages/domain).

This contract lets backend and frontend teams work against stable, versioned
examples for pact DTOs, list/cursor responses, event envelopes and errors. It
keeps every existing caller working: legacy wire shapes stay valid and the new
versioned shapes are additive.

## 1. Current behavior and scope boundary

Before this change:

- `frontend/src/lib/api.ts` typed `Commitment.id` and `due_at` as JavaScript
  `number`, and statuses as PascalCase (`Pending` | `Fulfilled` | `Late` |
  `Breached` | `Disputed`).
- `backend/src/routes/commitments.ts` returned numeric IDs/timestamps and
  unversioned base64url cursors (`{ time, id }`).
- `backend/src/schemas/commitment.ts` accepted `due_at` as a positive integer
  number.
- `contracts/registry/src/events.rs` emitted short symbolic Soroban topics with
  no off-chain envelope version.
- `contracts/registry/src/errors.rs` exposed numeric error discriminants.

Those representations remain valid. The versioned contract adds:

- `packages/domain` — pure types, validators, adapters and deterministic
  fixtures (`@pactum/domain`).
- `PACT_CONTRACT_VERSION = 'pact-009.v1'` and `PACT_API_VERSION = 'v1'`.
- Additive backend schemas `pactIdSchema`, `pactUnixSecondsSchema`,
  `pactAmountMinorSchema`, `pactDtoV1Schema` and `pactCursorPageV1Schema`
  alongside the unchanged `commitmentSchema`.
- Additive frontend types `PactDtoV1`, `PactListResponseV1`,
  `PactErrorEnvelopeV1` and `toPactDtoV1`, alongside the unchanged `Commitment`
  types and API functions.
- Versioned cursor encoding in `backend/src/routes/commitments.ts`; legacy
  cursors still decode.
- Registry version constants `PACT_CONTRACT_VERSION` and
  `PACT_EVENT_ENVELOPE_VERSION` in `contracts/registry/src/lib.rs` and a
  compatibility note in `events.rs`. On-chain topics are unchanged.

Out of scope: no new routes, database migrations, wallet flows, credentials,
production data, or unrelated protocol/CI/infrastructure changes.

### Dependency assumptions

- **PACT-002 (pact lifecycle and authorization matrix)** is defined as
  `pact-002.v1` in `packages/domain` and
  [`lifecycle-and-money-rules.md`](payment-pacts/lifecycle-and-money-rules.md).
  This PACT-009 contract continues to define the DTO vocabulary and mappings
  over registry `CommitmentStatus`, backend `commitment_outcomes` statuses and
  settlement states; it does not duplicate transition or authorization rules.
- **PACT-005 (paid-history semantics)** is represented by `pact-005.v1` in
  `backend/src/reputation/paid-history`. Those types are unchanged and are not
  mixed into pact DTOs.
- **PACT-006** interface assumptions are kept at the existing boundaries; no
  dependency is redesigned or duplicated here.

## 2. Versioning and compatibility rules

| Rule | Behavior |
|---|---|
| Additive optional fields | Allowed inside `pact-009.v1`; consumers must ignore unknown fields. |
| Removing/renaming/retyping a field | Breaking; requires a new `contract_version`. |
| Numeric IDs/amounts | Never introduced in v1; string-valued in all v1 payloads. |
| Unknown `contract_version` | Fail closed (`UNSUPPORTED_CONTRACT_VERSION` / validation issue). |
| Legacy payloads | Convert with `toPactDtoV1`; lossless legacy DTOs convert back with `toLegacyCommitment`. |
| Unknown event topic | Fail closed with `UNSUPPORTED_EVENT_TOPIC`. |
| Private data in errors | Dropped by `sanitizeErrorDetails`; sensitive-looking keys are rejected. |

Every v1 envelope carries `contract_version`. API responses also carry
`api_version: 'v1'`.

## 3. String-valued IDs, timestamps and amounts

- **IDs**: canonical unsigned `u64` decimal strings (`"0"`, `"9007199254740993"`)
  or lower-case opaque fixture IDs (`"pact-fixture-0001"`). Leading zeros,
  signs, whitespace and unsafe numbers are rejected.
- **Timestamps**: unix seconds as canonical unsigned `u64` decimal strings
  (`due_at`, `created_at`, `attested_at`).
- **Amounts**: minor units / stroops as canonical non-negative `i128` decimal
  strings (`amount_minor`), e.g. `"25000000"`.
- Legacy numeric adapters accept only non-negative safe integers; larger values
  must already be strings or `bigint`.

## 4. Pact DTO v1 and lifecycle states

```json
{
  "contract_version": "pact-009.v1",
  "id": "103",
  "issuer": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "counterparty": "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  "terms_hash": "sha256:2222222222222222222222222222222222222222222222222222222222222222",
  "due_at": "1797446400",
  "status": "fulfilled",
  "outcome": "fulfilled",
  "created_at": "1797000000",
  "attested_at": "1797440000",
  "encrypted": false,
  "amount_minor": "25000000",
  "asset": "XLM"
}
```

Canonical lifecycle states and deterministic synthetic examples
(`LIFECYCLE_FIXTURES` in `packages/domain/src/fixtures.ts`):

| State | Terminal outcome | Legacy status mapping | Example ID |
|---|---|---|---|
| `pending` | `null` | `Pending` | `"101"` |
| `active` | `null` | `Pending` (v1 only; no lossless legacy round-trip) | `"102"` |
| `fulfilled` | `"fulfilled"` | `Fulfilled` | `"103"` |
| `late` | `"late"` | `Late` | `"104"` |
| `breached` | `"breached"` | `Breached` | `"105"` |
| `disputed` | `null` | `Disputed` | `"106"` |
| `refunded` | `null` | v1 only | `"107"` |
| `cancelled` | `null` | v1 only | `"108"` |

`toLegacyCommitment` throws `ContractValidationError` for `active`, `refunded`
and `cancelled` instead of guessing a lossy legacy status.

## 5. Cursor response examples

```json
{
  "contract_version": "pact-009.v1",
  "api_version": "v1",
  "items": [ { "...": "PactDtoV1" } ],
  "next_cursor": "<base64url(JSON({ v: 1, time, id }))>",
  "limit": 2,
  "has_more": true,
  "filter": {}
}
```

Deterministic fixtures cover:

- `CURSOR_FIRST_PAGE_FIXTURE`: `has_more: true`, non-null versioned cursor.
- `CURSOR_LAST_PAGE_FIXTURE`: `has_more: false`, `next_cursor: null`.
- `CURSOR_EMPTY_PAGE_FIXTURE`: `items: []`, filtered by `status: "disputed"`.
- `CURSOR_FILTER_PAGE_FIXTURE`: string filter values and a cursor.

`encodePactCursor` emits `{ v: 1, time, id }`. `decodePactCursor` accepts both
v1 and legacy `{ time, id }` tokens, returning a diagnosable error result
(`malformed_token`, `unsupported_cursor_version`, `invalid_cursor_time`,
`invalid_cursor_id`) instead of throwing. The backend `encodeCursor` /
`decodeCursor` pair follows the same rule; legacy tokens remain valid.

## 6. Event envelope v1

Legacy on-chain short topics are unchanged. Off-chain consumers wrap each event:

```json
{
  "contract_version": "pact-009.v1",
  "type": "commitment.attested",
  "network": "testnet",
  "contract_id": "CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E",
  "ledger": "50000000",
  "event_index": 0,
  "tx_hash": "0x1111111111111111111111111111111111111111111111111111111111111111",
  "ledger_closed_at": "2026-12-15T00:00:00.000Z",
  "topics": ["attested", "103"],
  "data": { "id": "101", "status": "fulfilled" }
}
```

Compatibility table (`PACT_EVENT_CONTRACTS`):

| Legacy topic | v1 event type | Payload fields |
|---|---|---|
| `created` | `commitment.created` | `id`, `schema_id` |
| `attested` | `commitment.attested` | `id`, `status` |
| `milestone` | `commitment.milestone_attested` | `id`, `milestone_index`, `status` |
| `disputed` | `commitment.disputed` | `id` |
| `resolved` | `commitment.dispute_resolved` | `id`, `final_outcome` |
| `vote` | `commitment.arbitrator_vote_cast` | `id`, `voter`, `outcome`, `votes_for`, `votes_needed` |
| `votecast` | `commitment.attestor_vote_cast` | `id`, `attestor`, `outcome` |
| `voteres` | `commitment.voting_resolved` | `id`, `final_outcome` |
| `votefall` | `commitment.voting_fallback` | `id`, `fallback_outcome` |
| `paused` | `protocol.paused` | — |
| `unpaused` | `protocol.unpaused` | — |
| `upgraded` | `contract.upgraded` | `new_wasm_hash`, `old_schema_version`, `new_schema_version` |
| `upgadmin` | `contract.upgrade_admin_changed` | `old_admin`, `new_admin` |
| `repmigr` | `reputation.migrated` | `address`, `migrated` |
| `reprstr` | `reputation.restored` | `address`, `restored_v2` |
| `staked` | `staking.staked` | `attestor`, `amount` |
| `unbndreq` | `staking.unstake_requested` | `attestor`, `unbonding_until` |
| `unstaked` | `staking.unstaked` | `attestor`, `amount` |
| `batchrt` | `rollup.batch_root_submitted` | `root`, `batch_seq`, `submitter`, `submitted_at` |
| `forcein` | `rollup.forced_inclusion` | `leaf_hash`, `sequence_id`, `submitter`, `included_at` |
| `fee_upd` | `fee_oracle.updated` | `recommended_fee`, `ledger` |

`EVENT_ENVELOPE_FIXTURES` contains one valid example per event type. Each row is
`compatibility: 'additive'`: extra payload fields are allowed; removing or
retyping a field is breaking.

## 7. Error envelope v1

```json
{
  "contract_version": "pact-009.v1",
  "api_version": "v1",
  "error": {
    "code": "COMMITMENT_NOT_FOUND",
    "message": "Registry contract error: CommitmentNotFound.",
    "status": 404,
    "retryable": false,
    "details": { "id": "999", "contract_error": 2 },
    "request_id": "req-fixture-0002"
  }
}
```

- `PACT_CONTRACT_ERRORS` maps registry discriminants `1..47` to stable string
  codes (for example `2 -> COMMITMENT_NOT_FOUND`, `38 -> PROTOCOL_PAUSED`).
- Unknown discriminants fail closed as `UNKNOWN_CONTRACT_ERROR` (HTTP 502).
- `sanitizeErrorDetails` keeps only primitive values and drops sensitive-looking
  keys (`secret`, `seed`, `private`, `token`, `key`, `ciphertext`, `terms`,
  `signature`, `mnemonic`, ...). Nested objects and arrays are dropped.
- `ERROR_ENVELOPE_FIXTURES` covers validation (422), not found (404), contract
  not found (404), protocol paused (503) and service unavailable (503).

## 8. Deterministic fixtures and tests

Fixtures: [`packages/domain/src/fixtures.ts`](../packages/domain/src/fixtures.ts).
Tests: [`packages/domain/tests`](../packages/domain/tests).

All addresses are synthetic `G...` strings and all hashes/IDs are pinned
literals. No credentials, private keys, seed phrases, tokens or private
agreement data are included.

Lifecycle fixtures: `pending`, `active`, `fulfilled`, `late`, `breached`,
`disputed`, `refunded`, `cancelled`.

Cursor fixtures: first page, last page, empty page, filtered page.

Event fixtures: all 21 registered event types.

Error fixtures: 5 envelopes including contract error discriminant mapping.

## 9. Validation commands and observed results

From `packages/domain/` (after `npm ci --ignore-scripts`):

```bash
npm run typecheck
npm test
npm run build
```

Observed on a clean workspace:

- `npm run typecheck` — exit 0.
- `npm test` — 2 test files passed, 22 tests passed, 0 failed.
- `npm run build` — CJS, ESM and DTS outputs built successfully
  (`dist/index.cjs`, `dist/index.mjs`, `dist/index.d.ts`).

From the repository root (after `npm ci --ignore-scripts`):

```bash
node scripts/ci/check-numeric-ids.mjs
```

Observed: exit 0 — 7 contract error enums / 97 variants and 11 migration
prefixes verified, no collisions.

From `backend/`:

```bash
npx tsc --noEmit
node --test -r ts-node/register src/routes/commitments.test.ts
```

Observed: `tsc` exit 0; route test suite 7 tests passed, 0 failed (including
versioned cursor round-trip, legacy cursor compatibility and versioned DTO
schema validation).

From `frontend/`:

```bash
npx tsc --noEmit -p tsconfig.json
```

Observed: exit 0 — the additive `src/lib/api.ts` versioned exports typecheck.

Rust changes are limited to public constants and comments in
`contracts/registry/src/lib.rs` and `events.rs`; no Rust toolchain is required
for the TypeScript contract tests and the Rust files were not compiled locally.
