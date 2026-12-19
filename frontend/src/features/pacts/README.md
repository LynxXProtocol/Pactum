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

## Buyer acceptance and funding (PACT-093 / #501)

See [`buyerFunding/README.md`](./buyerFunding/README.md) for the buyer share-link
journey: terms review, canonical-intent consent, funding states, invariants and
rollback.
