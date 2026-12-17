# Payment Pacts public API compatibility policy

**Policy version:** `payment-pacts.api.v1`
**Frozen on:** 2026-12-17
**Issue:** #367 (PACT-027)

This directory is the frozen contract for clients that read or write Payment Pacts
data through Pactum's public HTTP API, the JS SDK and the settlement domain package.
It exists because the repository had no written rule for changing those surfaces:
a contributor could rename a field, change a status string or change an HTTP status
and no document said that existing clients would break.

The policy is enforced in two ways:

1. The prose below and in the linked pages defines what may change and how to
   announce a removal.
2. Machine-readable fixtures in [`fixtures/`](fixtures/) are checked against the
   exported settlement error type by
   [`packages/settlement/tests/compatibility-policy.test.ts`](../../packages/settlement/tests/compatibility-policy.test.ts).

## Start here

| Document | What it answers |
| --- | --- |
| [`compatibility-policy.md`](compatibility-policy.md) | How versioning works, what legacy reads stay available, and how deprecation notices are issued. |
| [`endpoints.md`](endpoints.md) | The exact payment-pact endpoints, aliases, methods and status codes that exist in this tree. |
| [`status-mapping.md`](status-mapping.md) | How funding, work, legacy commitment, escalation, paid-history and error states map to public values and HTTP statuses. |
| [`examples.md`](examples.md) | Old SDK and new client examples side by side, plus empty, error and recovery flows. |
| [`fixtures/compatibility-contract.json`](fixtures/compatibility-contract.json) | Deterministic table of endpoints, status mappings, error statuses and the deprecation window. |
| [`fixtures/api-examples.json`](fixtures/api-examples.json) | Deterministic request/response examples for legacy, versioned, empty, error and deprecation cases. |

## What is frozen

- **HTTP paths and response shapes** for the endpoints in [`endpoints.md`](endpoints.md),
  including existing unversioned routes and their legacy aliases.
- **Status vocabulary:** `FundingState`, `SettlementApprovalState.status`,
  `DeadlineEscalation` eligibility values, legacy `CommitmentStatus` strings and
  numeric discriminants 0–4, and paid-history categories under `pact-005.v1`.
- **Error contract:** every `SettlementErrorCode` and its HTTP status in
  [`packages/settlement/src/errors.ts`](../../packages/settlement/src/errors.ts).
- **Policy identifiers:** `payment-pacts.api.v1` for this document and
  `pact-005.v1` for the paid-history summary. An accepted settlement policy stays
  pinned as `policyId@version` for the life of the pact that accepted it.
- **Legacy read support and the 180-day minimum deprecation notice window.**

## Dependency assumptions

PACT-009 (versioned pact DTOs, event envelopes, errors and string-valued IDs/amounts)
and PACT-015 (shared payment state vocabulary) are not complete in this tree. This
policy works against their agreed interface instead of re-implementing them:

- The **versioned DTO example** in `api-examples.json` uses `apiVersion` and
  `policyVersion`, keeps IDs and amounts as decimal strings, and keeps payment state
  separate from work state and legacy reputation. No live route serves that DTO yet;
  it is the contract new routes must implement.
- The **payment state vocabulary** reuses the string values already exported by
  `@pactum/settlement` (`FundingState` and `SettlementApprovalState.status`) rather
  than inventing a second set of names.
- PACT-079 delivery HTTP routes are not present in this tree (`routes/attest.ts` and
  `routes/dispute.ts` are comment-only stubs). [`endpoints.md`](endpoints.md) lists
  only routes actually mounted in [`backend/src/index.ts`](../../backend/src/index.ts);
  settlement commands are documented at the `@pactum/settlement` boundary.

If a prerequisite lands with different names or fields, it must preserve the values
and examples frozen here as aliases until the next major version. Any required
compatibility change must be called out in the pull request that introduces it.

## Contributor rule

Before changing a Payment Pacts endpoint, status value, SDK method, settlement error
code or paid-history policy rule:

1. Read [`compatibility-policy.md`](compatibility-policy.md).
2. Decide whether the change is additive or breaking using its change table.
3. Update the docs and fixtures in this directory in the same pull request.
4. Run the validation commands below.

## Validation commands

From `packages/settlement/`:

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
```

`npm test` runs `tests/compatibility-policy.test.ts`, which fails if the fixture
drifts from `SettlementError` statuses, if a frozen error code is missing, or if an
example stops obeying the string-ID/string-amount rule.

For a JSON-only check without installing dependencies:

```bash
node -e "for (const f of ['docs/payment-pacts/fixtures/compatibility-contract.json','docs/payment-pacts/fixtures/api-examples.json']) JSON.parse(require('fs').readFileSync(f,'utf8')); console.log('fixtures parse')"
```
