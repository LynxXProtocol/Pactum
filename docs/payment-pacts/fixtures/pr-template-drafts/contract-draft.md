<!-- Representative Smart Contract / Settlement PR Draft (synthetic validation fixture for PACT-026 / #366) -->

## Issue Link

Closes #481

## Change Area

- [ ] Frontend / UI (`frontend/`, `frontend-*-remote/`, `docs/design/`)
- [ ] Backend / API (`backend/`)
- [ ] Database Migration (`backend/migrations/`)
- [x] Settlement / Smart Contract / SDK (`contracts/`, `packages/settlement/`, `packages/domain/`, `packages/wallet/`, `sdk/js/`)
- [ ] Documentation / Tooling (`docs/`, `scripts/`)

## Summary & Design Decisions

- **Problem solved:** Enforces one-to-one binding between accepted canonical terms digest and a unique Soroban escrow contract instance before funding or release.
- **Design decision:** Rejects duplicate binding attempts and verifies `escrowAddress`, `asset`, `network`, and `termsDigest` immutability at the `PactBridge` and `@pactum/settlement` boundaries.
- **Affected files:** `contracts/pact_bridge/src/lib.rs`, `packages/settlement/src/funding.ts`, `packages/settlement/tests/funding.test.ts`.
- **Assumptions / dependencies:** Uses pinned Stellar `testnet` deployment manifest in `config/networks/` and `PACT-013` `i128` base-unit bounds.

## Validation Commands & Observed Output

```bash
cd contracts && cargo test --workspace --locked
npm --workspace packages/settlement run ci
```

- **Observed result:** All Rust contract workspace tests (`cargo test --workspace --locked`) passed with `0` failures; `@pactum/settlement` typecheck, Vitest suite, and `tsup` build passed.

## Verification Evidence

### UI Screenshots or Recording *(required for Frontend / UI changes)*

N/A — no frontend or UI changes.

### Fixture or Transaction References *(required for Payment, Backend, Contract, or SDK changes)*

- Pinned Stellar `testnet` ledger reference: ledger `6292302` (`docs/payment-pacts/fixtures/escrow-provider-compatibility.json`).
- Deterministic settlement rehearsal evidence: `tests/payment-pacts/rehearsals/rehearsal-evidence.json` (`schemaVersion: "pact-155.v1"`).

## Conditional Sections *(complete only when relevant)*

### Database Migrations & Rollback *(complete only if changing database schema or migrations)*

N/A — no database schema or migration changes.

### Security, Authority & Compatibility Assumptions *(complete only if touching funds, signing, auth, contracts, cryptography, or public APIs)*

- **Authorization & ownership boundary:** Only the designated buyer (`pact.buyer`) may initiate exact-amount funding after both buyer and seller accept `termsDigest`; outsiders fail closed with `403 BUYER_ROLE_REQUIRED`.
- **Fund conservation / replay / failure handling:** Pre-funding non-zero balances fail closed (`ESCROW_BALANCE_CONFLICT`); definitive `InsufficientFundingError` releases the reservation safely while ambiguous RPC errors retain it for canonical reconciliation (`FUNDING_IN_PROGRESS`).
- **Compatibility impact (`payment-pacts.api.v1`):** Preserves existing legacy registry `CommitmentStatus` discriminants (`0–4`) and contract ABI compatibility.

## Pre-Review Checklist

- [x] Linked issue with `Closes #<issue-number>`.
- [x] Exact validation commands and observed results are included above.
- [x] Appropriate evidence (screenshots for UI, fixtures/testnet tx refs for payment/contract/SDK) is attached.
- [x] Relevant conditional sections (migrations and/or security assumptions) are completed when applicable, and irrelevant ones are left as `N/A`.
- [x] Verified no secret keys (`S...`), private agreement terms, tokens, or production credentials appear in the diff, logs, fixtures, or screenshots.
- [x] Diff contains no unrelated refactors or stray files.
