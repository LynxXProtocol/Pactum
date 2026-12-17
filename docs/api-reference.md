# Pactum Trust Layer — API Reference

The live OpenAPI 3.0.3 specification is served by the backend at `/api-docs` (Swagger UI) and `/api-docs/json` (raw JSON).

## Payment Pacts API (`/api/v1/pacts`)

Generated, contract-validated request/response and error examples for both **Seller** and **Buyer** roles live in [`docs/payment-pacts/`](./payment-pacts/README.md):

- [Payment Pacts API Overview](./payment-pacts/README.md)
- [Generated Request, Response & Error Examples](./payment-pacts/examples.md)
- [Machine-Readable Example Fixtures](./payment-pacts/examples.json)
- [OpenAPI 3.0.3 Snapshot](./payment-pacts/openapi.json)

## Cross-Cutting Conventions

- **Authentication:** Mutating Payment Pacts endpoints require `X-Actor-Address` set to the acting party's Stellar public key (`G...`). Missing authentication returns `401 UNAUTHORIZED`; wrong-role callers receive `403 SELLER_ROLE_REQUIRED` or `403 BUYER_ROLE_REQUIRED`.
- **Idempotency:** `POST /api/v1/pacts/:pactId/deliveries` requires an `Idempotency-Key` header (or `idempotencyKey` body field). Replaying the same key and payload returns `200 OK` with `"duplicate": true`; reusing a key for a different payload returns `409 IDEMPOTENCY_KEY_REUSED`.
- **Correlation IDs:** Every HTTP response includes `X-Correlation-Id` (echoing a valid incoming `X-Correlation-Id` / `X-Request-Id` or generating a UUIDv4) and propagates it through logs, background jobs, and transaction attempts.
- **Unified Errors:** All errors follow `{ "error": { "code", "message", "status", "correlationId", "details"? } }`. Private agreement terms, secret keys, and stack traces are never exposed.
