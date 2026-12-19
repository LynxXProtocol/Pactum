# Correlation-aware support lookup

**Issue:** #374 (PACT-027)
**Policy version:** `payment-pacts.api.v1`

Users can report a failed action with a safe support reference. The reference
links an intent to its transaction status without exposing pact IDs, parties,
amounts, terms, evidence or provider diagnostics.

## Endpoints

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/support/:supportId` | Public | Safe status view. Contains no private pact data. |
| `GET` | `/api/v1/support/:supportId/diagnostics` | Operator | Detailed correlation and transaction diagnostics. |

All responses carry `X-Correlation-ID`. Existing routes keep their current paths,
status codes and bodies; they now also receive the correlation header and log field.

### Public lookup example

```http
GET /api/v1/support/sup_0123456789abcdef0123456789abcdef HTTP/1.1
X-Correlation-ID: client-correlation-0001
```

```json
{
  "apiVersion": "v1",
  "supportId": "sup_0123456789abcdef0123456789abcdef",
  "status": "needs_retry",
  "transactionStatus": "failed",
  "failureCategory": "network",
  "retryable": true,
  "safeMessage": "The network request failed. You can retry the action.",
  "createdAt": "2026-12-17T00:00:00.000Z",
  "updatedAt": "2026-12-17T00:00:00.000Z"
}
```

The public response never contains `correlationId`, `actor`, `pactId`, `action`,
`intentKey`, `fingerprint`, `transactionRef`, provider status, error codes or raw
error messages. A malformed ID returns `400 INVALID_SUPPORT_ID`. A valid-looking
unknown ID returns `404 SUPPORT_NOT_FOUND`; it cannot be used to probe ids.

### Operator diagnostics

Set `SUPPORT_OPERATOR_TOKEN` to a long random value in the backend environment.
Never commit a real token. When the variable is unset, the diagnostics route fails
closed with `503 OPERATOR_AUTH_NOT_CONFIGURED`.

```http
GET /api/v1/support/sup_0123456789abcdef0123456789abcdef/diagnostics HTTP/1.1
Authorization: Bearer <SUPPORT_OPERATOR_TOKEN>
```

```json
{
  "apiVersion": "v1",
  "supportId": "sup_0123456789abcdef0123456789abcdef",
  "correlationId": "corr-fixture-0001",
  "intent": {
    "status": "unsigned",
    "actor": "GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG",
    "pactId": "pact-fixture-0001",
    "action": "submit_delivery",
    "intentKey": "delivery-attempt-1",
    "fingerprint": "e1ddaeb5dd72dbbfd7af094745f58b7679ebc6fe87ff4bfdfd3b5cae2c81341c",
    "createdAt": "2026-12-17T00:00:00.000Z"
  },
  "transaction": {
    "status": "failed",
    "transactionRef": null,
    "failureCategory": "network",
    "retryable": true,
    "attempts": 1,
    "diagnostic": {
      "providerStatus": 503,
      "errorCode": "RPC_TIMEOUT",
      "errorMessage": "provider-private-detail"
    },
    "updatedAt": "2026-12-17T00:00:00.000Z"
  },
  "createdAt": "2026-12-17T00:00:00.000Z",
  "updatedAt": "2026-12-17T00:00:00.000Z"
}
```

Missing or wrong credentials return `401 OPERATOR_AUTH_REQUIRED` with
`WWW-Authenticate: Bearer`. The token is compared in constant time and is never
logged. Diagnostics contain private IDs and provider messages; they must not be
pasted into public issues or logs.

## Creating a support reference

Payment command handlers create a reference through `SupportLookupService` in
`backend/src/payments/supportLookup.ts`:

```ts
const { supportId, correlationId, duplicate } = service.createReference({
  actor: buyerAddress,
  pactId: 'pact-fixture-0001',
  action: 'submit_delivery',
  intentKey: 'delivery-attempt-1',
  fingerprint: requestFingerprint,
  correlationId: getCorrelationId(req),
});

service.recordTransactionOutcome(supportId, {
  status: 'failed',
  failureCategory: 'network',
  retryable: true,
  diagnostic: {
    providerStatus: 503,
    errorCode: 'RPC_TIMEOUT',
    errorMessage: 'provider response summary',
  },
});
```

Rules:

- A support ID is `sup_<32 lowercase hex>` from `crypto.randomBytes(16)`. It is not
  derived from any pact field, so it cannot enumerate private pacts.
- Intent scope is `(actor, pactId, action, intentKey)`. Replaying the same scope and
  fingerprint returns the same support ID with `duplicate: true`. Reusing the scope
  with a different fingerprint returns `409 INTENT_CONFLICT`.
- The unsigned intent (`intent.status: "unsigned"`) and the canonical transaction
  outcome (`transaction.status`) are stored in separate fields. Updating the
  transaction never rewrites the intent.
- Unknown input fields are rejected, so private terms or secrets cannot be stored by
  accident. Audit events contain `supportId`, `correlationId`, status, failure
  category, retryable flag and timestamp only.

## Status and failure mapping

| Transaction status | Failure category | Retryable | Public `status` |
| --- | --- | --- | --- |
| `pending` / `submitted` | `null` | `false` | `pending` |
| `confirmed` | `null` | `false` | `succeeded` |
| `failed` | any | `false` | `failed` |
| `failed` | `network`, `provider`, `unknown` | `true` | `needs_retry` |

`validation`, `conflict`, `permission` and `state` failures cannot be retryable.
A retryable `failed` outcome may move to `submitted` or `confirmed`. A confirmed
outcome, or a non-retryable failed outcome, is terminal: changing it returns
`409 INVALID_TRANSITION`.

| Code | HTTP | Retryable | Meaning |
| --- | --- | --- | --- |
| `INVALID_SUPPORT_ID` | `400` | No | ID does not match `sup_<32 hex>`. |
| `INVALID_INTENT` | `400` | No | Missing/malformed intent field or extra field. |
| `INVALID_TRANSACTION_OUTCOME` | `400` | No | Unsupported status, failure category or diagnostic field. |
| `SUPPORT_NOT_FOUND` | `404` | No | Unknown support reference. |
| `INTENT_CONFLICT` | `409` | No | Intent key reused with a different fingerprint. |
| `INVALID_TRANSITION` | `409` | No | Attempt to change a terminal outcome. |
| `OPERATOR_AUTH_REQUIRED` | `401` | No | Missing or wrong operator credential. |
| `OPERATOR_AUTH_NOT_CONFIGURED` | `503` | No | `SUPPORT_OPERATOR_TOKEN` is not set. |
| `SUPPORT_LOOKUP_FAILED` | `500` | Yes | Unexpected lookup failure. |

## Compatibility and dependency assumptions

- **PACT-021** owns shared error codes and correlation-ID propagation. This module
  uses `X-Correlation-ID`, echoes a safe valid incoming value, and replaces missing
  or malformed values with a UUID. Existing callers need no change.
- **PACT-072** owns the durable intent/idempotency store and database schema. This
  module implements the in-memory service boundary and keeps intent and transaction
  records separate; a persistent store can replace `SupportLookupService` storage
  behind the same methods.
- **PACT-082** owns versioned payment receipt responses. This module exposes only
  support status and never includes receipt contents, terms, amounts or evidence.
- No existing route, status code or response body is changed. The only new HTTP
  surface is `/api/v1/support`.

## Validation

From `backend/`:

```bash
npm run test:payments
```

The suite in `src/payments/supportLookup.test.ts` covers the happy path, malformed
input, the main authorization/failure path, terminal transitions, audit-event
privacy, random non-enumerable support IDs, and compatibility with an existing
caller that sends no correlation header.
