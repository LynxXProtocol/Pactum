# Payment Pacts API Examples (Generated)

> Generated from the versioned OpenAPI `1.0.0` contract and verified against `@pactum/settlement`.

## Quick Reference

- **Authentication:** `X-Actor-Address` (Stellar public key (G[A-Z2-7]{55})) — Identifies the acting Buyer or Seller at the service boundary.
- **Idempotency:** `Idempotency-Key` (or `idempotencyKey` in JSON body) — Scoped per pactId; replays return 200 duplicate=true, mismatched payloads return 409 IDEMPOTENCY_KEY_REUSED.
- **Correlation IDs:** `X-Correlation-Id` — Propagated across HTTP responses, structured logs, background jobs, and transaction attempts.

## 1. Seller: Submit Delivery Revision (201 Created)

- **Role:** `seller`
- **Outcome:** HTTP `201`

Seller submits revision 1 with an `Idempotency-Key` and optional `declaredContentDigest` verified by the backend.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-0001/deliveries" \
  -H "X-Actor-Address: GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665" \
  -H "Idempotency-Key: delivery-rev1-attempt-1" \
  -H "X-Correlation-Id: corr-example-seller-submit-001" \
  -H "Content-Type: application/json" \
  -d '{"expectedRevision":1,"content":"milestone-1-deliverable-summary-v1","evidence":"sha256-build-manifest-v1","declaredContentDigest":"6e362ecd0166b2a0e7d04938ecd6c865f06310182611d530a50396195fc7d236"}'
```

### Response

`HTTP/1.1 201` · `X-Correlation-Id: corr-example-seller-submit-001`

```json
{
  "correlationId": "corr-example-seller-submit-001",
  "duplicate": false,
  "revision": {
    "pactId": "pact-fixture-0001",
    "revision": 1,
    "seller": "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665",
    "contentDigest": "6e362ecd0166b2a0e7d04938ecd6c865f06310182611d530a50396195fc7d236",
    "evidenceDigest": "901d60c88f465444ed0fe25e938347be206d97b6b57b5795c8a237672d8ca3cd",
    "submittedAt": 1700000000,
    "previousRevision": null,
    "previousContentDigest": null,
    "idempotencyKey": "delivery-rev1-attempt-1"
  }
}
```

## 2. Seller: Idempotent Delivery Retry (200 OK)

- **Role:** `seller`
- **Outcome:** HTTP `200`

Replaying the same `Idempotency-Key` and payload returns the original revision with `duplicate: true`.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-0001/deliveries" \
  -H "X-Actor-Address: GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665" \
  -H "Idempotency-Key: delivery-rev1-attempt-1" \
  -H "X-Correlation-Id: corr-example-seller-retry-002" \
  -H "Content-Type: application/json" \
  -d '{"expectedRevision":1,"content":"milestone-1-deliverable-summary-v1","evidence":"sha256-build-manifest-v1","declaredContentDigest":"6e362ecd0166b2a0e7d04938ecd6c865f06310182611d530a50396195fc7d236"}'
```

### Response

`HTTP/1.1 200` · `X-Correlation-Id: corr-example-seller-retry-002`

```json
{
  "correlationId": "corr-example-seller-retry-002",
  "duplicate": true,
  "revision": {
    "pactId": "pact-fixture-0001",
    "revision": 1,
    "seller": "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665",
    "contentDigest": "6e362ecd0166b2a0e7d04938ecd6c865f06310182611d530a50396195fc7d236",
    "evidenceDigest": "901d60c88f465444ed0fe25e938347be206d97b6b57b5795c8a237672d8ca3cd",
    "submittedAt": 1700000000,
    "previousRevision": null,
    "previousContentDigest": null,
    "idempotencyKey": "delivery-rev1-attempt-1"
  }
}
```

## 3. Seller: Idempotency Key Reuse Conflict (409 Conflict)

- **Role:** `seller`
- **Outcome:** HTTP `409`

Reusing an existing `Idempotency-Key` with different payload bytes fails closed with `IDEMPOTENCY_KEY_REUSED`.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-0001/deliveries" \
  -H "X-Actor-Address: GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665" \
  -H "Idempotency-Key: delivery-rev1-attempt-1" \
  -H "X-Correlation-Id: corr-example-idempotency-conflict-003" \
  -H "Content-Type: application/json" \
  -d '{"expectedRevision":1,"content":"different-artifact-bytes","evidence":"sha256-build-manifest-v1"}'
