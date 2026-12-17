# Payment Pacts — Buyer and Seller Mobile Flows (PACT-007 / Issue #391)

This document is the single reference flow for the Payment Pacts mobile experience.
It covers **create, accept, fund, submit, approve, refund and dispute**, plus the
**pending, expired, rejected, unavailable and keyboard** states, wallet-disconnected
handling, and explicit success/failure behavior.

## Where the flow lives

| Layer | Location |
|---|---|
| Deterministic flow model (screens, fixtures, state machine, gates) | [`frontend/src/lib/paymentPactFlow.ts`](../../frontend/src/lib/paymentPactFlow.ts) |
| Interactive mobile reference prototype | [`frontend/src/components/PaymentPactFlows.tsx`](../../frontend/src/components/PaymentPactFlows.tsx) |
| Prototype styles and responsive rules | [`frontend/src/components/PaymentPactFlows.css`](../../frontend/src/components/PaymentPactFlows.css) |
| App entry point (sidebar → **Design → Mobile Flows**, route `/design/payment-pacts`) | [`frontend/src/App.tsx`](../../frontend/src/App.tsx) |
| Unit coverage of transitions, gates and fixtures | [`frontend/tests/unit/paymentPactFlows.test.ts`](../../frontend/tests/unit/paymentPactFlows.test.ts) |
| Mobile e2e walkthrough and screenshot capture | [`frontend/e2e/payment-pact-mobile-flows.spec.ts`](../../frontend/e2e/payment-pact-mobile-flows.spec.ts) |
| Screenshots (390×844 mobile viewport + desktop) | [`docs/design/screenshots/`](./screenshots/) |

Open any screen directly with the deep-link query:
`/design/payment-pacts?role=<buyer|seller>&screen=<screen-id>&scenario=<ready|pending|expired|rejected|unavailable|keyboard>`
(optional `wallet=disconnected`). The prototype updates the URL as you navigate, so
every screen is shareable.

## Screen index (linked screens)

Each screen links to the screens a contributor or user needs next. The `links` array
in `FLOW_SCREENS` is the source of truth and is validated by unit tests.

### Buyer screens

| # | Screen | Action | Fixture | Next on success | Deep link | Screenshot |
|---|---|---|---|---|---|---|
| 1 | Create a payment pact | `create` | `created` | Wait for accept | [`buyer-create`](/design/payment-pacts?role=buyer&screen=buyer-create&scenario=ready) | [buyer-create-keyboard](./screenshots/buyer-create-keyboard.png) |
| 2 | Waiting for the seller | — | `created` | Seller accept | [`buyer-wait-accept`](/design/payment-pacts?role=buyer&screen=buyer-wait-accept&scenario=ready) | [wallet disconnected](./screenshots/buyer-wait-accept-wallet-disconnected.png) |
| 3 | Fund the pact | `fund` | `accepted` | Wait for submit | [`buyer-fund`](/design/payment-pacts?role=buyer&screen=buyer-fund&scenario=ready) | [buyer-fund-pending](./screenshots/buyer-fund-pending.png) |
| 4 | Waiting for delivery | — | `funded` | Seller submit | [`buyer-wait-submit`](/design/payment-pacts?role=buyer&screen=buyer-wait-submit&scenario=ready) | — |
| 5 | Review and approve | `approve` | `submitted` | Approved | [`buyer-approve`](/design/payment-pacts?role=buyer&screen=buyer-approve&scenario=ready) | [buyer-approve](./screenshots/buyer-approve.png) |
| 6 | Refund the escrow | `refund` | `funded` (overdue via `expired`) | Refunded | [`buyer-refund`](/design/payment-pacts?role=buyer&screen=buyer-refund&scenario=expired) | [buyer-refund-expired](./screenshots/buyer-refund-expired.png) |
| 7 | Open a dispute | `dispute` | `submitted` | Disputed | [`buyer-dispute`](/design/payment-pacts?role=buyer&screen=buyer-dispute&scenario=ready) | [buyer-dispute](./screenshots/buyer-dispute.png) |
| 8 | Payment released | — | `approved` | Create a new pact | [`buyer-approved`](/design/payment-pacts?role=buyer&screen=buyer-approved&scenario=ready) | [buyer-approved](./screenshots/buyer-approved.png) |
| 9 | Escrow refunded | — | `refunded` | Create a new pact | [`buyer-refunded`](/design/payment-pacts?role=buyer&screen=buyer-refunded&scenario=ready) | — |
| 10 | Dispute opened | — | `disputed` | Seller dispute | [`buyer-disputed`](/design/payment-pacts?role=buyer&screen=buyer-disputed&scenario=ready) | — |

### Seller screens

