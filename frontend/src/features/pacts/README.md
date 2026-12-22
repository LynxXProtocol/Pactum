# Funding prerequisite guidance (PACT-061 / #370)

New users need to know what must be true before they can fund a Payment Pact.
This feature adds a guide page in the dashboard at **Funding Prerequisites** and
a link to it from **Create Commitment**.

## What it explains

- **Supported network and asset.** Payment Pacts on Testnet launch accept
  `testnet` and the native XLM asset (`native` in the accepted policy
  allow-list). An issued Stellar asset (for example `USDC:ISSUER`) is supported
  only when the accepted policy allow-lists that exact `CODE:ISSUER` key.
- **Recipient readiness.** The recipient (seller) must be a valid Stellar public
  address (`G...`), different from the buyer wallet. The guide checks the
  recipient account on Stellar Testnet Horizon. An inactive account is reported
  as `missing`; an issued asset also needs a trustline on the recipient.
- **Testnet funding.** A new wallet or recipient can get free Testnet XLM from
  Stellar Friendbot. The guide uses the connected public address only and shows
  loading, success and error results.
- **Fiat cash-out.** The guide states that Pactum has no fiat cash-out or
  bank-withdrawal integration. Do not add fiat claims until a real supported
  integration exists.

## Public contract

`fundingPrerequisites.ts` holds the framework-free rules:

- `assessFundingPrerequisites(input)` returns per-check status
  (`pass`, `action_required`, `blocked`), `ready`, and `blockingReasons`.
- `checkRecipientReadiness(address, asset, options)` queries Horizon
  `/accounts/{address}` and returns `ready`, `missing`, or `missing_trustline`.
- `isSecretKey(value)` detects a Stellar secret seed. Secret keys are rejected
  before any network call and are never echoed in messages.
- `FIAT_CASH_OUT_NOTICE` is the single product statement about fiat cash-out.

Status is always shown with a symbol and a text label, never colour alone.

## Assumptions and compatibility

- The accepted policy asset allow-list is the same contract used by
  `packages/settlement` (`SettlementPolicy.supportedAssets`). The launch default
  is `['native']`, matching `packages/settlement/tests/fixtures.ts`.
- Recipient readiness reads Stellar Testnet Horizon. A Horizon outage shows an
  explicit error with retry; it is never treated as ready.
- This change is additive. No existing route, contract entry point or settlement
  API changes. The **Create Commitment** page adds a guidance callout only.

## Manual walkthrough

1. Open the dashboard and choose **Funding Prerequisites** in the sidebar (or
   the link on **Create Commitment**).
2. With no wallet connected, confirm the guide says the wallet is disconnected
   and offers **Connect Wallet**. No field asks for a secret key.
3. Connect a Stellar Testnet wallet. Confirm the buyer wallet check becomes
   **Ready** with the shortened public address.
4. Press **Fund wallet with Testnet XLM via Friendbot** and confirm the loading
   then success or error message appears.
5. Enter a valid recipient `G...` address and press **Check recipient
   readiness**. Confirm the loading state, then the active/inactive result.
   Confirm the summary becomes ready only when every check is Ready.
6. Confirm the **Fiat cash-out** section says it is not supported.
7. Resize to a narrow screen and confirm buttons stack and status text remains
   readable.

Screenshots from this walkthrough:

- `screenshots/funding-disconnected.png` — disconnected wallet state.
- `screenshots/funding-recipient-missing.png` — inactive recipient state on a narrow screen.
- `screenshots/funding-ready.png` — all prerequisites ready (public testnet addresses only).

## Checks

```bash
cd frontend
npm run test -- src/features/pacts
npm run build
```
# Seller proof of delivery and revisions (PACT-100 / #442)

Primary module: `frontend/src/features/pacts/`.

## User workflow

1. Connect a wallet. The panel is **wallet-disconnected** until a seller address is available.
2. The panel loads the current proof of delivery. Explicit **loading**, **empty**,
   **error** (retryable when the failure is temporary) and **stale** states are shown.
3. Select a file (max 25 MB; PDF, PNG, JPEG, WebP, text or ZIP). Upload shows a real
   percentage progress bar (`role="progressbar"`, `aria-valuenow`) and exposes
   retry with the same idempotency key.
4. A successful upload creates a **draft revision**. Revision history lists every
   revision newest first with its status (`draft`, `submitted`, `superseded`),
   note, file metadata and opaque evidence id.
