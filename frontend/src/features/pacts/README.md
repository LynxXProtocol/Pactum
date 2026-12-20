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

| Method | Path                                                                                | Body / headers                                                                                 | Response                                                |
| ------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `GET`  | `/commitments/:pactId/proof-of-delivery`                                            | `X-Pactum-Address`                                                                             | `DeliverySubmission`, or `404` when empty               |
| `POST` | `/commitments/:pactId/proof-of-delivery/revisions`                                  | multipart `file`, `note`, `sellerAddress`; `X-Pactum-Address`, `X-Idempotency-Key`             | updated `DeliverySubmission`                            |
| `POST` | `/commitments/:pactId/proof-of-delivery/confirm`                                    | JSON `{ revisionId, sellerAddress, confirmed: true }`; `X-Pactum-Address`, `X-Idempotency-Key` | updated `DeliverySubmission` with `confirmationReceipt` |
| `GET`  | `/commitments/:pactId/proof-of-delivery/revisions/:revisionId/evidence/:evidenceId` | `X-Pactum-Address`                                                                             | authenticated binary body                               |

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
`useMoneyAction.ts`, `components/AppErrorNotice.tsx`, `components/MoneyActionNotice.tsx`,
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
| `rejected`          | The node refused it, or it was included and failed. Nothing moved.                             | Try again                         |
| `submit`, `confirm` | The send threw, the status lookup failed, or confirmation timed out. It may be on the network. | **Check transaction status** only |

The transaction hash and `maxTime` are computed before sending, so even a
send that throws can be looked up. Argument building and device-authority
checks are tagged `prepare` too. Checking the status (`reconcileMoneyAction`)
gives one of these results:

- `SUCCESS`: shown as "Confirmed: the transaction went through", with no
  second submission.
- `FAILED`: trying again is allowed. Only the network fee was charged.
- `NOT_FOUND` after `maxTime`: the transaction expired, so trying again is
  allowed. Expiry is judged by the node's `latestLedgerCloseTime`, not the
  browser clock. Without a ledger time, the browser clock must be 300 s past
  `maxTime`.
- `NOT_FOUND` before `maxTime`, or no expiry: still pending, and stays locked.
- `NOT_FOUND`, but the node's history no longer reaches back to `maxTime`
  (`unverifiable`): the user must check the agreement and confirm before
  trying again.
- The lookup itself failed: stays locked.

While an outcome is unknown, every money action on that surface is disabled.
That covers both buttons in the dispute panel, and every on-chain button in
the app that goes through `handleGenericSubmit`.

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
hash, plus the error text with secret keys, account addresses and long hex
redacted and capped at 300 characters.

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
- `moneyAction.test.ts`: stage tagging, every reconcile result, and the state
  machine's guards.
- `../../lib/sorobanTxHelpers.stages.test.ts`: the stage each failure point of
  `submitGenericSorobanTx` records.
- `../../lib/queryClient.test.ts`: transient reads retry, permanent ones and
  mutations do not.
- `DisputeRefundJourneyPanel.retry.test.tsx`: an unknown outcome blocks
  resubmission. A confirmed status settles the action without a resend, a
  pending one keeps the lock, a declined signature can be tried again, and
  raw error text is never shown. These tests fail against the previous panel.
- `components/FeatureErrorBoundary.test.tsx`: containment, reporting under the
  reference without the raw text, reset, and remote load versus render
  failures.