| # | Screen | Action | Fixture | Next on success | Deep link | Screenshot |
|---|---|---|---|---|---|---|
| 11 | Review the offer | `accept` (primary), `reject` (secondary) | `created` | Wait for funding / Rejected | [`seller-accept`](/design/payment-pacts?role=seller&screen=seller-accept&scenario=ready) | [seller-accept](./screenshots/seller-accept.png) |
| 12 | Offer declined | — | `rejected` | Accept (new offer) | [`seller-rejected`](/design/payment-pacts?role=seller&screen=seller-rejected&scenario=ready) | [rejected state](./screenshots/seller-accept-rejected.png) |
| 13 | Waiting for funding | — | `accepted` | Buyer fund | [`seller-wait-fund`](/design/payment-pacts?role=seller&screen=seller-wait-fund&scenario=ready) | — |
| 14 | Submit the delivery | `submit` | `funded` | Wait for approval | [`seller-submit`](/design/payment-pacts?role=seller&screen=seller-submit&scenario=ready) | [seller-submit](./screenshots/seller-submit.png) |
| 15 | Waiting for approval | — | `submitted` | Buyer approve | [`seller-wait-approve`](/design/payment-pacts?role=seller&screen=seller-wait-approve&scenario=ready) | — |
| 16 | Open a dispute | `dispute` | `submitted` | Disputed | [`seller-dispute`](/design/payment-pacts?role=seller&screen=seller-dispute&scenario=ready) | — |
| 17 | Dispute opened | — | `disputed` | Buyer dispute | [`seller-disputed`](/design/payment-pacts?role=seller&screen=seller-disputed&scenario=ready) | — |

### Linked journeys

**Buyer happy path**

```
Create ──▶ Wait for accept ──▶ [Seller: Accept] ──▶ Fund ──▶ Wait for submit
      ──▶ [Seller: Submit] ──▶ Approve ──▶ Approved
```

**Seller happy path**

```
Accept ──▶ Wait for funding ──▶ Wait for approve ──▶ [Buyer: Approve] ──▶ Payout
   └─▶ Reject ──▶ Rejected
```

**Recovery paths**

- Overdue funded pact: `Wait for submit` → `Refund` (unlocks when expired) → `Refunded`.
- Contested delivery: `Approve` / `Wait for approve` → `Dispute` (buyer or seller) → `Disputed`.
- Expired offer: `Seller accept` / `Buyer fund` / `Seller submit` are blocked with an explicit
  deadline message; buyer can create a new offer from `Create`.
- Rejected request or unavailable service: inline alert with retry; no state changes.

## State coverage

The prototype exposes these states as deterministic controls on every screen
(`FLOW_SCENARIOS` in `paymentPactFlow.ts`). The fixture clock is fixed at
**2026-12-16T12:00:00Z** (`FIXTURE_NOW`), so screenshots and tests never depend on wall time.

| State | Where it appears | UI behavior | Recovery |
|---|---|---|---|
| `ready` | All screens | Actions enabled when role, lifecycle and deadline gates pass | — |
| `pending` | Any action screen | Banner `Pending confirmation`, primary button becomes disabled spinner `Pending confirmation…`; gate code `ACTION_PENDING` | Wait for settlement; actions stay locked |
| `expired` | Accept, Fund, Submit, Approve, Refund, Dispute, Create | Warning banner names the elapsed deadline; blocked actions are disabled with a hint; `Refund` stays available once the delivery deadline passes; `Create` stays available to start a new offer | Use the next valid action (new offer, refund, approve, dispute) |
| `rejected` | Any action screen | Error banner `Action rejected`, `No funds moved`, retry button; primary disabled; code `REQUEST_REJECTED` | Retry resets to `ready` |
| `unavailable` | Any screen | Error banner `Payment Pacts is unavailable`, `Nothing was sent. Retry is safe.`; primary disabled; code `NETWORK_UNAVAILABLE` | Retry connection resets to `ready`; retry is idempotent |
| `keyboard` | Form screens only: `buyer-create`, `seller-submit`, `buyer-refund`, `buyer-dispute`, `seller-dispute` | First field autofocuses, simulated keyboard occupies the bottom 196px, sticky primary button stays above it, body scrolls with extra bottom padding | Dismiss/close keyboard |
| Wallet disconnected | All screens | Banner `Wallet disconnected`; read-only details remain visible; actions disabled with `Connect your wallet…` hint; code `WALLET_REQUIRED` | Reconnect via `Wallet` control |

Screens without inputs disable the `Keyboard` state button because the keyboard cannot open there.

### Failure codes (safe to log)