5. Draft confirmation is explicit: the user selects a draft revision, opens the
   confirmation dialog, reads the "cannot be edited after confirmation" warning,
   then presses **Confirm and submit**. Success shows a confirmation receipt.
   Failure shows an error and lets the user retry.

## API contract (interface assumption — PACT-075/079/034)

The HTTP transport (`deliveryApi.ts`) assumes these backend endpoints:

| Method | Path | Body / headers | Response |
| --- | --- | --- | --- |
| `GET` | `/commitments/:pactId/proof-of-delivery` | `X-Pactum-Address` | `DeliverySubmission`, or `404` when empty |
| `POST` | `/commitments/:pactId/proof-of-delivery/revisions` | multipart `file`, `note`, `sellerAddress`; `X-Pactum-Address`, `X-Idempotency-Key` | updated `DeliverySubmission` |
| `POST` | `/commitments/:pactId/proof-of-delivery/confirm` | JSON `{ revisionId, sellerAddress, confirmed: true }`; `X-Pactum-Address`, `X-Idempotency-Key` | updated `DeliverySubmission` with `confirmationReceipt` |
| `GET` | `/commitments/:pactId/proof-of-delivery/revisions/:revisionId/evidence/:evidenceId` | `X-Pactum-Address` | authenticated binary body |

The server must authorize `X-Pactum-Address` as the pact seller on every call.
Error response bodies may include `{ "code": "STALE" }` to trigger the stale
refresh path; statuses map to `UNAUTHORIZED` (401), `FORBIDDEN` (403),
`NOT_FOUND` (404), `CONFLICT`/`STALE` (409/412), `VALIDATION` (400/413/422) and
`SERVER` (5xx). The legacy no-auth UI is unchanged; this module is additive.

If the backend endpoints are not deployed yet, `createFixtureTransport()` gives
a deterministic in-memory implementation that enforces the same contract for
local walkthroughs and tests.

## Private evidence rule

- Evidence metadata contains only `{ evidenceId, fileName, contentType, sizeBytes, sha256? }`.
- Any response containing `url`, `publicUrl`, `downloadUrl`, `shareUrl`, `href`
  or a URL-shaped `evidenceId` is rejected with `VALIDATION`.
- Bytes are read through the authenticated endpoint header. The only browser
  URL created is a short-lived local `URL.createObjectURL` blob in the current
  tab, which is revoked after 60 seconds and never stored or rendered as a link.

## Accessibility and responsive behavior

- Wallet-disconnected, loading, error, stale, empty, upload and confirmation
  states are text-visible and use `role="status"`/`role="alert"` or `dialog`
  with `aria-modal`.
- Progress uses a labelled `progressbar` with `aria-valuemin/max/now`.
- Layout uses wrapping flex rows and `repeat(auto-fit, minmax(min(240px, 100%), 1fr))`
  so the revision list collapses to one column on narrow screens.

## Tests

- `deliveryApi.test.ts` — validation, upload progress, private evidence guards, error mapping.
- `deliveryWorkflow.test.ts` — every state transition and fixture-driven recovery path.
- `SellerDeliveryPanel.test.tsx` — deterministic markup for all UI states.
- `SellerDeliveryPanel.interaction.test.tsx` — real DOM interaction tests in jsdom:
  loading/retry, file validation, upload progress, retry with the same idempotency
  key, explicit confirmation/cancel/receipt, confirmation retry, and private evidence
  opened through the authenticated transport with a local blob URL only.

# Session expiry and account-change recovery (PACT-106 / #448)

Primary module: `frontend/src/features/pacts/` (`sessionRecovery.ts`,
`sessionRecoveryApi.ts`, `sessionRecoveryFixtures.ts`, `SessionRecoveryPanel.tsx`).
It is wired into `frontend/src/App.tsx` as **Session & Drafts**
(`#nav-session`, `#page-session`) and into `WalletContext.disconnectWallet` for
logout private-data cleanup.

## User workflow

1. Connect a wallet. The panel states **Wallet disconnected** until an address is
   available and does not render draft controls.
2. Session states are explicit: `active`, `wallet_disconnected`, `session_missing`,
   `session_invalid`, `session_expired` and `account_changed`. The token payload is
   decoded only to read public claims (`primaryAddress`, `linkedAddresses`, `exp`);
   no private terms or signing material is read or stored.
