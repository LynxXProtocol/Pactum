# Pactum Integration Guide

## Payment Pacts HTTP Integration

For reproducible Buyer and Seller integration against the Payment Pacts API (`/api/v1/pacts`), follow the contract-validated examples in [`docs/payment-pacts/examples.md`](./payment-pacts/examples.md):

1. **Seller flow:** Send `POST /api/v1/pacts/:pactId/deliveries` with `X-Actor-Address: <seller>`, a unique `Idempotency-Key`, and `expectedRevision`. Store the returned `revision.contentDigest`.
2. **Buyer approval flow:** Send `POST /api/v1/pacts/:pactId/deliveries/:revision/approve` with `X-Actor-Address: <buyer>` and the exact `contentDigest` of the latest revision.
3. **Deadline escalation flow:** Poll `GET /api/v1/pacts/:pactId/escalation` to inspect `eligibility`, then `POST /api/v1/pacts/:pactId/escalation` (or `/withdraw`) as the Buyer once `dueAt + graceSeconds` has elapsed.
4. **Error handling & tracing:** Read `error.code`, `error.message`, and `error.correlationId` (also in `X-Correlation-Id`) on any `4xx`/`5xx` response.

## On-Chain & SDK Integration

See [`sdk/js/README.md`](../sdk/js/README.md) for `@pactum/sdk` usage and [`docs/contract-reference.md`](./contract-reference.md) for Soroban contract methods.
