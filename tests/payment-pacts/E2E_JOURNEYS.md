# End-to-End Money and Permission Journeys on Staging (PACT-153 / #519)

Deterministic end-to-end verification of the Payment Pacts lifecycle across
`accept`, `fund`, `deliver`, `revise`, `approve`, `refund`, `dispute`, and
`recovery` for both parties (`buyer`, `seller`), independent `resolver`, and
unauthorized `outsider` roles.

## Files

| Path                                        | Purpose                                                                                                                                             |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/payment-pacts/ts/e2e_journeys.test.ts` | TypeScript Vitest suite exercising all in-scope money and permission journeys against `@pactum/settlement` state machines.                         |
| `tests/payment-pacts/verify-e2e-journeys.mjs` | Directly executable `node:test` staging verification runner against the built `@pactum/settlement` bundle and committed `roles.js`/`fixtures.js`.  |
| `tests/payment-pacts/package.json`            | Adds `"verify:e2e": "node --test verify-e2e-journeys.mjs"` without introducing any external dependencies.                                          |

## Journey & Permission Matrix

| Lifecycle Stage | Authorized Role(s) | Rejected Role(s) Verified | Reconciled Invariants |
| --- | --- | --- | --- |
| `accept` -> `fund` | Both parties accept canonical `termsDigest`; `buyer` funds | Unilateral acceptance (`TERMS_NOT_ACCEPTED`), `seller`, `outsider` (`BUYER_ROLE_REQUIRED`) | Exact agreed amount (`250_000_000n` stroops), idempotent replay without double deposit, pre-move `InsufficientFundingError` retryable, ambiguous timeout keeps reservation (`FUNDING_IN_PROGRESS`), credit mismatch fails closed (`CREDITED_AMOUNT_MISMATCH`) |
| `deliver` -> `revise` -> `approve` -> `release` | `seller` delivers/revises up to `revisionLimit`; `buyer` approves exact `contentDigest` and authorizes/executes release | Premature delivery before funding, `buyer`/`outsider` delivery, `seller` self-approval, exceeding `revisionLimit`, tampered `contentDigest`, stale rev-1 approval after rev-2 (`STALE_REVISION`) | `assertPerPactFundsConservation`: `credited === released + refunded + agreedFees + remainingBalance`; post-release escrow balance `0n` and status `released` |
| `refund` (mutual cancellation) | Both `buyer` and `seller` consent to exact `stateDigest` and `refundDestination: buyer` | Single-party consent, `outsider`, refund diversion away from `buyer`, stale `stateDigest` after concurrent delivery | 100% refund to `buyer` (`sellerAmount === 0n`, `fixedFee === 0n`), idempotent replay, conservation holds |
| `dispute` & `escalation` | `buyer`/`seller` opens dispute freeze; independent `resolver` allocates split; `buyer` opens deadline escalation past `dueAt + grace` | `outsider` opening dispute (`PROVIDER_ROLE_MISMATCH`), pre-dispute release authorization after freeze, non-resolver allocation, recipient diversion, conservation violation, `seller` opening deadline escalation | `sellerAmount + buyerAmount + fixedFee === credited`, idempotent replay, mutated payload on reused key rejected, `reputationEffect === 'none'` on escalation |
| `recovery` | Original sender (`buyer` for over-funding excess, `outsider` for third-party deposit, sender for wrong-asset / post-settlement) | `buyer`, `seller`, and `resolver` attempting to hijack third-party recovery | Partial funding stays `funding_pending` with exact `shortfall`; excess, third-party, wrong-asset, and post-settlement deposits are quarantined (`countsTowardFunding: false`) and never distort pact settlement state |
| Secret hygiene & diagnostics | All error envelopes and fixture outputs | Raw private artifact bytes, evidence payloads, or `S...` secret seeds | `assertNoSecretMaterial` passes on serialized errors; committed testnet fixtures remain compatible |

## Running Verification

Build `@pactum/settlement` and run the staging end-to-end journey suite:

```bash
npm --prefix packages/settlement run typecheck
npm --prefix packages/settlement run build
npm --prefix tests/payment-pacts run verify:e2e
```

Verify reproducible-install invariants remain intact:

```bash
node scripts/ci/check-reproducible-installs.mjs
```

## Rollback and Recovery

- This change is strictly additive under `tests/payment-pacts/` and modifies no
  on-chain contracts, backend routes, database migrations, or `package-lock.json`.
- Reverting the commit cleanly removes the new harness files and the
  `verify:e2e` script entry without affecting existing fixtures or packages.
- For runtime staging incidents (ambiguous funding timeouts, partial/excess
  deposits, or frozen disputes), recovery is owned by `DepositReconciler`
  (sender-only quarantine recovery) and `DisputeFreezeCoordinator` +
  `ResolverAllocator` (disclosed conservation-preserving allocation).
