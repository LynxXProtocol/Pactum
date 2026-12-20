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
