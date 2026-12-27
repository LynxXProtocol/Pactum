# Payment Pacts Contributor PR Template Guide (PACT-026 / Issue #366)

This guide documents the shared pull request template at [`.github/pull_request_template.md`](../../.github/pull_request_template.md) so reviewers can verify behavior, validation evidence, and safety boundaries quickly without asking contributors to fill in irrelevant boilerplate.

## Where it lives

| Artifact | Path | Purpose |
|---|---|---|
| Active GitHub PR template | [`.github/pull_request_template.md`](../../.github/pull_request_template.md) | Automatically pre-populates every new GitHub pull request. |
| Template guide (this doc) | [`docs/payment-pacts/contributor-pr-template.md`](./contributor-pr-template.md) | Explains required vs. conditional sections and validation rules. |
| Representative Frontend draft | [`fixtures/pr-template-drafts/frontend-draft.md`](./fixtures/pr-template-drafts/frontend-draft.md) | Worked UI PR draft (screenshots required; migrations N/A). |
| Representative Backend draft | [`fixtures/pr-template-drafts/backend-draft.md`](./fixtures/pr-template-drafts/backend-draft.md) | Worked API + migration PR draft (API fixture + migration rollback + security; screenshots N/A). |
| Representative Contract draft | [`fixtures/pr-template-drafts/contract-draft.md`](./fixtures/pr-template-drafts/contract-draft.md) | Worked Soroban contract PR draft (testnet fixture/tx ref + security/authority; screenshots & migrations N/A). |
| Automated template & draft validator | [`scripts/ci/check-pr-template.mjs`](../../scripts/ci/check-pr-template.mjs) | Verifies template sections, validates representative drafts, and enforces secret hygiene. |
| Validator unit tests | [`scripts/ci/check-pr-template.test.mjs`](../../scripts/ci/check-pr-template.test.mjs) | Covers positive drafts and fail-closed rejection of incomplete or secret-leaking drafts. |

## Required vs. Conditional Sections

To keep reviews fast and avoid noisy checklists, the template separates **always-required** sections from **change-area-conditional** sections:

| Section | Frontend / UI | Backend / API | Database Migration | Settlement / Contract / SDK | Docs / Tooling |
|---|---|---|---|---|---|
| **Issue Link** (`Closes #<n>`) | Required | Required | Required | Required | Required |
| **Summary & Design Decisions** | Required | Required | Required | Required | Required |
| **Validation Commands & Observed Output** | Required | Required | Required | Required | Required |
| **UI Screenshots or Recording** | **Required** | `N/A` | `N/A` | `N/A` | Only if visual |
| **Fixture or Transaction References** | Only if touching payment data | **Required** | **Required** | **Required** | Only if fixture-backed |
| **Database Migrations & Rollback** | `N/A` | Only if touching schema | **Required** | `N/A` | `N/A` |
| **Security, Authority & Compatibility Assumptions** | Only if touching wallet/signing/auth | **Required** | **Required** | **Required** | Only if changing policy/auth |

## Prerequisite Assumptions (`PACT-010`, `PACT-012`)

- **`PACT-012` (Issue #363):** Complete ([`docs/planning/payment-pacts/wave-reconciliation.md`](../planning/payment-pacts/wave-reconciliation.md)). The template requires `Closes #<issue-number>` so GitHub and Wave tracking never lose the PR-to-issue link, without mutating issue metadata.
- **`PACT-010` (Issue #361 — open at time of writing):** Contributor setup and module ownership map is still in progress. Until `PACT-010` lands, this template references existing setup and compatibility policies in [`CONTRIBUTING.md`](../../CONTRIBUTING.md), [`docs/reproducible-installs.md`](../reproducible-installs.md), and [`docs/payment-pacts/compatibility-policy.md`](./compatibility-policy.md) without duplicating PACT-010's ownership boundary.

## Privacy & Secret Hygiene

Never paste Stellar secret seeds (`S...`), private keys, wallet seed phrases, webhook bearer tokens, private agreement terms, or production customer data into PR descriptions, screenshots, logs, or fixtures. Use synthetic testnet fixtures only.

## Validation Commands & Observed Output

Run from the repository root (zero external dependencies):

```bash
node scripts/ci/check-pr-template.mjs check
node --test scripts/ci/check-pr-template.test.mjs
```

- **`check`**: Validates `.github/pull_request_template.md`, confirms all three representative drafts (`frontend-draft.md`, `backend-draft.md`, `contract-draft.md`) satisfy their area-specific requirements (including omitting irrelevant conditional sections cleanly via `N/A`), resolves relative links, and enforces secret hygiene.
- **`node --test`**: Confirms positive validation of all three representative drafts and fail-closed rejection of missing issue links, missing area-specific evidence (UI screenshots, transaction/fixture references, migration rollback plans), and leaked secrets.
