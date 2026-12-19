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