| Code | Trigger | User message (summary) |
|---|---|---|
| `WALLET_REQUIRED` | Wallet disconnected | Connect your wallet to `<action>`. |
| `NETWORK_UNAVAILABLE` | Service unreachable | Payment Pacts is unavailable. Nothing was sent. |
| `ACTION_PENDING` | Transaction already in flight | A transaction is already pending confirmation. |
| `REQUEST_REJECTED` | Network or wallet rejects the update | The update was rejected. No funds moved. |
| `WRONG_ROLE` | Buyer tries a seller action (or the reverse) | Only the `<role>` can `<action>`. |
| `INVALID_STATE` | Action not allowed in the current pact status | Explains the expected status or that the pact is unavailable. |
| `EXPIRED` | Acceptance, funding or delivery deadline passed | Names the elapsed deadline. |
| `INVALID_INPUT` | Form validation fails (empty title, amount ≤ 0, bad decimals, missing note/reason, past deadline) | Field-specific message. |
| `DISPUTE_WINDOW_CLOSED` | Dispute opened outside the 7-day window or before delivery is overdue | The 7-day dispute window has closed. |
| `REFUND_NOT_ELIGIBLE` | Refund attempted before the delivery deadline | Refund unlocks after the delivery deadline passes. |

Success uses code `OK` with a `role="status"` banner and a `nextScreen` id.
`applyPactAction` is pure and returns `{ ok, code, message, pact, nextScreen }`; no timer,
network or wallet side effect lives in the model.

## Interface assumptions and dependencies

**Status: PACT-001 and PACT-002 are prerequisites that are not complete in this repository.**
This issue stops at the agreed UI interface and documents deterministic fixtures rather
than duplicating either dependency's ownership boundary.

### PACT-001 — Payment Pacts contract transitions (assumed)

The prototype assumes the contract will expose transitions matching the model's actions.
The UI does not implement or redefine them:

| UI action | Assumed contract entrypoint | Precondition | Resulting status |
|---|---|---|---|
| `create` | `create_pact` | Buyer wallet connected, valid inputs, future deadline | `Created` |
| `accept` | `accept_pact` | Seller, `Created`, before `acceptBy` | `Accepted` |
| `reject` | `reject_pact` | Seller, `Created`, before `acceptBy` | `Rejected` |
| `fund` | `fund_pact` | Buyer, `Accepted`, before `fundBy` | `Funded` |
| `submit` | `submit_pact` | Seller, `Funded`, before `deliverBy`, non-empty note | `Submitted` |
| `approve` | `approve_pact` | Buyer, `Submitted` | `Approved` |
| `refund` | `refund_pact` | Buyer, `Funded`, after `deliverBy` | `Refunded` |
| `dispute` | `open_dispute` | Buyer or seller, `Funded` after `deliverBy` or `Submitted` within the 7-day window; reason required | `Disputed` |

### PACT-002 — Payment Pacts read model / indexer (assumed)

The prototype assumes a read model equivalent to the `Pact` interface in
`paymentPactFlow.ts`:

```ts
interface Pact {
  id: string;
  title: string;
  termsSummary: string;      // public summary only
  amount: string;            // decimal string, <= 7 decimals
  asset: 'XLM';
  buyer: string;
  seller: string;
  status: 'Created' | 'Accepted' | 'Funded' | 'Submitted'
    | 'Approved' | 'Refunded' | 'Disputed' | 'Expired' | 'Rejected';
  createdAt: number;
  acceptBy: number;
  fundBy: number;
  deliverBy: number;
  disputeWindowSeconds: number;
  updatedAt: number;
  submittedAt?: number;
  submissionNote?: string;
  evidenceRef?: string;
  rejectionReason?: string;
  disputeReason?: string;
  disputeOpenedBy?: 'buyer' | 'seller';
}
```

Assume the live read layer provides:
- one `Pact` record per id, with a stale/loading flag mapped to the `unavailable` / `pending` states;
- a write result mapped to `PactActionResult` (`ok`, stable `code`, safe `message`, updated `pact`, `nextScreen`);
- wallet signing and transaction submission as a separate adapter, because `applyPactAction` must stay pure.

### Temporary fixtures

`FIXTURE_PACTS` supplies nine deterministic fixtures (`created`, `accepted`, `funded`,
`overdue`, `submitted`, `approved`, `refunded`, `rejected`, `disputed`) using synthetic
public addresses (`GBUYER7FIXTURE…`, `GSELLER7FIXTURE…`), a fixed clock and test amounts.
`resolveScenario(screen, scenario, { walletConnected })` maps a UI state to action flags.

To adopt the live dependencies without changing screens:
1. Replace `resolveScenario`'s `FIXTURE_PACTS[screen.fixture]` with the PACT-002 read hook/query result.
2. Replace the `applyPactAction(request)` call in `PaymentPactFlows.tsx` with the wallet + PACT-001 adapter, returning the same `PactActionResult`.
3. Keep `FLOW_SCREENS` ids, links and `evaluateActionGate` failure codes stable; update this document and the unit fixtures if the contract interface differs.