3. **Safe local drafts** are stored per owner address in localStorage under
   `pactum.pact-draft.v1:<ADDRESS>:<pactId>`. The allowlist is pact ID, role, step,
   counterparty address, amount, asset and due date. Terms, evidence, signatures,
   tokens and keys are rejected before writing. Malformed or tampered records are
   ignored on read.
4. When the connected account changes, drafts owned by the previous account are
   hidden. Recovery requires explicit reauthentication; the previous account's
   drafts are not displayed for the new account.
5. Protected actions (resuming a draft, or callers using `runProtectedAction`)
   first require an active session. Expired/missing/invalid/changed sessions
   require explicit reauthentication before the server role check, then recheck
   role eligibility with the fresh token. Any failure (reauthentication cancelled,
   checker missing/throwing/malformed, role denied or changed) fails closed and the
   protected action is not run.
6. Logout clears private session keys (`pactum.private.*`, `pactum_auth_session`)
   from local and session storage. Owner-bound safe drafts remain on the device for
   their owner. `WalletContext.disconnectWallet` performs the same cleanup in
   addition to clearing wallet state.

## API contract (interface assumption — PACT-064 / PACT-098)

The HTTP role checker (`createHttpRoleEligibilityChecker`) assumes:

| Method | Path | Headers | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/pacts/:pactId/access` | `X-Actor-Address: <account>`, `Authorization: Bearer <fresh token>` | `{ "allowed": boolean, "role": "buyer" \| "seller" \| "resolver" \| null }` |

Status mapping: `401` → `UNAUTHORIZED`, `403` → `forbidden` role result,
`404` → `not_found` role result, other non-2xx → `SERVER`, network failure
→ `NETWORK`, malformed or unknown-role body → `INVALID_RESPONSE`. The caller maps
all errors to `role_check_failed` and fails closed. `sessionRecoveryFixtures.ts`
provides deterministic tokens, drafts, reauthentication and a fixture role checker
for tests and local walkthroughs.

## Validation and accessibility

- Wallet-disconnected, loading, empty, error, busy, expired, invalid, account-change,
  denied and role-check-failure states use visible text plus `role="status"` /
  `role="alert"` and `aria-live`.
- Layout uses wrapping flex rows and `repeat(auto-fit, minmax(min(200px, 100%), 1fr))`
  grids with `minWidth: 0` / `overflowWrap: anywhere` so narrow screens remain
  usable.
- Tests: `sessionRecovery.test.ts`, `sessionRecoveryApi.test.ts`,
  `SessionRecoveryPanel.test.tsx`, `SessionRecoveryPanel.interaction.test.tsx`
  (jsdom interaction coverage for save/resume/reauth/role change/logout/account
  change).
- Responsive walkthrough screenshots: `docs/design/screenshots/session-recovery-desktop.png`
  and `docs/design/screenshots/session-recovery-mobile.png`.
# Private payment receipt and export (PACT-102 / #444)

Primary module: `frontend/src/features/pacts/` (`receiptTypes.ts`,
`receiptValidation.ts`, `receiptFormat.ts`, `receiptExport.ts`, `receiptApi.ts`,
`receiptWorkflow.ts`, `receiptFixtures.ts`, `ReceiptPanel.tsx`). The host app
mounts it on the **Receipt & Export** page. No remote-only receipt logic was
added; the dashboard and wizard remotes do not own payment receipt state.

## User workflow

1. Connect a buyer or seller wallet. Until a wallet address is available the
   panel is **wallet-disconnected** and never fetches.
2. Explicit **loading**, **empty** (no receipt yet), **error** (retryable when
   temporary) and **stale** states are shown.
3. The ready state renders:
   - gross amount, protocol & network fee, seller payout and (when applicable)
     buyer refund, formatted from base units without floating point;
   - the outcome label and description. `Completed` appears only when the
     outcome is `paid`, `late_paid` or `split_resolved` **and** a confirmed
     public explorer reference exists. Submitted, refunded, cancelled, disputed
     or unconfirmed receipts are labelled not completed;
   - the Stellar Expert link derived from a validated 64-hex transaction hash
     and network (no link for custom networks), or an explicit "no public
     transaction reference yet" message.
4. **Export JSON** and **Export CSV** download a record containing only the
   validated receipt fields and a privacy declaration. Export is disabled while
   the receipt is stale or an export is in progress; failures show an alert with
   a retry action for the same format.

## API contract (interface assumption — PACT-082)

| Method | Path | Headers | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/pacts/:pactId/receipt` | `X-Actor-Address` | `receipt-082.v1` `PaymentReceipt`, or `404` when no receipt exists yet |

