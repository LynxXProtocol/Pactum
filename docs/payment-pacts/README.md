# Payment Pacts API Documentation

This directory contains deterministic, contract-validated API examples for the Pactum Payment Pacts HTTP boundary (`/api/v1/pacts`), covering both **Seller** and **Buyer** roles, authentication, idempotency, correlation IDs, and unified error responses.

## Files

- [`examples.md`](./examples.md) — Human-readable request/response and error examples with `curl` commands.
- [`examples.json`](./examples.json) — Machine-readable fixture bundle validated against the OpenAPI spec.
- [`openapi.json`](./openapi.json) — Versioned OpenAPI `3.0.3` specification snapshot.
- [`pact-inbox.md`](./pact-inbox.md) — Paginated authenticated pact inbox (`GET /pacts`, `GET /api/pacts`): filters, stable cursor pagination, projection boundary, and as-of freshness metadata (PACT-077).
- [`wallet-support-and-recovery-matrix.md`](./wallet-support-and-recovery-matrix.md) — Verified wallet provider capabilities, browser/device support, fallbacks, and recovery limitations (`#372`).
- [`release-evidence-and-handover.md`](./release-evidence-and-handover.md) — Reviewed artifacts index, pinned deployment versions, remaining pre-mainnet gaps, and contributor handover (`#390`).

## Authentication & Roles

- Every mutating endpoint requires `X-Actor-Address` set to the caller's Stellar public key (`G...`).
- **Seller** (`pact.seller`) is authorized to submit delivery revisions (`POST /api/v1/pacts/:pactId/deliveries`).
- **Buyer** (`pact.buyer`) is authorized to approve revisions (`POST /api/v1/pacts/:pactId/deliveries/:revision/approve`) and open/withdraw deadline escalations (`POST /api/v1/pacts/:pactId/escalation*`).
- Missing authentication fails closed with `401 UNAUTHORIZED`; calling with the wrong role fails closed with `403 SELLER_ROLE_REQUIRED` or `403 BUYER_ROLE_REQUIRED`.

## Idempotency & Concurrency

- `POST /api/v1/pacts/:pactId/deliveries` requires an `Idempotency-Key` header (or `idempotencyKey` body field).
- Replaying the same `Idempotency-Key` with the exact same payload returns `200 OK` with `"duplicate": true` and the original revision.
- Reusing an `Idempotency-Key` with a different payload is rejected with `409 IDEMPOTENCY_KEY_REUSED`.
- `expectedRevision` enforces optimistic concurrency (`409 REVISION_CONFLICT` with `currentRevision` and `nextRevision` on mismatch).

## Correlation IDs & Unified Errors

- Every response includes `X-Correlation-Id` (echoing a valid incoming `X-Correlation-Id` / `X-Request-Id` or generating a UUIDv4).
- All errors use the unified envelope `{ "error": { "code", "message", "status", "correlationId", "details"? } }` without exposing private agreement terms or secret keys.

## Regenerate & Verify Locally

```bash
npm --prefix packages/settlement run build
npm --prefix backend run docs:generate-examples
node backend/dist/openapi/generatePaymentExamples.js --check
```

