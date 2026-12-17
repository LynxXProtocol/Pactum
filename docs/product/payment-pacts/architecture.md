# Payment Pacts funded-agreement validation: architecture and contract

Status: validation capability only. This document records a reproducible decision about
whether both parties will use funded agreements on real work. It does not implement or
change a funded-agreement protocol.

The issue references `docs/planning/payment-pacts/architecture.md`. That path is absent, so
this document is the proposed architecture at the issue's suggested destination,
`docs/product/payment-pacts/architecture.md`.

## 1. Current behavior and the reproduced gap

The repository's commitment model is a two-party fulfillment record, not a funded escrow:

- `contracts/registry/src/commitments.rs:25-43` defines
  `CommitmentStatus` as `Pending`, `Fulfilled`, `Late`, `Breached`, and `Disputed`.
- `contracts/registry/src/commitments.rs:48-86` defines `Commitment` with identity, terms
  hash, due date, status, timestamps, resolver/oracle, attestors, and packed counters. It
  has no amount, asset, reservation, or escrow field.
- `contracts/registry/src/commitments.rs:221-223` stores `DisputeStake`, the amount locked
  when a dispute is raised. This is dispute security, not a pre-work reservation.
- `contracts/registry/src/disputes.rs:261` releases that stake to the winning party on
  resolution. It is not a buyer-funded hold released on task completion.
- `contracts/registry/src/attestation.rs` handles milestone attestation and outcomes, but
  there is no funded-reservation precondition or release path.

Consequence: there is no existing contract that says "reserve the buyer's funds before work
starts." A validation model can describe the desired behavior, but changing the protocol or
API is out of scope for this issue. The stable contract that must remain unchanged is the
existing commitment lifecycle and its callers.

Reproduction commands used to confirm the gap:

```sh
git grep -n -i 'escrow' -- 'contracts/registry/src/*.rs'
git grep -n 'enum CommitmentStatus' -- 'contracts/registry/src/commitments.rs'
```

The first returns the dispute-stake key and its release site; none returns a general
reservation or fund-release path.

## 2. Validation model (not a protocol change)

A funded agreement, as modeled here for observation only, has these properties:

- Two roles: buyer and seller.
- The buyer reserves a defined amount in an asset before work starts.
- Both parties explicitly consent to the reservation.
- Either party may raise an objection to reserving funds, with a category and, when
  resolved, a resolution.
- The seller performs work; the buyer (or a designated observer) records the task outcome.
- The reservation reaches a terminal state (released on completion, refunded on failure, or
  failed/cancelled) and the observed task outcome must be consistent with it.

This model is represented by fixture data and a decision harness. It is not deployed, does
not move funds, and does not alter `contracts/registry`.

### Observation states

Reservation status (`reservation.status`):

| Value | Meaning in the validation model |
| --- | --- |
| `reserved` | Funds are held before work starts. |
| `released` | Funds were released to the seller, typically on completion. |
| `refunded` | Funds were returned to the buyer, typically on failure or dispute. |
| `failed` | Reservation failed and funds were not held. |
| `cancelled` | Reservation was cancelled before completion. |

Task status (`task.status`):

| Value | Meaning |
| --- | --- |
| `completed` | Work was observed as complete. |
| `partially_completed` | Some scope was completed; not complete at the cutoff. |
| `not_completed` | Work was not completed. |
| `not_started` | Work had not started. |

Objection to reservation (`objectionToReservation`):

- `raised` indicates whether an objection was recorded.
- `category` is one of `cost_of_reservation`, `liquidity_constraint`,
  `unclear_release_conditions`, or `timing`.
- `resolved` indicates whether the objection was resolved.
- `resolution` is one of `staged_release`, `escrow_terms_documented`, `partial_upfront`, or
  `accepted_risk`, and is present only when `resolved` is true.

Invariants enforced by the harness:

- If `raised` is false, `category` and `resolution` are null and `resolved` is false.
- If `raised` is true, `category` is non-null.
- `resolution` is non-null if and only if `resolved` is true.

Integrity rule: a `completed` task with a reservation status of `failed`, `cancelled`, or
`refunded` is a contradiction and yields `stop`.

## 3. Fixture schema (version 1)

Dataset root:

| Field | Type | Rule |
| --- | --- | --- |
| `schemaVersion` | integer | Must be `1`. |
| `evidenceClass` | enum | `synthetic` or `consented_real`. |
| `dataset` | string | Non-empty, max 120 chars, no control characters. |
| `walkthroughs` | array | 1 to 1000 entries. |

Walkthrough:

| Field | Type | Rule |
| --- | --- | --- |
| `id` | string | Matches `^w-[0-9]{3}$`; unique. |
| `roles` | string[] | Exactly `["buyer", "seller"]` (order-insensitive). |
| `consent` | object | `buyer` and `seller` booleans. Both true required to count as consented. |
| `reservation` | object | `amount` finite number > 0; `asset` uppercase alphanumeric 2-12 chars; `status` enum. |
| `objectionToReservation` | object | `raised` boolean; `category`/`resolution` nullable enums; `resolved` boolean; invariants above. |
| `task` | object | `status` enum. |
| `notes` | string | Non-empty, max 500 chars, no control characters; synthetic only. |

