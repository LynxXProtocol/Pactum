<!-- Representative Frontend / UI PR Draft (synthetic validation fixture for PACT-026 / #366) -->

## Issue Link

Closes #364

## Change Area

- [x] Frontend / UI (`frontend/`, `frontend-*-remote/`, `docs/design/`)
- [ ] Backend / API (`backend/`)
- [ ] Database Migration (`backend/migrations/`)
- [ ] Settlement / Smart Contract / SDK (`contracts/`, `packages/settlement/`, `packages/domain/`, `packages/wallet/`, `sdk/js/`)
- [ ] Documentation / Tooling (`docs/`, `scripts/`)

## Summary & Design Decisions

- **Problem solved:** Replaced color-only status dots and floating-point amount rendering with shared `<StatusBadge />` and `<MoneyAmount />` primitives.
- **Design decision:** Built on `@pactum/domain` base-unit strings (PACT-013) and `pact-015.v1` payment states (PACT-015) so zero, fractional (`0.0000001 XLM`), and large (`i128::MAX`) amounts never lose precision and every state carries text + distinct icon + border pattern.
- **Affected files:** `frontend/src/lib/moneyFormat.ts`, `frontend/src/lib/statusPresentation.ts`, `frontend/src/components/StatusBadge.tsx`, `frontend/src/components/MoneyAmount.tsx`, `frontend/src/App.tsx`.
- **Assumptions / dependencies:** Consumes merged PACT-013 and PACT-015 exports from `@pactum/domain`.

## Validation Commands & Observed Output

```bash
npm run build -w packages/domain
cd frontend && npm test && npm run lint && npm run build
```

- **Observed result:** `85` Vitest files (`780` tests) passed, `oxlint` reported `0` errors, and `tsc -b && vite build` succeeded cleanly.

## Verification Evidence

### UI Screenshots or Recording *(required for Frontend / UI changes)*

- Desktop full reference (1280px): `docs/design/screenshots/status-money-desktop.png`
- Monochrome non-color-only check (1280px): `docs/design/screenshots/status-money-grayscale.png`
- Narrow screen 390px (zero horizontal overflow): `docs/design/screenshots/status-money-mobile.png`
- Edge states (loading, empty, error, wallet-disconnected): `docs/design/screenshots/status-money-{loading,empty,error,wallet-disconnected}.png`

### Fixture or Transaction References *(required for Payment, Backend, Contract, or SDK changes)*

N/A — no backend, contract, or SDK execution paths changed; formatting verified against synthetic `MONEY_FORMAT_EXAMPLES` fixtures.

## Conditional Sections *(complete only when relevant)*

### Database Migrations & Rollback *(complete only if changing database schema or migrations)*

N/A — no database schema or migration changes.

### Security, Authority & Compatibility Assumptions *(complete only if touching funds, signing, auth, contracts, cryptography, or public APIs)*

N/A — UI presentation primitives only; no signing, auth, fund movement, or public API contract changes. Existing `.badge` and `.pact-chip` selectors remain backwards-compatible.

## Pre-Review Checklist

- [x] Linked issue with `Closes #<issue-number>`.
- [x] Exact validation commands and observed results are included above.
- [x] Appropriate evidence (screenshots for UI, fixtures/testnet tx refs for payment/contract/SDK) is attached.
- [x] Relevant conditional sections (migrations and/or security assumptions) are completed when applicable, and irrelevant ones are left as `N/A`.
- [x] Verified no secret keys (`S...`), private agreement terms, tokens, or production credentials appear in the diff, logs, fixtures, or screenshots.
- [x] Diff contains no unrelated refactors or stray files.