Error statuses map to `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND`
(404), `CONFLICT`/`STALE` (409/412), `VALIDATION` (400/422) and `SERVER` (5xx).
`receiptFixtures.ts` provides a deterministic in-memory transport for local
walkthroughs and tests until the backend route is deployed.

### PACT-067 explorer reference assumption

The receipt carries a public `explorerRef: { transactionHash, ledger? } | null`.
Transaction hashes must be 64 lowercase hex characters. Explorer URLs are
derived client-side; they are never stored in the receipt or exported from an
untrusted URL field.

## Private data rule

`assertPrivateReceipt()` rejects any response that contains evidence, terms,
public/shared URL fields (`url`, `publicUrl`, `downloadUrl`, `shareUrl`, `href`,
`path`), signature/XDR fields, seed material (`S...` strkey pattern) or
URL-shaped string values. Only known receipt fields are copied into state, and
exports rebuild the document from the validated receipt, so unknown or future
server fields never leak into UI state or downloaded files.

## Accessibility and responsive behavior

- All states are text-visible and use `role="status"` / `role="alert"` with
  `aria-live`; loading sets `aria-busy`.
- Buttons are native buttons with explicit disabled states; the export failure
  alert exposes a retry action.
- Layout uses wrapping flex rows and
  `repeat(auto-fit, minmax(min(220px, 100%), 1fr))` for amounts so cards collapse
  to one column on narrow screens.

## Tests

- `receiptValidation.test.ts` — private-data rejection, version/identity/amount
  conservation validation and fixture coverage.
- `receiptExport.test.ts` — JSON/CSV content, no misleading completed labels,
  private-data refusal, filename safety and download success/failure.
- `receiptWorkflow.test.ts` — every state transition, stale refresh and export
  recovery path.
- `receiptApi.test.ts` — HTTP mapping, 404 empty state, private-response
  rejection and error codes.
- `ReceiptPanel.test.tsx` — deterministic markup for all UI states.
- `ReceiptPanel.interaction.test.tsx` — real DOM interaction tests: wallet
  connect, retry, export success/failure retry, stale refresh, empty state and
  public-only explorer link.
# Seller profile and sample-size presentation (PACT-123 / #455)

Primary module: `frontend/src/features/pacts/` (`SellerProfilePanel.tsx`,
`sellerProfileApi.ts`, `sellerProfilePresentation.ts`, `sellerProfileWorkflow.ts`,
`sellerProfileFixtures.ts`, `sellerProfileTypes.ts`).

## User workflow

1. Open **Lookup & Profile -> Seller Profile** (`#nav-seller-profile`,
   `#page-seller-profile`) or deep-link to `/seller/:address`. Enter a public seller
   address and submit, or use the connected-wallet fallback when no explicit lookup
   is set.
2. Explicit **wallet-disconnected**, **loading**, **empty**, **error** (retryable when
   temporary), **stale** and **refresh-failure** states are rendered. A failed refresh
   keeps the last loaded profile visible with Retry refresh / Dismiss actions.
3. Verified paid-history counts come only from the allowlisted PACT-005 summary
   (`GET /reputation/:address/paid-history`). The panel shows sample-size eligibility,
   threshold progress, repeated-client cap exclusions, uncounted categories
   (refunded / disputed / cancelled), uncertainty, limitations, aggregate diagnostics
   and freshness.
4. Additive PACT-119 projection fields (`projectionVersion: 'pact-119.v1'`,
   `uncertainty`, `projectedAt`, `digest`, `stale`) are accepted when present. When a
   bare PACT-005 summary is returned the documented PACT-119 uncertainty envelope is
   derived client-side and labelled as derived. Incomplete or inconsistent projections
   are rejected with `VALIDATION`.
5. Legacy counters from `GET /reputation/:address` load separately and render in an
   amber dashed **Legacy / self-attested reputation** section labelled "Not verified
   payment history". They are never added to verified counts, and a legacy endpoint
   failure never blocks the verified profile.

The dashboard remote renders the same host-exposed module via
`host/SellerProfilePanel` so both surfaces share one parser, privacy guard and
workflow. Full contract, state, privacy, responsive and screenshot details live in
[`docs/design/seller-profile-presentation.md`](../../../../docs/design/seller-profile-presentation.md).

