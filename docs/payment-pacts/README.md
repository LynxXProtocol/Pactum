# Payment Pacts API Documentation

This directory contains deterministic, contract-validated API examples for the Pactum Payment Pacts HTTP boundary (`/api/v1/pacts`), covering both **Seller** and **Buyer** roles, authentication, idempotency, correlation IDs, and unified error responses.

## Files

- [`user-onboarding-and-disputes.md`](./user-onboarding-and-disputes.md) — Plain-language user onboarding and dispute guide.
- [`examples.md`](./examples.md) — Human-readable request/response and error examples with `curl` commands.
- [`examples.json`](./examples.json) — Machine-readable fixture bundle validated against the OpenAPI spec.
- [`verifier-integration.md`](./verifier-integration.md) — How a third party verifies a reputation claim: authenticated snapshot checks, proof-layer checks, nullifier scope, circuit/artifact provenance, and the replayable conformance vectors in [`fixtures/verifier-vectors.json`](./fixtures/verifier-vectors.json) (PACT-387).
- [`openapi.json`](./openapi.json) — Versioned OpenAPI `3.0.3` specification snapshot.
- [`reputation-interpretation.md`](./reputation-interpretation.md) — How to interpret qualifying completions, sample-size limits, abuse safeguards, uncertainty, and claims the data cannot support.
- [`pact-inbox.md`](./pact-inbox.md) — Paginated authenticated pact inbox (`GET /pacts`, `GET /api/pacts`): filters, stable cursor pagination, projection boundary, and as-of freshness metadata (PACT-077).
- [`structured-logging.md`](./structured-logging.md) — Privacy-safe structured logging, redaction contract, operation IDs, state changes, and failure classification (Issue #365).
- [`settlement-failure-recovery-matrix.md`](./settlement-failure-recovery-matrix.md) — Complete settlement failure and recovery matrix mapping every `SettlementErrorCode` to authorized actor, intervention tier (including provider and resolver escalation), safe action, expected effect, and five diagnostic fixtures in [`fixtures/settlement-failure-recovery-matrix.json`](./fixtures/settlement-failure-recovery-matrix.json) (PACT-050 / Issue #369).
- [`contributor-pr-template.md`](./contributor-pr-template.md) — Guide and representative frontend/backend/contract drafts for [`.github/pull_request_template.md`](../../.github/pull_request_template.md) (PACT-026 / Issue #366).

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

