# Payment Pacts endpoints

**Policy version:** `payment-pacts.api.v1`

This page lists the exact HTTP endpoints that carry Payment Pacts data in this tree.
Every entry is mounted in [`backend/src/index.ts`](../../backend/src/index.ts) and
implemented by the cited handler. The machine-readable copy is
[`fixtures/compatibility-contract.json`](fixtures/compatibility-contract.json).

All endpoints also go through the application rate limiter and can return
`429 Too Many Requests` with `Retry-After` and `X-RateLimit-*` headers
([`backend/src/middleware/rateLimiter.ts`](../../backend/src/middleware/rateLimiter.ts)).
That global status is recorded as `rateLimitStatus: 429` in the fixture and is not
repeated in each row.

## 1. Core payment-pact endpoints

| #   | Method | Canonical path                        | Aliases                                                            | Version status         | Success | Error statuses                    | Purpose                                                                                                                                  | Handler                                   |
| --- | ------ | ------------------------------------- | ------------------------------------------------------------------ | ---------------------- | ------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 1   | `POST` | `/commitments`                        | —                                                                  | legacy-compatible      | `201`   | `400`, `429`, `500`               | Create an off-chain commitment record (optimistic ID; on-chain creation happens through the SDK/contract).                               | `backend/src/routes/commitments.ts:140`   |
| 2   | `GET`  | `/commitments`                        | —                                                                  | legacy-compatible read | `200`   | `400`, `429`, `503`               | Keyset-paginated list with `issuer`, `counterparty`, `status`, `template`, `cursor`, `limit` filters.                                    | `backend/src/routes/commitments.ts:223`   |
| 3   | `GET`  | `/commitments/:id`                    | —                                                                  | legacy-compatible read | `200`   | `400`, `429`, `500`               | Read one commitment in the legacy `Commitment` shape.                                                                                    | `backend/src/routes/commitments.ts:178`   |
| 4   | `POST` | `/commitments/encrypted`              | —                                                                  | legacy-compatible      | `201`   | `400`, `429`, `503`               | Store an opaque AES-GCM encrypted terms blob.                                                                                            | `backend/src/routes/commitments.ts:339`   |
| 5   | `GET`  | `/commitments/:id/encrypted`          | —                                                                  | legacy-compatible read | `200`   | `400`, `429`, `503`               | Read the encrypted blob; decryption is client-side only.                                                                                 | `backend/src/routes/commitments.ts:387`   |
| 6   | `GET`  | `/commitments/export/:address`        | —                                                                  | legacy-compatible read | `200`   | `400`, `429`, `500`, `503`        | Export commitment history as CSV (default) or PDF via `?format=csv\|pdf`. Mounted before `/:id`.                                         | `backend/src/routes/export.ts:62`         |
| 7   | `GET`  | `/reputation/:address`                | `/api/reputation/:address`                                         | legacy read            | `200`   | `400`, `429`, `404`, `503`        | Legacy reputation snapshot (`trustScore`, counters, `fulfillmentRate`).                                                                  | `backend/src/routes/reputation.ts:137`    |
| 8   | `GET`  | `/reputation/:address/trust-score`    | `/api/reputation/:address/trust-score`                             | legacy read            | `200`   | `400`, `429`, `404`, `500`, `503` | On-chain legacy 0–100 trust score; `503` with `archived: true` when the entry needs restore.                                             | `backend/src/routes/reputation.ts:94`     |
| 9   | `GET`  | `/reputation/:address/history`        | `/api/reputation/:address/history`                                 | legacy read            | `200`   | `429`, `500`                      | Daily reputation snapshots; `?days=` is clamped to 1–365, default 30.                                                                    | `backend/src/routes/reputation.ts:160`    |
| 10  | `POST` | `/reputation/export/certificate`      | `/api/reputation/export/certificate`                               | pact-088.v1            | `200`   | `400`, `401`, `403`, `429`, `500` | Issue a KMS-signed reputation certificate from verified sources (on-chain trust score + PACT-005 paid-history). Requires authentication. | `backend/src/routes/reputation.ts:47`     |
| 11  | `POST` | `/reputation/encrypted/submit`        | `/api/reputation/encrypted/submit`                                 | legacy                 | `200`   | `400`, `429`, `500`               | Verify a range proof and accumulate an encrypted outcome.                                                                                | `backend/src/routes/he_reputation.ts:69`  |
| 12  | `GET`  | `/reputation/encrypted/:address`      | `/api/reputation/encrypted/:address`                               | legacy read            | `200`   | `400`, `429`, `500`               | Read the decrypted aggregate score for an address.                                                                                       | `backend/src/routes/he_reputation.ts:122` |
| 13  | `GET`  | `/api/v1/proofs/trust-score/:address` | `/proofs/trust-score/:address`, `/api/proofs/trust-score/:address` | `v1`                   | `200`   | `400`, `429`, `500`               | Zero-trust state proof; optional `ledgerSeq` must be a uint32 positive integer.                                                          | `backend/src/routes/proofs.ts:13`         |
| 14  | `GET`  | `/api/v1/proofs/batch`                | `/proofs/batch`, `/api/proofs/batch`                               | `v1`                   | `200`   | `404`, `429`                      | Return the latest flushed aggregated batch proof.                                                                                        | `backend/src/routes/proofs.ts:59`         |
| 15  | `POST` | `/api/v1/proofs/batch`                | `/proofs/batch`, `/api/proofs/batch`                               | `v1`                   | `200`   | `400`, `429`, `500`               | Generate a batched proof for `{addresses?, ledgerSeq?}`.                                                                                 | `backend/src/routes/proofs.ts:73`         |
| 16 | `GET` | `/api/v1/pacts/:pactId/deliveries` | — | `v1` | `200` | `400`, `401`, `403`, `404`, `500` | Buyer or seller reads every delivery revision (oldest first) with its linked evidence metadata, previous-revision reference, approvals and approval state. | `backend/src/routes/payments.ts:119` |
| 17 | `POST` | `/api/v1/pacts/:pactId/deliveries` | — | `v1` | `201`, `200` (idempotent replay) | `400`, `401`, `403`, `404`, `409`, `422`, `500`, `503` | Seller records the next immutable delivery revision of a funded, active pact, linking uploaded evidence by id. Requires `Idempotency-Key`. | `backend/src/routes/payments.ts:142` |
| 18 | `POST` | `/api/v1/pacts/:pactId/deliveries/:revision/approve` | — | `v1` | `200` | `400`, `401`, `403`, `404`, `409`, `422`, `500` | Buyer approves the latest revision bound to its exact `contentDigest`. | `backend/src/routes/payments.ts:178` |

