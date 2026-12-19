# Local Integration Verification of Money and Permission Journeys (PACT-153 / #519)

Deterministic **local integration verification** of the `@pactum/settlement`
Payment Pacts state machines across `accept`, `fund`, `deliver`, `revise`,
`approve`, `refund`, `dispute`, and `recovery` for both parties (`buyer`,
`seller`), independent `resolver`, and unauthorized `outsider` roles.

> **Scope note:** These suites execute settlement coordinators against local
> in-memory adapters with synthetic signatures and balances. Live browser
> permission flows, Stellar testnet transactions, and on-chain network balance
> reconciliation required for `#519` staging sign-off remain separate manual /
> staging verification steps.

## Files

| Path                                        | Purpose                                                                                                                                             |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/payment-pacts/ts/e2e_journeys.test.ts` | TypeScript Vitest suite exercising all in-scope money and permission journeys against `@pactum/settlement` state machines.                         |
| `tests/payment-pacts/verify-e2e-journeys.mjs` | Directly executable `node:test` local integration runner against the built `@pactum/settlement` bundle and committed `roles.js`/`fixtures.js`.     |
| `tests/payment-pacts/package.json`            | Adds `"verify:e2e": "node --test verify-e2e-journeys.mjs"` without introducing any external dependencies.                                          |

## Journey & Permission Matrix

| Lifecycle Stage | Suite Coverage | Authorized Role(s) | Rejected Role(s) Verified | Reconciled Invariants |
| --- | --- | --- | --- | --- |
| `accept` -> `fund` | TS + Node | Both parties accept canonical `termsDigest`; `buyer` funds | Unilateral acceptance (`TERMS_NOT_ACCEPTED`), `seller`, `outsider` (`BUYER_ROLE_REQUIRED`) | Exact agreed amount (`250_000_000n` stroops), idempotent replay without double deposit, pre-move `InsufficientFundingError` retryable, ambiguous timeout keeps reservation (`FUNDING_IN_PROGRESS`), credit mismatch fails closed (`CREDITED_AMOUNT_MISMATCH`) |
| `deliver` -> `revise` -> `approve` -> `release` | TS + Node | `seller` delivers/revises up to `revisionLimit`; `buyer` approves exact `contentDigest` and authorizes/executes release | Premature delivery before funding, `buyer`/`outsider` delivery, `seller` self-approval, exceeding `revisionLimit`, tampered `contentDigest`, stale rev-1 approval after rev-2 (`STALE_REVISION`) | `assertPerPactFundsConservation`: `credited === released + refunded + agreedFees + remainingBalance`; post-release escrow balance `0n` and status `released` |
| `refund` (mutual cancellation) | TS + Node | Both `buyer` and `seller` consent to exact `stateDigest` and `refundDestination: buyer` | Single-party consent execution, active release authorization (`SETTLEMENT_ALREADY_APPROVED`), `outsider`, refund diversion away from `buyer`, stale `stateDigest` after concurrent delivery | Balance-tracking `refundProvider` transfers 100% refund to `buyer` (`sellerAmount === 0n`, `fixedFee === 0n`), escrow reaches `0n`, replay leaves transfer count at `1`, conservation holds |
| `dispute` & `escalation` | TS + Node (mutated payload replay in TS) | `buyer`/`seller` opens dispute freeze; independent `resolver` allocates split; `buyer` opens deadline escalation past `dueAt + grace` | `outsider` opening dispute (`PROVIDER_ROLE_MISMATCH`), pre-dispute release authorization invalidated via `ReleaseAuthorizer.invalidateAuthorizations`, non-resolver allocation, recipient diversion, conservation violation, `seller` opening deadline escalation | Allocation amounts and recipients verified against independently observed escrow credit (`sellerAmount + buyerAmount + fixedFee === escrowBalance`; allocation math only, not cleared on-chain payouts), idempotent replay, mutated payload on reused key rejected (TS suite), `reputationEffect === 'none'` on escalation |
| `recovery` | TS + Node | Original sender (`buyer` for over-funding excess, `outsider` for third-party deposit, sender for wrong-asset / post-settlement) | `buyer`, `seller`, and `resolver` attempting to hijack third-party recovery (`RECOVERY_UNAUTHORIZED`, leaving rightful sender's recovery record intact) | Partial funding stays `funding_pending` with exact `shortfall`; over-funding top-up counts toward funding (`countsTowardFunding: true`) with only its excess quarantined for sender recovery; third-party, wrong-asset, and post-settlement deposits return `countsTowardFunding: false` and never distort pact settlement state |
| Secret hygiene & diagnostics | TS + Node | Serialized delivery authorization error (`SELLER_ROLE_REQUIRED`) and committed testnet fixtures (`roles.js`, `fixtures.js`) | Raw private artifact bytes, evidence payloads, or `S...` secret seeds | `assertNoSecretMaterial` passes on the serialized error; committed testnet fixtures remain compatible |

## Running Local Integration Verification

Install the CI-locked `@pactum/settlement` workspace, build it, and run the local integration journey suite:

```bash
npm ci -w packages/settlement --include-workspace-root=false
npm --prefix packages/settlement run typecheck
npm --prefix packages/settlement run build
npm --prefix tests/payment-pacts run verify:e2e
```

Expected local runner output (`verify-e2e-journeys.mjs` against committed `roles.js` / `fixtures.js` testnet fixture identifiers): `6` passing tests, `0` failures. Note that the repository-wide `packages/settlement` Vitest CI baseline currently fails pre-existing on `main`, so `verify:e2e` provides the self-contained `node:test` local verification path alongside `tests/payment-pacts/ts/e2e_journeys.test.ts`.

Verify reproducible-install invariants remain intact:

```bash
node scripts/ci/check-reproducible-installs.mjs
```

## Rollback and Recovery

- This change is strictly additive under `tests/payment-pacts/` and modifies no
  on-chain contracts, backend routes, database migrations, or `package-lock.json`.
- Reverting the commit cleanly removes the new harness files and the
  `verify:e2e` script entry without affecting existing fixtures or packages.
- For runtime staging incidents:
  - **Partial/excess/wrong-asset/third-party deposits**: recovery is owned by
    `DepositReconciler` (sender-only quarantine recovery).
  - **Ambiguous funding timeouts**: `ExactAmountFunding` intentionally retains
    the reservation (`FUNDING_IN_PROGRESS`) to prevent double deposits.
    `DepositReconciler` can classify an observed deposit as exact funding, but
    it does **not** release the reservation or finalize the funding receipt, and
    no in-package recovery operation currently clears the reservation or
    completes the original attempt. Do **not** retry with a new idempotency key
    while the original outcome is unknown; escalate to an on-call operator to
    inspect the underlying Stellar Horizon / Soroban RPC transaction result and
    handle out-of-band incident remediation once on-chain finality is confirmed.
  - **Frozen disputes**: recovery is owned by `DisputeFreezeCoordinator` +
    `ResolverAllocator` (disclosed conservation-preserving allocation).
