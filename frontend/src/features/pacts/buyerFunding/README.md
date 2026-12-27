# Buyer acceptance and funding journey (PACT-093 / #501)

Module: `frontend/src/features/pacts/buyerFunding/`. Self-contained and additive.
No existing component, route or API client is changed, apart from one demo route in
`App.tsx`.

## User workflow

1. The buyer opens a share link, `/pay/<pactId>#terms=<termsDigest>`. The fragment
   pins the terms fingerprint the seller shared, and the browser never sends it to a
   server.
2. The journey loads the **public** offer. Before any consent the buyer sees:
   - the immutable terms: title, public summary, terms fingerprint (with a
     "Matches your link" check) and revision;
   - the exact amounts: escrow deposit, protocol fee and who pays it, total debit
     from the wallet, maximum network fee, and what the seller receives on release;
   - the parties: buyer, seller and resolver addresses, and the escrow contract;
   - the deadlines and policy: accept-by, fund-by, due date, grace period, review
     window, revision limit, cancellation/remedies and what happens on silence.
3. **Review and accept terms** opens a modal intent dialog that shows the canonical
   intent: action, agreement, revision, network, digests, amounts and policy. The
   buyer must tick a consent box before **Sign and accept** is enabled.
4. If the seller hasn't accepted yet, the journey waits (`awaiting_counterparty`).
5. **Review payment** opens the funding intent the same way. **Sign and pay** leads
   to `funding_signing`, then `funding_submitted`, then `funded`. The journey says
   "funded" only after a confirmed receipt that matches the intent's idempotency
   key and the agreed amount.

## States

| Status                                                                     | Meaning                                                                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `loading`                                                                  | Offer is being fetched.                                                                           |
| `not_found` / `load_failed` / `invalid_offer`                              | Empty, retryable or fail-closed load results.                                                     |
| `link_mismatch`                                                            | The offer's digest is not the one pinned in the link. Nothing can be signed.                      |
| `closed`                                                                   | Expired, cancelled, or past `acceptBy`/`fundBy`.                                                  |
| `wallet_disconnected` / `wrong_account` / `wrong_network`                  | Terms are visible, but every action is blocked.                                                   |
| `stale`                                                                    | The offer is older than 60 s. Refresh before signing.                                             |
| `review_terms` → `confirm_accept` → `accepting`                            | Acceptance.                                                                                       |
| `awaiting_counterparty`                                                    | The buyer accepted and the seller hasn't yet.                                                     |
| `ready_to_fund` → `confirm_fund` → `funding_signing` → `funding_submitted` | Funding.                                                                                          |
| `funding_unknown`                                                          | Outcome ambiguous (timeout, wallet changed while signing). Pay-again is blocked until reconciled. |
| `funded`                                                                   | Confirmed receipt.                                                                                |
| `terms_changed`                                                            | Terms changed between review and signing. Re-review required.                                     |
| `failed`                                                                   | Definitive failure with a diagnostic code.                                                        |

Interactive demo, with synthetic fixtures and a simulated wallet:
`/demo/pacts/pay/<scenario>` (for example `happy`, `wallet_rejects`,
`ambiguous_submission`, `terms_change`, `expired`, `not_found`).

## Invariants

1. **Consent shows the canonical intent.** Every signature is preceded by a dialog
   that renders the intent object, which is canonical JSON hashed with SHA-256. The
   buyer cannot sign without explicit consent.
2. **No early "funded".** The UI shows funded only for a `confirmed` receipt whose
   idempotency key and amount match the intent. `submitted`, `pending` and
   `none` never count.
3. **No double payment.** Idempotency keys are deterministic per
   (action, network, pact, terms digest, revision, buyer). Once a deposit may have
   left the wallet, the `outstandingFunding` latch keeps the journey in
   `funding_submitted`/`funding_unknown` across reloads, ticks and wallet
   changes. Only a matching confirmed receipt, or a definitive pre-deposit
   rejection (`WALLET_REJECTED`, `INSUFFICIENT_FUNDS`, …), clears it. Post-deposit
   failures (`ESCROW_BALANCE_CONFLICT`, `CREDITED_AMOUNT_MISMATCH`) and unknown codes
   keep it.