## Tests

- `sellerProfileApi.test.ts` — response parsing, PACT-119 derivation/projection
  validation, privacy-field rejection, legacy dual-shape parsing, HTTP error mapping.
- `sellerProfileWorkflow.test.ts` — reducer phases, refresh failure retention, fixture
  transport scenarios (including stale projections and address matching).
- `SellerProfilePanel.test.tsx` — deterministic SSR markup for every state plus the
  threshold/cap/freshness/limitations view-model derivation, legacy separation,
  accessibility labels and privacy notes.
- `SellerProfilePanel.interaction.test.tsx` — jsdom interaction tests: wallet
  disconnect/connect, loading, retry, refresh failure, stale, empty, legacy failure,
  and no fetch before an address exists.

## Buyer acceptance and funding (PACT-093 / #501)

See [`buyerFunding/README.md`](./buyerFunding/README.md) for the buyer share-link
journey: terms review, canonical-intent consent, funding states, invariants and
rollback.

# Application error and retry boundaries (PACT-111 / #453)

Primary module: `frontend/src/features/pacts/` (`appErrors.ts`, `moneyAction.ts`,
`moneyActionStore.ts`, `useMoneyAction.ts`, `components/AppErrorNotice.tsx`,
`components/MoneyActionNotice.tsx`, `components/UnsettledMoneyActions.tsx`,
`components/FeatureErrorBoundary.tsx`).

## Two kinds of failure

| Kind         | Examples                                                            | May it be repeated?                                                                                                            |
| ------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Read         | agreement lists, seller profile, proof of delivery, a remote module | Yes. Transient failures (RPC, unavailable) retry automatically, at most twice, after 1 s and then 2 s. "Try again" is offered. |
| Money action | attest, raise dispute, resolve dispute, initialise registry         | Never automatically. The answer depends on how far the transaction got.                                                        |

`submitGenericSorobanTx` records the stage on the error it throws. It tags
the original error object without wrapping it, so existing `instanceof` and
message checks keep working.

| Stage               | Meaning                                                                                        | Offered next                      |
| ------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------- |
| `prepare`, `sign`   | Never left the browser (simulation, readiness, intent check, declined or failed signature)     | Try again                         |
| `rejected`          | The node refused it for a reason a resend cannot cause, or it was included and failed.         | Try again                         |
| `submit`, `confirm` | The send threw, the status lookup failed, or confirmation timed out. It may be on the network. | **Check transaction status** only |

The RPC pool can resend the same envelope to a backup node after an earlier
node accepted it but answered with a retryable failure. A resend of an
included transaction is refused with `txBadSeq` or `txTooLate`, so those
refusals (and any unreadable one) stay at `submit` and are reconciled, not
offered as safe to retry.

The transaction hash and `maxTime` are computed before sending, so even a
send that throws can be looked up. So is `submittedLedger`, the node's latest
ledger just before sending: the transaction can only land after it. Argument
building, device-authority and wallet-session checks are tagged `prepare`
too. Checking the status (`reconcileMoneyAction`) uses only the node's own
evidence, never the browser clock, and gives one of these results:

- `SUCCESS`: shown as "Confirmed: the transaction went through", with no
  second submission.
- `FAILED`: trying again is allowed. Only the network fee was charged.
- `NOT_FOUND`, with the node's `latestLedgerCloseTime` past `maxTime` and its
  `oldestLedger` at or before `submittedLedger`: the transaction expired and
  the node holds every ledger it could have landed in, so trying again is
  allowed.
- `NOT_FOUND` before `maxTime`, or no expiry: still pending, and stays locked.
- `NOT_FOUND` with no ledger time, no `submittedLedger`, or history that
  starts after it (`unverifiable`): the user must check the agreement and
  confirm before trying again.
- The lookup itself failed: stays locked.

## One lock for the whole app

Money-action state lives in `moneyActionStore`, not in the component that
started the action. Each action has a scope (`app:on-chain`,
`pact:<id>:dispute`, `pact:<id>:resolve`), and components with the same
scope share one state. While any action is in flight or has an unknown
outcome, every money action in the app is disabled: the dispute panels and
every on-chain button that goes through `handleGenericSubmit`.

