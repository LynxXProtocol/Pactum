# Payment Pacts: funded-agreement walkthrough validation

This directory is a reproducible validation decision for whether both parties will use
funded agreements on real work. It records five consented, anonymized walkthroughs across
the buyer and seller roles, captures objections to reserving funds, publishes observed task
completion, and returns a `proceed` / `change` / `insufficient_evidence` / `stop` decision.

The result is intentionally not a demand claim. The committed evidence is synthetic, so the
harness can prove the funded-agreement mechanics work, but it cannot establish that real
parties will pay to reserve funds. The product decision is therefore `change`: run consented
real-world walkthroughs before treating this as demand.

## Decision summary

| Field | Value |
| --- | --- |
| Decision | `change` |
| Mechanics decision | `proceed` |
| Reason | `synthetic_evidence_requires_real_validation` |
| Evidence class | `synthetic` |
| Consented walkthroughs | 5 of 5 |
| Both roles covered | yes |
| Completed tasks | 4 of 5 (rate 0.8) |
| Reservation objections | 3 raised, 3 resolved, 0 unresolved |
| Integrity contradictions | 0 |

See [`decision.json`](decision.json) and [`decision.md`](decision.md) for the generated,
machine-readable and human-readable outputs.

The mechanics decision is `proceed` because consent, reservation, objection handling, and
observed completion all behaved correctly in the walkthroughs. The product decision is
`change` because synthetic evidence cannot establish real demand. Keeping these separate is
what prevents a perfect dry run from being misread as market validation.

## What was reproduced (current gap)

The issue references `docs/planning/payment-pacts/architecture.md`, which does not exist in
this repository, and there is no funded-agreement reservation flow:

- `contracts/registry/src/commitments.rs:32` defines the commitment lifecycle as
  `Pending`, `Fulfilled`, `Late`, `Breached`, and `Disputed`.
- `contracts/registry/src/commitments.rs:48-86` defines `Commitment` with no amount, asset,
  reservation, or escrow field.
- The only escrow-like storage is `DisputeStake` at
  `contracts/registry/src/commitments.rs:221-223`, which locks a stake when a dispute is
  raised and releases it on resolution (`contracts/registry/src/disputes.rs:261`). It is not
  a pre-work buyer reservation.
- Milestones and attestation exist (`contracts/registry/src/attestation.rs`), but there is no
  "reserve funds before work starts" path exposed to clients or the API.

So the gap is real: the existing contract has no funded-agreement reservation, and this issue
does not invent one by changing protocol code. Instead it validates the concept with
deterministic, synthetic observations and a pre-registered decision rule.

## Scope

In scope:

- Five consented, anonymized walkthroughs across both roles.
- Objections to reserving funds, including resolution state.
- Observed task completion and a proceed/change decision.
- A deterministic harness, fixtures, and automated tests.
- Documentation of the gap, the decision rule, compatibility, and reproduction steps.

Out of scope:

- Changing Stellar contracts, the backend API, the frontend, CI, or infrastructure.
- Production credentials, private keys, wallet seed phrases, tokens, or private agreement data.
- Broader product or protocol redesign. Any future funded-agreement implementation is a
  separate change with its own review and compatibility plan.

## Artifacts

| Path | Purpose |
| --- | --- |
| `architecture.md` | Current behavior, validation model, schema, decision rule, compatibility, and interface assumptions. |
| `validate.mjs` | Dependency-free validation harness (Node ESM standard library only). |
| `validate.test.mjs` | Automated tests for decisions, edge cases, schema invariants, and PII redaction. |
| `fixtures/walkthroughs.synthetic.json` | The five consented synthetic walkthroughs used for the committed decision. |
| `fixtures/positive/proceed-branch.json` | Schema fixture that exercises the `proceed` branch with consented-real evidence; contains no real participant data. |
| `fixtures/negative/insufficient.json` | Three consented walkthroughs; expects `insufficient_evidence`. |
| `fixtures/negative/unresolved-objection.json` | Five consented walkthroughs with one unresolved objection; expects `change`. |
| `fixtures/negative/low-completion.json` | Five consented walkthroughs with 3/5 completions; expects `change`. |
| `fixtures/negative/integrity-contradiction.json` | Completed task with a failed reservation; expects `stop`. |
| `fixtures/negative/sensitive-data.json` | Free text containing an email address; expects exit 1 without leaking the value. |
| `fixtures/negative/missing-role.json` | Walkthrough missing the seller role; expects exit 1. |
| `decision.json` | Generated decision output for the main dataset. |
| `decision.md` | Generated human-readable decision report. |