Unknown properties are rejected (`additionalProperties` equivalent). The schema is strict so
private fields cannot be smuggled in under an unexpected name.

## 4. Harness contract

`validate.mjs` is a dependency-free Node ESM script. It reads one dataset (file, or a
directory containing `walkthroughs.json` or `dataset.json`), validates it, and writes
deterministic `decision.json` and `decision.md`.

Inputs:

- `--fixtures <path>` (default: `fixtures/walkthroughs.synthetic.json`).
- `--out <dir>` (default: the harness directory).
- `--expect <decision>` optional gate.
- `--help`.

Output decision: one of `proceed`, `change`, `insufficient_evidence`, `stop`.

Decision precedence:

1. `stop` — any completed task contradicts a failed/cancelled/refunded reservation.
2. `insufficient_evidence` — fewer than 5 consented walkthroughs, or the consented set does
   not cover both roles.
3. `change` — an unresolved reservation objection, or completion rate below 0.8.
4. `change` — synthetic evidence with all other criteria passing
   (`synthetic_evidence_requires_real_validation`).
5. `proceed` — all criteria pass with `consented_real` evidence.

`mechanicsDecision` applies checks 1-4 without the synthetic-evidence gate, so mechanics and
demand are reported separately.

Pre-registered thresholds:

- Required consented walkthroughs: 5.
- Required roles: buyer and seller.
- Minimum completion rate: 0.8.
- Allowed unresolved reservation objections: 0.
- Synthetic evidence may not yield `proceed`.

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Decision produced; matches `--expect` when supplied. |
| `1` | Missing file, invalid JSON, schema failure, invariant failure, or sensitive data. |
| `2` | `--expect` did not match the produced decision. |

Error reporting: each error includes a JSON path and a stable code (`SCHEMA`, `INVARIANT`,
`DUPLICATE_ID`, `SENSITIVE_DATA`, `MISSING_FILE`, `INVALID_JSON`). Values are never included,
so errors are diagnosable without exposing private data.

## 5. Anonymization and redaction

The harness scans the parsed dataset after schema validation and rejects:

- Stellar public addresses (`G`/`T`/`X`/`Y`/`Z` followed by 55 base32 characters) and
  secrets (`S` followed by 55 base32 characters).
- Email addresses.
- 64-character hexadecimal strings (key/hash-shaped secrets).
- Property names matching secret, mnemonic, private key, passphrase, API key, access token,
  auth token, or seed patterns.

The scan runs on every string value and object key, including free-text `notes`. Generated
outputs omit `notes`, amounts, and asset codes, exposing only safe categorical fields. No
network access or secrets are used.

## 6. Compatibility and dependency assumptions

- No application, protocol, contract, API, or existing test is modified. Existing
  `CommitmentStatus` values and callers remain compatible.
- The harness is additive and self-contained. It does not import repository runtime
  dependencies, so it runs in a clean environment with only Node.js.
- No dependency is silently redesigned. If a future funded-agreement feature is built, it
  must define its own explicit interface for reservation, consent, objection resolution,
  completion attestation, and release/refund, and must not reuse `DisputeStake` for routine
  reservations. Link the relevant contract and API docs in that separate change.
- The fixture schema is versioned (`schemaVersion: 1`). Adding fields is additive; changing a
  reason code or threshold requires a version bump and documented migration.
- The harness is a decision aid, not a settlement or compliance system. It does not prove
  on-chain settlement, legal enforceability, or production readiness.

## 7. Reproduction and validation evidence

From the repository root:

```sh
node docs/product/payment-pacts/validate.mjs
# REVIEW: change (synthetic_evidence_requires_real_validation)

node --test docs/product/payment-pacts/validate.test.mjs
# 16 pass, 0 fail
```

Observed main-dataset metrics: 5 walkthroughs, 5 consented, both roles, 4 completed
(rate 0.8), 3 objections raised and resolved, 0 unresolved, 0 integrity contradictions.

Negative expectations:

| Fixture | Expected | Exit |
| --- | --- | --- |
| `negative/insufficient.json` | `insufficient_evidence` | 0 |
| `negative/unresolved-objection.json` | `change` (`unresolved_reservation_objection`) | 0 |
| `negative/low-completion.json` | `change` (`completion_below_threshold`) | 0 |
| `negative/integrity-contradiction.json` | `stop` (`integrity_contradiction`) | 0 |
| `negative/sensitive-data.json` | validation error (`SENSITIVE_DATA`) | 1 |
| `negative/missing-role.json` | validation error (`SCHEMA`) | 1 |

The test suite also covers determinism, the committed `decision.json` staying in sync, CLI
exit codes, and non-leakage of sensitive values.

## 8. Known limitations and non-goals

- Five synthetic walkthroughs demonstrate mechanics and objection handling; they do not
  establish real demand, willingness to pay, or production scale.
- The harness does not execute on-chain transactions, simulate network conditions, or model
  time series.
- It is not a substitute for consent review, compliance/legal review, or a separate settlement
  test with public testnet data if that is required later.
- The decision is only as good as the fixtures; changing fixtures changes the decision.