# Payment Pacts status and error mapping

**Policy version:** `payment-pacts.api.v1`
**Paid-history policy:** `pact-005.v1`

Status must mean one thing. This page maps the existing vocabulary from
`@pactum/settlement`, the backend and `@pactum/sdk` to the public API values frozen
for Payment Pacts. The same tables are stored in
[`fixtures/compatibility-contract.json`](fixtures/compatibility-contract.json).
The shared action/actor/state rules are in
[`lifecycle-and-money-rules.md`](lifecycle-and-money-rules.md).

## 1. Payment state is independent of work state and legacy reputation

A Payment Pacts client reads three separate facts:

1. **Payment/funding state** — `FundingState` from the escrow binding boundary
   (`packages/settlement/src/types.ts`).
2. **Work/delivery state** — `SettlementApprovalState.status` from the delivery
   ledger (`packages/settlement/src/types.ts`).
3. **Legacy commitment status** — the old `Pending`/`Fulfilled`/`Late`/`Breached`/
   `Disputed` string and numeric enum from `@pactum/sdk`.

They are not interchangeable. For example, `funded` does not mean delivered, and a
legacy `Fulfilled` does not mean a verified `paid` receipt under `pact-005.v1`.

## 2. Funding state -> payment status and legacy projection

`paymentStatus` keeps the exact `FundingState` string so no value is collapsed or
renamed. The legacy projection is best-effort and must never invent a payment fact.

| `fundingState` / `paymentStatus` | Terminal? | Legacy `CommitmentStatus` projection | Notes |
| --- | --- | --- | --- |
| `draft` | No | `Pending` | No escrow binding yet. |
| `awaiting_funding` | No | `Pending` | Terms accepted; funds not committed. |
| `funding_pending` | No | `Pending` | Funding transaction in flight. |
| `funded` | No | `Pending` | Only `funded` permits delivery submission. |
| `released` | Yes | `Fulfilled` when finalized on or before `dueAt`; `Late` after `dueAt` | Payment left escrow to the seller. |
| `refunded` | Yes | `null` (not representable) | Full refund; never a completion. Do not map to `Fulfilled` or `Breached`. |
| `cancelled` | Yes | `null` (not representable) | Neutral cancellation; not a breach. |

## 3. Work state

| `workStatus` (`SettlementApprovalState.status`) | `canSettle` | Meaning |
| --- | --- | --- |
| `no_delivery` | `false` | Seller has not submitted a delivery revision. |
| `awaiting_approval` | `false` | Latest revision awaits buyer approval. |
| `approved` | `true` | Buyer approved the latest revision and its exact content digest. |
| `approval_stale` | `false` | An approval exists but covers a superseded revision or different digest. |

`approved` is the only state that permits settlement (`assertSettlementApproved`);
`approval_stale` is the protection against swapping an artifact after approval.

## 4. Deadline escalation eligibility

| Eligibility | Can open escalation? | Meaning |
| --- | --- | --- |
| `not_due` | No | Still inside `dueAt + acceptedPolicy.deadlineGraceSeconds`; `nextEvaluationAt` names the flip. |
| `eligible` | Yes | Past the window with no buyer-approved delivery. |
| `delivered` | No | Buyer approved the latest revision, late or not. |
| `not_funded` | No | Nothing in escrow. |
| `settled` | No | Terminal funding state or closed lifecycle. |
| `frozen` | No | PACT-038 dispute freeze is active. |
| `invalid_due_time` | No | Canonical due time is unusable; fail closed. |

Opening an escalation records `reputationEffect: "none"` and no fund movement. It is
not a settlement outcome and must not change payment state or reputation by itself.

## 5. Legacy commitment status mapping

From `sdk/js/src/types.ts` and `contracts/registry/src/commitments.rs`:

| Legacy status | Numeric discriminant | Legacy DB row status | Legacy API `status` | Legacy API `outcome` |
| --- | --- | --- | --- | --- |
| `Pending` | `0` | `pending` (also `active` maps here) | `"Pending"` | `null` |
| `Fulfilled` | `1` | `completed` (outcome `fulfilled`) | `"Fulfilled"` | `"Fulfilled"` |
| `Late` | `2` | `completed` (outcome `late`) | `"Late"` | `"Late"` |
| `Breached` | `3` | `completed` (outcome `breached`) | `"Breached"` | `"Breached"` |
| `Disputed` | `4` | `disputed` | `"Disputed"` | `"Disputed"` |