The lock outlives the component. Leaving a panel (for example going Home)
keeps it, and coming back shows the same notice. Actions are saved in
`sessionStorage` from the moment they start, not only once they fail, so
reloading the tab while one is being signed or sent restores it as an
unknown outcome. Just before sending, the helper records the signed
transaction's hash, expiry and ledger (`recordMoneyActionSubmission`), so an
action reloaded after sending is looked up by hash. Only one reloaded before
it was sent has no hash; then the user checks the agreement before trying
again. While the panel that started one is not on screen
(unmounted, or mounted on a hidden page with `visible={false}`),
`UnsettledMoneyActions` at the top of the app shows it, with its status
check.

The lock is global rather than per wallet or per agreement. At worst it asks
for a status check that was not strictly needed; it never allows a second
payment.

## Resolutions are final only when the agreement says so

A successful `resolve_dispute` may record only one arbitrator's vote: on a
committee-routed pact the agreement stays `Disputed` until enough votes are
in. So after a resolution is applied, whether directly or confirmed by a
status check, the panel reads the agreement's status
(`readCommitmentStatus`, injected by the host). The host reads it from the
contract with a read-only `get_commitment` simulation
(`fetchCommitmentStatusFromRpc`), because the backend's commitment record
admits only the buyer and the seller, not the resolver. The read has a
10-second limit, after which finality is treated as unknown and the resolver
controls are freed.

The allocation is shown as settled only once the agreement has left
`Disputed`. Until then the panel says the resolution is recorded but not
final, keeps the resolver controls, and offers "Check agreement status".
Once final, the actual-money status follows the agreement's own outcome,
which a committee may decide differently from this resolver's vote, and the
allocation is labelled as the split requested here, because
`resolve_dispute` records only the outcome.
The submission is never repeated to reach any of these states.

If a caller supplies no lookup, or there is no hash, the notice asks the user
to check the agreement's activity. It re-enables trying again only after they
confirm the action is not there.

## Messages and support references

`classifyAppError` maps any error to one of `rpc`, `provider`, `unavailable`,
`contract`, `validation` or `unknown`. From that it builds a title, a message
and a next step. The user never sees the raw error text, which can hold
agreement terms.

Each failure gets a support reference such as `PCT-7K2Q-9XMD`, drawn from a
Crockford base32 alphabet with no I, L, O or U. Reporters registered through
`lib/errorReporting` receive that reference together with
`toSupportDiagnostic`: the category, operation, stage and public transaction
hash, plus the error's class name, HTTP status and code when those are plain
identifiers. The error's message is never included, because ordinary text in
it can carry agreement terms.

## Containment

`FeatureErrorBoundary` wraps the proof-of-delivery, seller-profile and
dispute panels in `App.tsx`, so a crash in one of them leaves active
agreements and the rest of the app working. `RemoteErrorBoundary` uses the
same notice, and tells an unreachable remote apart from one that crashed
while rendering.

## Interface assumptions

- `lookupTransaction` is injected by the host (`lookupSorobanTransaction`),
  because this feature folder must not import wallet or Soroban modules
  (`demoIsolation.test.ts`).
- The remotes keep their own submission code. They are contained by
  `RemoteErrorBoundary`, and their reads use the shared `host/queryClient`
  retry policy. The wizard's `create_commitment` send-and-poll loop is not yet
  guarded by reconciliation. That is left as a follow-up, because sharing
  these modules with a remote means changing the federation `exposes` list.

## Tests

- `appErrors.test.ts`: categories, recovery per kind and stage, references,
  redaction, and the read retry policy.
- `moneyAction.test.ts`: stage tagging, every reconcile result (including
  that the browser clock is never used and that history must reach back to
  the sending ledger), and the state machine's guards.
- `../../lib/sorobanTxHelpers.stages.test.ts`: the stage each failure point of
  `submitGenericSorobanTx` records, the sending ledger, and resend refusals
  kept unknown.
- `../../lib/queryClient.test.ts`: transient reads retry, permanent ones and
  mutations do not.
- `DisputeRefundJourneyPanel.retry.test.tsx`: an unknown outcome blocks
  resubmission. A confirmed status settles the action without a resend, a
  pending one keeps the lock, a declined signature can be tried again, and
  raw error text is never shown. The lock reaches the app's own actions,
  survives leaving the panel and a reload, can be checked from outside the
  panel, and a confirmed resolution shows its allocation.
- `components/FeatureErrorBoundary.test.tsx`: containment, reporting under the
  reference without the raw text, reset, and remote load versus render
  failures.
