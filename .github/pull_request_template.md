<!--
  Pactum Payment Pacts Contributor PR Template (PACT-026 / Issue #366)
  Guide & worked examples: docs/payment-pacts/contributor-pr-template.md
  NEVER paste Stellar secret keys (S...), private agreement terms, or production credentials.
-->

## Issue Link

<!-- Required: link the tracked issue so GitHub and Stellar Wave link this PR accurately. -->
Closes #<issue-number>

## Change Area

<!-- Check all areas modified by this PR. This determines which evidence and conditional sections below apply. -->
- [ ] Frontend / UI (`frontend/`, `frontend-*-remote/`, `docs/design/`)
- [ ] Backend / API (`backend/`)
- [ ] Database Migration (`backend/migrations/`)
- [ ] Settlement / Smart Contract / SDK (`contracts/`, `packages/settlement/`, `packages/domain/`, `packages/wallet/`, `sdk/js/`)
- [ ] Documentation / Tooling (`docs/`, `scripts/`)

## Summary & Design Decisions

<!-- Explain what changed, why this approach was chosen, affected files, and any prerequisite assumptions (e.g. incomplete PACT dependencies). -->

- **Problem solved:**
- **Design decision:**
- **Affected files:**
- **Assumptions / dependencies:**

## Validation Commands & Observed Output

<!-- Required: list the exact commands run from a clean checkout or documented environment and summarize observed output. -->

```bash
# Example: npm test / cargo test --workspace --locked / node scripts/ci/...
```

- **Observed result:**

## Verification Evidence

<!-- Provide the evidence matching your Change Area above; mark non-applicable items "N/A". -->

### UI Screenshots or Recording *(required for Frontend / UI changes)*

<!-- Include screenshots covering key states (success, loading, empty, error, wallet-disconnected, narrow screen) or write "N/A — no UI changes". -->

### Fixture or Transaction References *(required for Payment, Backend, Contract, or SDK changes)*

<!-- Cite deterministic repository fixtures or public Stellar testnet transaction hashes/ledger numbers, or write "N/A — no payment/contract/SDK changes". -->

## Conditional Sections *(complete only when relevant)*

### Database Migrations & Rollback *(complete only if changing database schema or migrations)*

<!-- Delete or mark "N/A — no schema or migration changes" if not relevant. -->
- **Additive / backwards-compatible:**
- **Dry-run command & result:**
- **Rollback or recovery plan:**

### Security, Authority & Compatibility Assumptions *(complete only if touching funds, signing, auth, contracts, cryptography, or public APIs)*

<!-- Delete or mark "N/A — no security, authority, or public API boundary changes" if not relevant. -->
- **Authorization & ownership boundary:**
- **Fund conservation / replay / failure handling:**
- **Compatibility impact (`payment-pacts.api.v1`):**

## Pre-Review Checklist

- [ ] Linked issue with `Closes #<issue-number>`.
- [ ] Exact validation commands and observed results are included above.
- [ ] Appropriate evidence (screenshots for UI, fixtures/testnet tx refs for payment/contract/SDK) is attached.
- [ ] Relevant conditional sections (migrations and/or security assumptions) are completed when applicable, and irrelevant ones are left as `N/A`.
- [ ] Verified no secret keys (`S...`), private agreement terms, tokens, or production credentials appear in the diff, logs, fixtures, or screenshots.
- [ ] Diff contains no unrelated refactors or stray files.