```

### Response

`HTTP/1.1 409` · `X-Correlation-Id: corr-example-idempotency-conflict-003`

```json
{
  "error": {
    "code": "IDEMPOTENCY_KEY_REUSED",
    "message": "This idempotency key was already used with a different request payload.",
    "status": 409,
    "correlationId": "corr-example-idempotency-conflict-003",
    "details": {
      "pactId": "pact-fixture-0001",
      "idempotencyKey": "delivery-rev1-attempt-1",
      "revision": 1
    }
  }
}
```

## 4. Seller: Optimistic Concurrency Conflict (409 Conflict)

- **Role:** `seller`
- **Outcome:** HTTP `409`

Submitting with a stale `expectedRevision` returns `REVISION_CONFLICT` with `currentRevision` and `nextRevision`.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-0001/deliveries" \
  -H "X-Actor-Address: GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665" \
  -H "Idempotency-Key: delivery-rev2-stale-attempt" \
  -H "X-Correlation-Id: corr-example-revision-conflict-004" \
  -H "Content-Type: application/json" \
  -d '{"expectedRevision":1,"content":"milestone-1-deliverable-summary-v2","evidence":"sha256-build-manifest-v1"}'
```

### Response

`HTTP/1.1 409` · `X-Correlation-Id: corr-example-revision-conflict-004`

```json
{
  "error": {
    "code": "REVISION_CONFLICT",
    "message": "The expected revision does not match the current pact revision. Reload and retry.",
    "status": 409,
    "correlationId": "corr-example-revision-conflict-004",
    "details": {
      "pactId": "pact-fixture-0001",
      "expectedRevision": 1,
      "currentRevision": 1,
      "nextRevision": 2
    }
  }
}
```

## 5. Unauthenticated Caller: Missing Actor Header (401 Unauthorized)

- **Role:** `unauthenticated`
- **Outcome:** HTTP `401`

Requests without `X-Actor-Address` fail closed at the service boundary with `UNAUTHORIZED`.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-0001/deliveries" \
  -H "Idempotency-Key: delivery-unauth-attempt" \
  -H "X-Correlation-Id: corr-example-unauth-005" \
  -H "Content-Type: application/json" \
  -d '{"expectedRevision":2,"content":"milestone-1-deliverable-summary-v2","evidence":"sha256-build-manifest-v1"}'
```

### Response

`HTTP/1.1 401` · `X-Correlation-Id: corr-example-unauth-005`

```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Missing X-Actor-Address authentication header.",
    "status": 401,
    "correlationId": "corr-example-unauth-005"
  }
}
```

## 6. Buyer: Role Authorization Failure on Delivery Submit (403 Forbidden)

- **Role:** `buyer`
- **Outcome:** HTTP `403`

Only `pact.seller` can submit delivery revisions; calling as `pact.buyer` returns `SELLER_ROLE_REQUIRED`.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-0001/deliveries" \
  -H "X-Actor-Address: GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF" \
  -H "Idempotency-Key: delivery-wrong-role-attempt" \
  -H "X-Correlation-Id: corr-example-seller-role-403-006" \
  -H "Content-Type: application/json" \
  -d '{"expectedRevision":2,"content":"buyer-should-not-submit","evidence":"sha256-build-manifest-v1"}'
```

### Response

`HTTP/1.1 403` · `X-Correlation-Id: corr-example-seller-role-403-006`

```json
{
  "error": {
    "code": "SELLER_ROLE_REQUIRED",
    "message": "Only the pact seller is authorized to perform this action.",
    "status": 403,
    "correlationId": "corr-example-seller-role-403-006",
    "details": {
      "pactId": "pact-fixture-0001",
      "actor": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
    }
  }
}
```

## 7. Buyer: Approve Delivery Revision (200 OK)

- **Role:** `buyer`
- **Outcome:** HTTP `200`

Buyer binds approval to revision `1` and its exact `contentDigest`.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-0001/deliveries/1/approve" \
  -H "X-Actor-Address: GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF" \
  -H "X-Correlation-Id: corr-example-buyer-approve-007" \
  -H "Content-Type: application/json" \
  -d '{"contentDigest":"6e362ecd0166b2a0e7d04938ecd6c865f06310182611d530a50396195fc7d236"}'
```

### Response

`HTTP/1.1 200` · `X-Correlation-Id: corr-example-buyer-approve-007`

```json
{
  "correlationId": "corr-example-buyer-approve-007",
  "duplicate": false,
  "approval": {
    "pactId": "pact-fixture-0001",
    "revision": 1,
    "contentDigest": "6e362ecd0166b2a0e7d04938ecd6c865f06310182611d530a50396195fc7d236",
    "buyer": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "approvedAt": 1700000000
  }
}
```

## 8. Seller: Role Authorization Failure on Approval (403 Forbidden)

- **Role:** `seller`
- **Outcome:** HTTP `403`

Only `pact.buyer` can approve delivery revisions; calling as `pact.seller` returns `BUYER_ROLE_REQUIRED`.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-0001/deliveries/1/approve" \
  -H "X-Actor-Address: GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665" \
  -H "X-Correlation-Id: corr-example-buyer-role-403-008" \
  -H "Content-Type: application/json" \
  -d '{"contentDigest":"6e362ecd0166b2a0e7d04938ecd6c865f06310182611d530a50396195fc7d236"}'
```

### Response

`HTTP/1.1 403` · `X-Correlation-Id: corr-example-buyer-role-403-008`