4. **Terms are pinned.** The offer digest must equal the link's digest. Just before
   signing, the journey refetches the offer and compares the whole intent against
   it. Any drift moves to `terms_changed` and no signature is requested.
5. **No private data.** `parseSharedOffer` rejects any payload containing private
   fields (`privateTerms`, `terms`, `plaintext`, `secret`, `seed`, `mnemonic`,
   `privateKey`, …) with `PRIVATE_DATA_REJECTED`. Diagnostics, capped at 50, record
   codes and statuses only: no addresses, amounts or terms.

Authorization is enforced at the gateway boundary: buyer-only actions, accept only
in draft, and fund only when both parties have accepted and funding is
`awaiting_funding` (mirrors `@pactum/domain` `evaluatePactAction` and
`@pactum/settlement` `ExactAmountFunding`). The UI checks are advisory only.

## Gateway contract (interface assumption)

`BuyerFundingGateway` in `types.ts`:

| Method                                            | Proposed endpoint                 | Notes                                                                                 |
| ------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------- |
| `fetchOffer(pactId)`                              | `GET /pacts/:pactId/offer`        | Public projection only. Returns `null` on 404.                                        |
| `acceptTerms({ intent, signerAddress, network })` | `POST /pacts/:pactId/accept`      | Must check the signer is the buyer and recompute the intent digest from server state. |
| `fundEscrow(request)`                             | `POST /pacts/:pactId/fund`        | Idempotent on `intent.idempotencyKey`. A thrown error is treated as **ambiguous**.    |
| `getFundingStatus({ pactId, idempotencyKey })`    | `GET /pacts/:pactId/funding/:key` | `none` / `pending` / `confirmed` / `failed`.                                          |

These commands are not on HTTP yet (see `docs/payment-pacts/endpoints.md` §3).
The production `/pay/:pactId` route is therefore **not mounted**. Only the demo
route uses `createFixtureBuyerFundingGateway`, which enforces the same rules in
memory: whole-intent comparison, atomic reservation, idempotent receipts and
concurrent-call rejection with `FUNDING_IN_PROGRESS`.

## Compatibility

- Additive only. New wire schema `pact-093.offer.v1`, intent `pact-093.intent.v1`.
- Money is a `bigint` in minor units. On the wire it is a decimal string.
- `@pactum/domain` payment rules are imported from source, so no built `dist` is
  needed.

## Residual risks

- The real gateway, the wallet signing adapter and server-side intent verification
  are not implemented here. The server **must** recompute and compare the full
  intent; the client check alone is not a security boundary.
- Staleness uses the client clock (60 s window). A skewed clock can only make the
  UI more conservative, never allow a signature on drifted terms, because of the
  pre-sign refetch.
- Status polling (every 4 s) stops when the page closes, and the in-memory latch
  doesn't survive a reload. After a reload, pay-again is blocked only if the server
  reports the pact as `funding_pending` (shown as `funding_submitted`) or
  `funded`. The server must set that state as soon as it accepts a deposit.

## Validation

```sh
cd frontend
npx vitest run src/features/pacts/buyerFunding
npx oxlint src/features/pacts/buyerFunding src/App.tsx
npx tsc -p tsconfig.app.json --noEmit   # no new errors in this module
```

## Rollback and recovery

- Rollback: revert the `buyerFunding/` directory and the demo route in `App.tsx`.
  No data, schema or API is affected.
- Recovery for an interrupted payment: reopen the same link. If the server reports
  `funding_pending`, the journey resumes in `funding_submitted`, with pay-again
  blocked, until a confirmed receipt arrives. A retried fund call reuses the same
  deterministic idempotency key, so the server can deduplicate it.
