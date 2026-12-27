<!-- Representative Backend / Migration PR Draft (synthetic validation fixture for PACT-026 / #366) -->

## Issue Link

Closes #399

## Change Area

- [ ] Frontend / UI (`frontend/`, `frontend-*-remote/`, `docs/design/`)
- [x] Backend / API (`backend/`)
- [x] Database Migration (`backend/migrations/`)
- [ ] Settlement / Smart Contract / SDK (`contracts/`, `packages/settlement/`, `packages/domain/`, `packages/wallet/`, `sdk/js/`)
- [ ] Documentation / Tooling (`docs/`, `scripts/`)

## Summary & Design Decisions

- **Problem solved:** Establishes an additive payment-domain relational schema baseline with explicit idempotency constraints and correlation-aware API error responses.
- **Design decision:** Additive-only PostgreSQL migration (`020_payment_pacts_baseline.sql`) so existing `commitments` and `reputation` tables remain untouched and zero-downtime rollouts stay safe.
- **Affected files:** `backend/migrations/020_payment_pacts_baseline.sql`, `backend/src/routes/pacts.ts`, `docs/payment-pacts/payment-schema-migrations.md`.
- **Assumptions / dependencies:** Builds on `PACT-013` decimal string base units (`NUMERIC(39,0)`) and `PACT-015` versioned funding states.

## Validation Commands & Observed Output

```bash
npm run migrate:dry-run --workspace backend
npm test --workspace backend
```

- **Observed result:** Dry-run migration applied cleanly against an empty PostgreSQL 16 test database (`0` warnings) and re-ran idempotently; backend integration tests passed (`100%`).

## Verification Evidence

### UI Screenshots or Recording *(required for Frontend / UI changes)*

N/A — no frontend or UI changes.

### Fixture or Transaction References *(required for Payment, Backend, Contract, or SDK changes)*

- API request/response fixture: `docs/payment-pacts/fixtures/api-examples.json` (`pact-fixture-0001`, `apiVersion: "v1"`, `policyVersion: "pact-005.v1"`).
- Error envelope compatibility fixture: `docs/payment-pacts/fixtures/compatibility-contract.json`.

## Conditional Sections *(complete only when relevant)*

### Database Migrations & Rollback *(complete only if changing database schema or migrations)*

- **Additive / backwards-compatible:** Yes — creates new `payment_pacts` and `payment_delivery_revisions` tables only; no destructive `DROP` or `ALTER` on legacy commitment tables.
- **Dry-run command & result:** `npm run migrate:dry-run --workspace backend` exited `0` on fresh and seeded databases.
- **Rollback or recovery plan:** Because migration `020` is strictly additive, application rollback reverts to the prior release cleanly without data loss; new tables can be left idle or archived after draining writes.

### Security, Authority & Compatibility Assumptions *(complete only if touching funds, signing, auth, contracts, cryptography, or public APIs)*

- **Authorization & ownership boundary:** Mutating endpoints require `X-Actor-Address` verified against `pact.buyer` or `pact.seller` (`401`/`403` fail-closed).
- **Fund conservation / replay / failure handling:** `Idempotency-Key` uniqueness enforced per pact + operation; payload mismatch rejects with `409 IDEMPOTENCY_KEY_REUSED`.
- **Compatibility impact (`payment-pacts.api.v1`):** Additive `v1` endpoints only; existing `/commitments` and `/reputation` routes retain unchanged payloads and status codes.

## Pre-Review Checklist

- [x] Linked issue with `Closes #<issue-number>`.
- [x] Exact validation commands and observed results are included above.
- [x] Appropriate evidence (screenshots for UI, fixtures/testnet tx refs for payment/contract/SDK) is attached.
- [x] Relevant conditional sections (migrations and/or security assumptions) are completed when applicable, and irrelevant ones are left as `N/A`.
- [x] Verified no secret keys (`S...`), private agreement terms, tokens, or production credentials appear in the diff, logs, fixtures, or screenshots.
- [x] Diff contains no unrelated refactors or stray files.
