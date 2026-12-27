# Privacy-safe structured logging

**Issue:** #365
**Scope:** Payment Pacts backend (`backend/src/payments/`, `backend/src/logger/`, `backend/src/middleware/`)

Structured logging makes Payment Pacts operations debuggable and supportable without exposing private agreements, evidence URLs, tokens, or signing material.

## Modules

- `backend/src/payments/redaction.ts` — Zero-dependency redaction primitives (`redactSensitiveValue`, `redactSensitiveString`, `redactPathForLogs`, `isSensitiveKey`).
- `backend/src/payments/structuredLogger.ts` — Support-ready `PaymentStructuredLogger` (`logOperation`, `logStateChange`, `logFailure`) and `classifyFailure`.
- `backend/src/logger/logger.ts` — Shared backend `StructuredLogger` backed by the same redaction engine (`redactSensitiveData` preserved for backwards compatibility).
- `backend/src/middleware/requestLogger.ts` and `backend/src/middleware/errorHandler.ts` — Redact receipt capabilities, evidence routes, and sensitive query parameters (`?token=...`, `?sig=...`) and record `failureCategory` / `retryable` on error logs.

## What is always redacted

| Category | Redacted keys & patterns | Replacement |
| --- | --- | --- |
| **Evidence URLs** | `evidenceUrl`, `signedUrl`, `presignedUrl`, `downloadUrl`, `evidence`, `deliveryEvidence`, `s3://`, `gs://`, `ipfs://`, URLs containing `/evidence`, `/attachments`, `/deliverables`, `/uploads`, `/pacts/public-receipts`, or signed query params (`X-Amz-Signature`, `sig`, `read_token`) | `[REDACTED]` / `[REDACTED_EVIDENCE_URL]` |
| **Tokens** | `token`, `*Token` (`accessToken`, `readToken`, `operatorToken`, `receiptToken`, `subscriptionToken`), `authorization`, `cookie`, `jwt`, `Bearer ...`, `Basic ...`, JWT strings, sensitive query params (`?token=...`), `/pacts/public-receipts/:token` | `[REDACTED]` / `[REDACTED_TOKEN]` / `/:token` |
| **Plaintext terms** | `terms`, `rawTerms`, `plaintextTerms`, `agreementTerms`, `privateTerms`, `contractTerms`, `termsText`, `termsBody`, `deliveryContent`, `deliverableContent`, `plaintext`, `privateNotes`, `ciphertext` | `[REDACTED]` |
| **Signing material** | `privateKey`, `signingKey`, `signingMaterial`, `seed`, `seedPhrase`, `mnemonic`, `masterKey`, `dataKey`, `wrappedDataKey`, `signedXdr`, `unsignedXdr`, `transactionXdr`, `envelopeXdr`, `xdr`, `signature`, PEM private keys, Stellar `S...` secret keys, raw `Buffer`/`Uint8Array` | `[REDACTED]` / `[REDACTED_SECRET_KEY]` / `[REDACTED_SIGNING_MATERIAL]` / `[REDACTED_BINARY]` |

Safe support metadata is preserved: `operationId`, `correlationId`, `requestId`, `supportId`, `pactId`, `action`, `fromState`, `toState`, `revision`, `actor`, `termsDigest`, `contentDigest`, `evidenceDigest`, `evidenceId`, `fingerprint`, `failureCategory`, `retryable`, and `errorCode`.

## Recording operation IDs and state changes

```ts
import { paymentLogger } from '../payments/structuredLogger';

paymentLogger.logStateChange({
  pactId: 'pact-fixture-0001',
  supportId: 'sup_0123456789abcdef0123456789abcdef',
  action: 'delivery.submitted',
  fromState: 'funded',
  toState: 'delivered',
  revision: 1,
  details: {
    contentDigest: 'e1ddaeb5dd72dbbfd7af094745f58b7679ebc6fe87ff4bfdfd3b5cae2c81341c',
  },
});
```

Example emitted JSON entry (production):

```json
{
  "timestamp": "2026-12-20T00:00:00.000Z",
  "level": "INFO",
  "service": "pactum-payments",
  "event": "payment.state_changed",
  "message": "Payment state changed (delivery.submitted): funded -> delivered",
  "operationId": "op_4f2d1b2c-9a6e-4c7d-9b3a-7e8f1a2b3c4d",
  "correlationId": "corr-fixture-0001",
  "supportId": "sup_0123456789abcdef0123456789abcdef",
  "pactId": "pact-fixture-0001",
  "action": "delivery.submitted",
  "fromState": "funded",
  "toState": "delivered",
  "outcome": "succeeded",
  "details": {
    "revision": 1,
    "contentDigest": "e1ddaeb5dd72dbbfd7af094745f58b7679ebc6fe87ff4bfdfd3b5cae2c81341c"
  }
}
```

## Failure classification

`classifyFailure(error)` and `paymentLogger.logFailure(...)` explicitly distinguish:

| `failureCategory` | `retryable` | Examples |
| --- | --- | --- |
| `validation` | `false` | `ZodError`, `VALIDATION_ERROR`, `INVALID_JSON`, `DIGEST_MISMATCH`, `DELIVERY_EMPTY` |
| `permission` | `false` | `UNAUTHORIZED`, `FORBIDDEN`, `SELLER_ROLE_REQUIRED`, `BUYER_ROLE_REQUIRED` |
| `conflict` | `false` | `REVISION_CONFLICT`, `IDEMPOTENCY_KEY_REUSED`, `INTENT_CONFLICT` |
| `state` | `false` | `PACT_NOT_FUNDED`, `DEADLINE_NOT_ELAPSED`, `STALE_REVISION`, `INVALID_TRANSITION` |
| `network` | `true` | `ETIMEDOUT`, `ECONNRESET`, `ENOTFOUND`, `AbortError`, `fetch failed` |
| `provider` | `true` (5xx / 429) / `false` (config) | `SERVICE_UNAVAILABLE`, `RATE_LIMITED`, `TRANSACTION_FAILED`, `OPERATOR_AUTH_NOT_CONFIGURED` |
| `unknown` | `false` | Unclassified internal errors |

## Compatibility & assumptions

- Existing callers of `logger` (`backend/src/logger/logger.ts`), `redactSensitiveData`, `requestLogger`, `errorHandler`, and `PaymentPactService` require no changes.
- `CorrelationContext` adds an optional `operationId?: string` field while preserving existing `correlationId`, `requestId`, `jobId`, and `txAttemptId` fields (PACT-021).
- Evidence privacy boundaries follow PACT-004 / PACT-075: evidence URLs and binary payloads are never logged.

## Validation

From `backend/`:

```bash
npm run test:payments
```