## Reproduce

Requires Node.js 18+ (validated on Node v24.21.0). No repository dependencies need to be
installed; the harness and tests use only the Node standard library.

From the repository root:

```sh
node docs/product/payment-pacts/validate.mjs
```

Observed output:

```text
REVIEW: change (synthetic_evidence_requires_real_validation)
```

This regenerates `decision.json` and `decision.md` deterministically.

Run the automated checks:

```sh
node --test docs/product/payment-pacts/validate.test.mjs
```

Observed result: 16 tests passed, 0 failed.

Exercise a failure path without writing into the repo:

```sh
node docs/product/payment-pacts/validate.mjs \
  --fixtures docs/product/payment-pacts/fixtures/negative/integrity-contradiction.json \
  --out "$TEMP"
```

Observed output:

```text
FAIL: stop (integrity_contradiction)
```

CLI exit codes:

| Code | Meaning |
| --- | --- |
| `0` | A decision was produced (and matches `--expect` when supplied). |
| `1` | Input, schema, or sensitive-data validation failed; no decision was produced. |
| `2` | `--expect` did not match the produced decision. |

Use `--expect <decision>` as a gate, for example `--expect change`. Invalid input and a
valid-but-unwanted decision are deliberately different exit codes so CI or a script cannot
confuse them.

### Review artifacts

No audio or video prototype recordings are committed. Observations are captured as
anonymized, structured fixtures so the decision is reproducible and reviewable without
private data. Reference the fixture inventory above and the generated `decision.json` /
`decision.md` in the pull request instead of any recording. No UI screenshots apply because
this change adds no interface.

## Decision rule (pre-registered)

The thresholds were fixed before inspecting results:

1. At least 5 consented walkthroughs, with explicit consent from both parties on each.
2. The consented set covers both buyer and seller roles.
3. Zero unresolved objections to reserving funds.
4. Observed completion rate of at least 0.8.
5. Evidence must be `consented_real` to yield `proceed`; synthetic evidence can at most
   demonstrate mechanics.

Decision precedence:

1. `stop` if any completed task contradicts its reservation state (`failed`, `cancelled`, or
   `refunded`).
2. `insufficient_evidence` if fewer than 5 consented walkthroughs or roles are incomplete.
3. `change` if an objection is unresolved or completion is below 0.8.
4. `change` if evidence is synthetic but all other criteria pass
   (`synthetic_evidence_requires_real_validation`).
5. `proceed` only when every criterion passes with consented real evidence.

`mechanicsDecision` applies the same flow checks without the synthetic-evidence gate, so a
reader can see whether the mechanics worked separately from whether demand is established.

## Privacy and security

- All committed fixtures are synthetic. They contain no real names, addresses, emails,
  keys, seeds, tokens, or agreement data.
- The harness rejects Stellar public/secret addresses, email addresses, 64-character hex
  secrets, and property names that suggest secrets or credentials.
- Validation errors report JSON paths and codes, never values, so failures are diagnosable
  without exposing private data. Tests assert this behavior for both the library and CLI.
- No network calls, keys, or testnet transactions are used.

## Compatibility assumptions

- No existing file, API, contract, or test was modified. Existing commitment states and
  callers remain compatible.
- The funded-agreement model here is a validation contract and fixture schema only. It does
  not change `contracts/registry`, backend routes, or client behavior.
- If a real funded-agreement feature is built later, it should expose an explicit reservation
  (amount, asset, status), per-party consent, an objection lifecycle with resolution, a
  completion attestation, and explicit release/refund paths. It should not reuse
  `DisputeStake`, which is dispute-specific. Link the relevant contract and API docs in that
  separate change rather than silently altering this validation model.
- The harness is versioned by `schemaVersion: 1` and the decision `reason` codes. Additive
  fields are allowed; removing or redefining a reason code requires a version bump and a
  documented migration.

## Known limitations

- Five synthetic walkthroughs validate mechanics and handling, not real demand, production
  load, or legal/financial risk.
- The harness is an observational decision aid, not a substitute for user consent review,
  compliance review, or an on-chain settlement test.
- It evaluates one dataset per run and does not model time series or longitudinal behavior.

## Pull-request evidence

Include this directory's `decision.json`, `decision.md`, the fixture inventory, and the
`node --test` result in the PR. Open the PR on
`feat/pact-001-validate-the-payment-link-prototype-with-buyers-` and keep the diff limited
to this directory. The PR body should record the exact commands, observed outputs, and the
`Closes #<issue-number>` line for the issue being closed.