### Route details that clients depend on

- `GET /commitments` filter `status` accepts `pending`, `active`, `completed`,
  `disputed`; the response maps rows to legacy `Pending`, `Fulfilled`, `Late`,
  `Breached`, `Disputed` (see [`status-mapping.md`](status-mapping.md)).
- `GET /commitments` response keys: `items`, `next_cursor`, `limit`, `has_more`,
  `filter`. `next_cursor` is `null` on the last page. Malformed cursors return `400`.
- `GET /proofs/...` and `/api/proofs/...` are exact aliases of `/api/v1/proofs/...`
  and must keep returning the same body and status codes for the same inputs.
- `POST /reputation/export/certificate`, `POST /commitments` and
  `POST /commitments/encrypted` are write endpoints; clients should use the strict
  rate limits and handle `429` with `Retry-After`.
- Delivery routes (16–18) require a bearer session when sessions are configured. The session must control the seller for submission or buyer for approval. A supplied `X-Actor-Address` must belong to the session.
- `GET /ready` and `GET /health` are system probes and are covered by
  `docs/api-reference.md` / the OpenAPI document, not by this Payment Pacts list.

## 2. Endpoints that are not mounted

These files are placeholders and must not be documented or treated as live
endpoints:

- `backend/src/routes/attest.ts` contains only `// POST /commitments/:id/attest`.
- `backend/src/routes/dispute.ts` contains only `// POST /commitments/:id/dispute`.

No authentication, signature or settlement mutation is exposed by these files.
On-chain `attest` and `dispute` are invoked through `@pactum/sdk` and the contract.

## 3. Payment domain commands not yet on HTTP

PACT-079 (delivery API commands) is not complete in this tree. The public domain
surface is [`@pactum/settlement`](../../packages/settlement/README.md):

- `DeliveryLedger.submitDelivery`, `approveDelivery`, `getSettlementApprovalState`,
  `assertSettlementApproved`, `getRevisions`, `getApprovals`;
- `DeadlineEscalation.assess`, `open`, `withdraw`, `getOpenEscalation`,
  `getEscalations`.

Future HTTP routes for these commands must be additive under `/api/v1/...`, must
preserve the `SettlementError` codes and HTTP statuses in
[`status-mapping.md`](status-mapping.md), and must update this file and the fixture
in the same pull request. They must not reuse the legacy `/commitments/:id` shape for
payment state.

## 4. Source-of-truth check

The endpoint list above matches these mounts in `backend/src/index.ts`:

```text
/commitments                  -> routes/commitments.ts
/commitments/export           -> routes/export.ts      (mounted before /commitments)
/reputation                   -> routes/he_reputation.ts, then routes/reputation.ts
/api/reputation               -> same two routers
/proofs, /api/proofs,
/api/v1/proofs                -> routes/proofs.ts
```

To verify the fixture still matches the mounted paths:

```bash
node -e "const c=require('./docs/payment-pacts/fixtures/compatibility-contract.json'); for (const e of c.endpoints) console.log(e.method.padEnd(4), e.path, e.aliases.length?('aliases='+e.aliases.join(',')):'');"
```