## Security and privacy constraints

- Fixtures and screens never include production credentials, private keys, wallet seed phrases,
  signed envelopes or private agreement data.
- The create and submit forms ask only for a **public summary** and a public evidence reference;
  helper text tells users to keep private files off-chain.
- Addresses are shown truncated (`shortenAddress`: first 6 and last 4 characters).
- Diagnostics use `toDiagnosticEvent`, which emits only `source`, `action`, `role`, `pactId`,
  `ok`, `code` and `status`. It never emits addresses, amounts, titles, notes or terms
  (asserted by unit test).
- Wallet disconnected, loading/pending, empty/invalid, rejected, unavailable, expired and stale
  data states are explicit. No action is silently dropped.

## Accessibility and responsive behavior

- Device screen is a labelled `role="region"`; state changes use `role="status"` (`aria-live="polite"`)
  for success/pending/warnings and `role="alert"` for errors.
- Inputs have explicit `<label htmlFor>`; primary buttons reference the gate hint with
  `aria-describedby`; keyboard state moves focus to the first field.
- State/role/wallet toggles use `aria-pressed`; the screen map uses `aria-current="page"`.
- Touch targets are at least 36–46px; the action bar uses `env(safe-area-inset-bottom)`.
- Layout stacks at ≤1020px and uses a 390px mobile-first device frame; the device shrinks at
  ≤640px. `prefers-reduced-motion` disables the spinner and layout transitions.
- Existing app shell navigation stays intact: the new page is reached through the mobile
  hamburger drawer and the desktop sidebar under **Design → Mobile Flows**.

## Validation evidence

Commands run from `frontend/`:

| Check | Command | Result |
|---|---|---|
| Focused unit coverage + existing error tests | `node --test tests/unit/paymentPactFlows.test.ts tests/unit/errors.test.ts` | **26 tests pass** (19 new Payment Pacts tests + 7 existing) |
| Typecheck + production build | `npm run build` (`tsc -b && vite build`) | **pass** |
| Lint | `npm run lint` (`oxlint`) | **0 errors**, 5 pre-existing warnings in untouched files |
| Mobile interaction walkthrough + screenshots | `npx playwright test payment-pact-mobile-flows.spec.ts --project=chromium` | **4 tests pass** (390×844 viewport: navigation + happy path, reject/refund/dispute, all states, screenshots) |

Note: this repository does not define a `pnpm check` script (it uses npm scripts and node's
built-in test runner), so the checks above are the closest equivalents. Playwright was run
only for the focused `payment-pact-mobile-flows.spec.ts` file; other e2e specs are outside
this change.

### Screenshots

Mobile device captures at 390×844:

| State / screen | Preview |
|---|---|
| Create — keyboard open, CTA above keyboard | ![Create with keyboard](./screenshots/buyer-create-keyboard.png) |
| Create — service unavailable | ![Create unavailable](./screenshots/buyer-create-unavailable.png) |
| Seller accept — ready | ![Seller accept](./screenshots/seller-accept.png) |
| Seller accept — rejected | ![Seller accept rejected](./screenshots/seller-accept-rejected.png) |
| Buyer fund — pending confirmation | ![Buyer fund pending](./screenshots/buyer-fund-pending.png) |
| Seller submit — delivery form | ![Seller submit](./screenshots/seller-submit.png) |
| Buyer approve — review submission | ![Buyer approve](./screenshots/buyer-approve.png) |
| Buyer refund — expired deadline, refund unlocked | ![Buyer refund expired](./screenshots/buyer-refund-expired.png) |
| Buyer dispute — form | ![Buyer dispute](./screenshots/buyer-dispute.png) |
| Buyer wait accept — wallet disconnected | ![Wallet disconnected](./screenshots/buyer-wait-accept-wallet-disconnected.png) |
| Buyer approved — payment released | ![Buyer approved](./screenshots/buyer-approved.png) |

Responsive page-level captures:

- [Mobile page, 390px](./screenshots/flow-page-mobile.png) — controls, device, screen map and state coverage stack cleanly.
- [Desktop page, 1280px](./screenshots/flow-page-desktop.png) — device and side reference sit side by side.

## Compatibility notes

- No existing contract, backend, SDK or protocol behavior changed.
- Existing routes, pages, statuses and tests are unchanged; `App.tsx` only adds one nav entry,
  one page section and the `/design/payment-pacts` path handler.
- New colors and layout are scoped under `.pact-*` class names in `PaymentPactFlows.css`, so
  `App.css` and `index.css` tokens and existing screens are not modified.
- Fixture types and the `PactActionResult` contract are new; future PACT-001/PACT-002 adapters
  must preserve them or update this document together with the unit fixtures.