The backend `GET /commitments` filter also accepts `active`; the mapper treats any
row that is not `completed` or `disputed` as `Pending`. The numeric discriminants
must stay 0–4 because `@pactum/sdk` and the contract encode them as a Soroban `u32`.

## 6. Paid-history categories (`pact-005.v1`)

| Category | Evidence kind | Qualifying completion? | Public effect |
| --- | --- | --- | --- |
| `paid` | `settlement_receipt` | Yes | `paid > 0`, `refund == 0`, finalized on or before `dueAt`. |
| `late` | `settlement_receipt` | Yes | `paid > 0`, `refund == 0`, finalized after `dueAt`. |
| `split_resolved` | `split_resolution` | Yes | Both `paid > 0` and `refund > 0`. |
| `refunded` | `refund_receipt` | No | `paid > 0` and `refund == paid`; never a completion. |
| `disputed` | `dispute_record` | No | Unresolved dispute; never a completion. |
| `cancelled` | `cancellation_record` | No | `paid == 0`, `refund == 0`; neutral, not a breach. |
| `legacy` | `legacy_attestation` | No | Legacy attestation kept separate; never a paid receipt. |

Eligibility requires at least 3 counted qualifying completions and at least 2
distinct counted counterparties, with at most 2 counted pacts per counterparty.
`split_resolved` and `late` count toward eligibility but remain in their own
categories. Full rules are in
[`docs/paid-history-reputation.md`](../paid-history-reputation.md).

## 7. Settlement error code -> HTTP status

Every rejection is a `SettlementError` with a stable code, HTTP status and a
`details` bag containing IDs, revisions, digests and timestamps only. Artifact
bytes, terms content and wallet material must never appear.

| Code | HTTP status | Code | HTTP status |
| --- | --- | --- | --- |
| `PACT_NOT_FOUND` | `404` | `REVISION_NOT_FOUND` | `404` |
| `POLICY_NOT_FOUND` | `409` | `STALE_REVISION` | `409` |
| `POLICY_MISMATCH` | `409` | `APPROVAL_REQUIRED` | `409` |
| `SELLER_ROLE_REQUIRED` | `403` | `INVALID_REQUEST` | `400` |
| `BUYER_ROLE_REQUIRED` | `403` | `CANONICAL_DUE_TIME_MISMATCH` | `409` |
| `PACT_NOT_FUNDED` | `409` | `DEADLINE_NOT_ELAPSED` | `409` |
| `PACT_ALREADY_SETTLED` | `409` | `DELIVERY_ALREADY_SUBMITTED` | `409` |
| `PACT_FROZEN` | `409` | `UNSUPPORTED_NETWORK` | `422` |
| `DELIVERY_EMPTY` | `422` | `UNSUPPORTED_ASSET` | `422` |
| `DIGEST_MISMATCH` | `422` | `NO_SUPPORTED_REMEDY` | `409` |
| `IDEMPOTENCY_KEY_REUSED` | `409` | `ESCALATION_NOT_AVAILABLE` | `409` |
| `REVISION_CONFLICT` | `409` | | |
| `REVISION_LIMIT_EXCEEDED` | `409` | `INSUFFICIENT_FUNDS` | `409` |

Recovery rules:

- `REVISION_CONFLICT` carries `currentRevision` and `nextRevision`: reload and retry.
- `IDEMPOTENCY_KEY_REUSED` means the key was used for different bytes: use a new key
  for a new revision, or replay the original request exactly.
- `DEADLINE_NOT_ELAPSED` carries `escalationDeadlineAt` / `nextEvaluationAt`: retry
  after that time, do not poll in a tight loop.
- `UNSUPPORTED_NETWORK` / `UNSUPPORTED_ASSET` are policy rejections; do not fall back
  to another asset or network.
- `INSUFFICIENT_FUNDS` is a definitive pre-transfer rejection. The escrow remains
  unfunded, no partial amount is credited, and the same idempotency key may be retried
  after the buyer has replenished their wallet.