```json
{
  "error": {
    "code": "BUYER_ROLE_REQUIRED",
    "message": "Only the pact buyer is authorized to perform this action.",
    "status": 403,
    "correlationId": "corr-example-buyer-role-403-008",
    "details": {
      "pactId": "pact-fixture-0001",
      "actor": "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665"
    }
  }
}
```

## 9. Buyer: Approval Digest Mismatch (422 Unprocessable Entity)

- **Role:** `buyer`
- **Outcome:** HTTP `422`

Approving with a `contentDigest` that does not match the stored revision digest fails with `DIGEST_MISMATCH`.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-0001/deliveries/1/approve" \
  -H "X-Actor-Address: GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF" \
  -H "X-Correlation-Id: corr-example-digest-mismatch-009" \
  -H "Content-Type: application/json" \
  -d '{"contentDigest":"0000000000000000000000000000000000000000000000000000000000000000"}'
```

### Response

`HTTP/1.1 422` · `X-Correlation-Id: corr-example-digest-mismatch-009`

```json
{
  "error": {
    "code": "DIGEST_MISMATCH",
    "message": "The provided content or evidence digest does not match the payload.",
    "status": 422,
    "correlationId": "corr-example-digest-mismatch-009",
    "details": {
      "pactId": "pact-fixture-0001",
      "revision": 1,
      "expectedContentDigest": "6e362ecd0166b2a0e7d04938ecd6c865f06310182611d530a50396195fc7d236",
      "receivedContentDigest": "0000000000000000000000000000000000000000000000000000000000000000"
    }
  }
}
```

## 10. Buyer: Assess Deadline Escalation Eligibility (200 OK)

- **Role:** `buyer`
- **Outcome:** HTTP `200`

Deterministically evaluates `dueAt + deadlineGraceSeconds` against the canonical clock and returns eligible remedies.

### Request

```bash
curl -i -X GET "http://localhost:3000/api/v1/pacts/pact-fixture-overdue-0002/escalation" \
  -H "X-Correlation-Id: corr-example-escalation-assess-010"
```

### Response

`HTTP/1.1 200` · `X-Correlation-Id: corr-example-escalation-assess-010`

```json
{
  "correlationId": "corr-example-escalation-assess-010",
  "assessment": {
    "pactId": "pact-fixture-overdue-0002",
    "dueAt": 1699990000,
    "graceSeconds": 3600,
    "deliveryState": "no_delivery",
    "remedies": [
      "refund",
      "dispute"
    ],
    "policyId": "policy-standard-v1",
    "policyVersion": 1,
    "escalation": null,
    "eligibility": "eligible",
    "escalationDeadlineAt": 1699993600,
    "overdueSeconds": 6400,
    "nextEvaluationAt": null
  }
}
```

## 11. Buyer: Open Deadline Escalation (201 Created)

- **Role:** `buyer`
- **Outcome:** HTTP `201`

Buyer opens a `refund` escalation once eligible. `reputationEffect` remains `none`.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-overdue-0002/escalation" \
  -H "X-Actor-Address: GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF" \
  -H "X-Correlation-Id: corr-example-escalation-open-011" \
  -H "Content-Type: application/json" \
  -d '{"remedy":"refund"}'
```

### Response

`HTTP/1.1 201` · `X-Correlation-Id: corr-example-escalation-open-011`

```json
{
  "correlationId": "corr-example-escalation-open-011",
  "duplicate": false,
  "escalation": {
    "pactId": "pact-fixture-overdue-0002",
    "attempt": 1,
    "buyer": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "remedy": "refund",
    "dueAt": 1699990000,
    "escalatedAt": 1700000000,
    "deadlineAt": 1699993600,
    "policyId": "policy-standard-v1",
    "policyVersion": 1,
    "latestContentDigest": null,
    "latestRevision": null,
    "reputationEffect": "none",
    "status": "open",
    "withdrawnAt": null
  }
}
```

## 12. Buyer: Withdraw Deadline Escalation (200 OK)

- **Role:** `buyer`
- **Outcome:** HTTP `200`

Buyer withdraws an open escalation.

### Request

```bash
curl -i -X POST "http://localhost:3000/api/v1/pacts/pact-fixture-overdue-0002/escalation/withdraw" \
  -H "X-Actor-Address: GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF" \
  -H "X-Correlation-Id: corr-example-escalation-withdraw-012" \
  -H "Content-Type: application/json" \
  -d '{}'
```

### Response

`HTTP/1.1 200` · `X-Correlation-Id: corr-example-escalation-withdraw-012`

```json
{
  "correlationId": "corr-example-escalation-withdraw-012",
  "escalation": {
    "pactId": "pact-fixture-overdue-0002",
    "attempt": 1,
    "buyer": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "remedy": "refund",
    "dueAt": 1699990000,
    "escalatedAt": 1700000000,
    "deadlineAt": 1699993600,
    "policyId": "policy-standard-v1",
    "policyVersion": 1,
    "latestContentDigest": null,
    "latestRevision": null,
    "reputationEffect": "none",
    "status": "withdrawn",
    "withdrawnAt": 1700000000
  }
}
```

