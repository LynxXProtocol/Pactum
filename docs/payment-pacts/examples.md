# Payment Pacts client examples

**Policy version:** `payment-pacts.api.v1`

These examples are side by side so a contributor or integrator can see what existing
clients use and what the new Payment Pacts contract expects. All addresses and IDs
are synthetic fixtures; no secret keys or private agreement data appear.

## 1. Old SDK client (`@pactum/sdk`)

The existing SDK remains supported and unchanged in `v1`. It talks to the on-chain
registry and returns the legacy `Commitment` and `Reputation` shapes.

```ts
import { PactumClient, CommitmentStatus } from '@pactum/sdk';

const client = new PactumClient({ network: 'testnet' });

// Write path (on-chain registry)
const id = await client.createCommitment({
  issuer: buyerAddress,
  issuerSecret: buyerSecret,
  counterparty: sellerAddress,
  termsHash: termsDigest,
  dueAt: 1797446400n,
});

// Legacy reads: frozen in v1
const commitment = await client.getCommitment(id);       // status: 0..4
const reputation = await client.getReputation(buyerAddress); // legacy counters
const overdue = await client.isOverdue(id);
const arbitrators = await client.getArbitrators();

// Event listeners keep their existing event types and payloads
const unsubscribe = client.on('attested', (event) => {
  console.log(event.commitmentId, event.outcome);
});
unsubscribe();
```

Legacy status values returned by the SDK and by `GET /commitments/:id`:

```ts
CommitmentStatus.Pending;    // 0 -> "Pending"
CommitmentStatus.Fulfilled;  // 1 -> "Fulfilled"
CommitmentStatus.Late;       // 2 -> "Late"
CommitmentStatus.Breached;   // 3 -> "Breached"
CommitmentStatus.Disputed;   // 4 -> "Disputed"
```

The SDK and its legacy counters are **not** paid-history completion. A legacy
`Fulfilled` is not a verified `paid` receipt under `pact-005.v1`.

## 2. New client contract (versioned Payment Pact DTO)

New clients consume the versioned shape frozen in
[`fixtures/api-examples.json`](fixtures/api-examples.json) and frozen by PACT-009 /
PACT-015. In this tree the shape is an agreed fixture contract rather than a live
HTTP route.

```ts
import { readFileSync } from 'node:fs';

type PaymentPactV1 = {
  apiVersion: 'v1';
  policyVersion: 'pact-005.v1';
  pactId: string;
  network: string;
  asset: { code: string; issuer: string | null };
  amount: string;          // decimal string, never JavaScript number
  buyer: string;
  seller: string;
  termsDigest: string;
  dueAt: string;           // unix seconds as decimal string
  fundingState: string;    // payment vocabulary (independent of work status)
  paymentStatus: string;
  lifecycle: 'active' | 'frozen' | 'closed';
  workStatus: 'no_delivery' | 'awaiting_approval' | 'approved' | 'approval_stale';
  deliveryRevision: string;
  acceptedPolicy: { policyId: string; version: number };
  legacy: boolean;
};

const example = JSON.parse(
  readFileSync('docs/payment-pacts/fixtures/api-examples.json', 'utf8'),
).versionedPaymentPactResponse as PaymentPactV1;

if (example.apiVersion !== 'v1') throw new Error('Unsupported API version');
if (example.policyVersion !== 'pact-005.v1') throw new Error('Unsupported policy version');

// Keep money and IDs as strings at the boundary.
const amountMinor = BigInt(example.amount);
const revision = BigInt(example.deliveryRevision);

// Payment state, work state and legacy reputation stay separate.
const canSettle = example.workStatus === 'approved';
```

### Side-by-side summary

| Concern | Old SDK / legacy route | New Payment Pacts contract |
| --- | --- | --- |
| Version marker | None on legacy responses; package version only | `apiVersion: "v1"`, `policyVersion: "pact-005.v1"` |
| Money / IDs | `dueAt` bigint in SDK; number in `/commitments` | Decimal strings at the new boundary |
| Status | `CommitmentStatus` 0–4 / `Pending`…`Disputed` | Separate `fundingState`/`paymentStatus`, `workStatus`, `lifecycle` |
| Completion history | Legacy counters (`fulfilledCount`, `lateCount`, `breachedCount`) | `pact-005.v1` paid-history summary; legacy attestations stay in `legacy` category |
| Delivery | Off-chain claim in terms only | `@pactum/settlement` immutable revisions and buyer approval gate |
| Deprecation | No notice before this policy | 180-day notice, headers and CHANGELOG entry |

## 3. New domain client (`@pactum/settlement`)

When a backend route or worker drives delivery and escalation, it uses the existing
settlement domain contract directly:

```ts
import {
  DeadlineEscalation,
  DeliveryLedger,
  FixedClock,
  SettlementError,
  isSettlementError,
} from '@pactum/settlement';

const ledger = new DeliveryLedger({ pacts, policies, clock });
const escalation = new DeadlineEscalation({ pacts, policies, delivery: ledger, clock });

try {
  const { revision } = ledger.submitDelivery({
    pactId: 'pact-fixture-0001',
    actor: sellerAddress,
    expectedRevision: 1,
    content: 'pactum-delivery-fixture-v1',
    evidence: 'pactum-delivery-evidence-v1',
    idempotencyKey: 'delivery-attempt-1',
  });

  ledger.approveDelivery({
    pactId: revision.pactId,
    actor: buyerAddress,
    revision: revision.revision,
    contentDigest: revision.contentDigest,
  });

  ledger.assertSettlementApproved(revision.pactId);
} catch (error) {
  if (isSettlementError(error)) {
    // Maps to HTTP status per docs/payment-pacts/status-mapping.md
    const body = error.toJSON();
    console.error(body.code, body.status, body.details);
  }
}
```

## 4. Error, empty and recovery examples

### Conflict recovery

When `submitDelivery` returns `REVISION_CONFLICT`, the server includes the current
and next revision. Reload, then retry at `nextRevision`:

```ts
try {
  ledger.submitDelivery({ ...input, expectedRevision: 1 });
} catch (error) {
  if (isSettlementError(error) && error.code === 'REVISION_CONFLICT') {
    const next = Number(error.details.nextRevision);
    ledger.submitDelivery({ ...input, expectedRevision: next, idempotencyKey: 'retry-key' });
  }
}
```

`details` never contains artifact bytes, evidence content or wallet material.

### Idempotent replay

Repeating the same `idempotencyKey` and payload returns `duplicate: true` with the
original revision and appends nothing. Reusing a key for different bytes is
`409 IDEMPOTENCY_KEY_REUSED`.

### Empty history

`GET /reputation/:address` returns `404` when no snapshot exists; the paid-history
summary returns `200`-style zeros with `eligible: false` and both insufficiency
reason codes. Empty is not a breach and is not a paid completion.

### Archived trust score

`GET /reputation/:address/trust-score` returns `503` with `archived: true` and a
`restore_hint` when the entry needs restoration. Retry after the TTL monitor runs or
follow the restore hint; do not treat the `503` as score 0.

### Deprecated alias

A client calling a deprecated alias must read the response headers:

```http
Deprecation: true
Sunset: Tue, 15 Jun 2027 00:00:00 GMT
Link: <https://github.com/LynxXProtocol/Pactum/blob/main/docs/payment-pacts/compatibility-policy.md>; rel="deprecation"
```

Switch to the replacement before `Sunset`; the old surface stays supported until
that date. See [`compatibility-policy.md`](compatibility-policy.md) section 4.