- `PACT_NOT_FUNDED`, `PACT_ALREADY_SETTLED`, `PACT_FROZEN` carry the observed state;
  do not retry as a transient error.

## 8. Worked JSON examples

All examples are synthetic fixtures (no keys, no private agreement data). The full
set is in [`fixtures/api-examples.json`](fixtures/api-examples.json).

### Legacy commitment response (`GET /commitments/:id`)

```json
{
  "id": 42,
  "issuer": "GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG",
  "counterparty": "GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ",
  "terms_hash": "",
  "due_at": 1797446400,
  "status": "Late",
  "outcome": "Late",
  "created_at": 1796000000,
  "attested_at": 1797500000
}
```

### Legacy reputation response (`GET /reputation/:address`)

```json
{
  "address": "GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG",
  "trustScore": 62.5,
  "totalCommitments": 4,
  "fulfilledCommitments": 2,
  "lateCommitments": 1,
  "breachedCommitments": 1,
  "fulfillmentRate": 0.5,
  "updatedAt": "2026-12-16T00:00:00.000Z"
}
```

### Versioned Payment Pact DTO (agreed PACT-009 / PACT-015 interface)

This is the shape new versioned routes must return. It is not served by a live route
in this tree yet; it is frozen as the example fixture.

```json
{
  "apiVersion": "v1",
  "policyVersion": "pact-005.v1",
  "pactId": "pact-fixture-0001",
  "network": "testnet",
  "asset": {
    "code": "XLM",
    "issuer": null
  },
  "amount": "25000000",
  "buyer": "GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG",
  "seller": "GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ",
  "termsDigest": "d144a2d25175e128124c298b9259526890f78643d814cb9baafb389344ba4a4a",
  "dueAt": "1797446400",
  "fundingState": "funded",
  "paymentStatus": "funded",
  "lifecycle": "active",
  "workStatus": "awaiting_approval",
  "deliveryRevision": "1",
  "acceptedPolicy": {
    "policyId": "policy.testnet.launch",
    "version": 3
  },
  "legacy": false
}
```

### Released pact example

```json
{
  "apiVersion": "v1",
  "policyVersion": "pact-005.v1",
  "pactId": "pact-fixture-0001",
  "fundingState": "released",
  "paymentStatus": "released",
  "lifecycle": "closed",
  "workStatus": "approved",
  "deliveryRevision": "1",
  "legacyCommitmentStatus": "Fulfilled",
  "legacy": false
}
```

### Empty paid history (`pact-005.v1`)

```json
{
  "policyVersion": "pact-005.v1",
  "subject": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "eligible": false,
  "reasonCodes": [
    "insufficient_qualifying_history",
    "insufficient_distinct_counterparties"
  ],
  "requirements": {
    "minimumQualifyingCompletedPacts": 3,
    "minimumDistinctCounterparties": 2,
    "maxCountedPactsPerCounterparty": 2
  },
  "categories": {
    "paid": 0,
    "late": 0,
    "splitResolved": 0,
    "refunded": 0,
    "disputed": 0,
    "cancelled": 0,
    "legacy": 0
  },
  "qualifying": {
    "total": 0,
    "paidOnTime": 0,
    "late": 0,
    "splitResolved": 0,
    "distinctCounterparties": 0,
    "repeatedCounterpartyExcluded": 0
  },
  "diagnostics": {
    "inputRecords": 0,
    "acceptedRecords": 0,
    "rejectedRecords": 0,
    "duplicateRecordsIgnored": 0,
    "rejectionReasons": {}
  }
}
```

### Error response (`SettlementError.toJSON()`)

```json
{
  "code": "REVISION_CONFLICT",
  "status": 409,
  "message": "Pact pact-fixture-0001 expects revision 2, received 1. Reload the latest revisions and retry.",
  "details": {
    "pactId": "pact-fixture-0001",
    "expectedRevision": 1,
    "currentRevision": 1,
    "nextRevision": 2
  }
}
```

### Deprecation notice headers

```http
Deprecation: true
Sunset: Tue, 15 Jun 2027 00:00:00 GMT
Link: <https://github.com/LynxXProtocol/Pactum/blob/main/docs/payment-pacts/compatibility-policy.md>; rel="deprecation"
```
