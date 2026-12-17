# @pactum/sdk

TypeScript client for the Pactum commitment registry on Stellar/Soroban.

```ts
import { PactumClient, CommitmentStatus } from '@pactum/sdk';

const client = new PactumClient({ network: 'testnet' });

const id = await client.createCommitment({
  issuer: buyerAddress,
  issuerSecret: buyerSecret,
  counterparty: sellerAddress,
  termsHash: termsDigest,
  dueAt: 1797446400n,
});

const commitment = await client.getCommitment(id);       // legacy Commitment shape
const reputation = await client.getReputation(buyerAddress); // legacy counters
const overdue = await client.isOverdue(id);
```

## Public compatibility contract

`@pactum/sdk` is covered by the frozen Payment Pacts public API compatibility policy:
[`docs/payment-pacts/compatibility-policy.md`](../../docs/payment-pacts/compatibility-policy.md).

- Existing exports, method signatures, event types and return shapes are frozen in
  `payment-pacts.api.v1`.
- Legacy `CommitmentStatus` numeric values stay `Pending = 0`, `Fulfilled = 1`,
  `Late = 2`, `Breached = 3`, `Disputed = 4`.
- Legacy `Commitment` and `Reputation` responses stay readable in `v1`. They are
  legacy data: they are not the `pact-005.v1` paid-history completion summary.
- Breaking changes need a new major version and at least 180 days of deprecation
  notice. Additive optional fields may be added in `v1`; clients must ignore unknown
  fields.
- Failures keep their error messages and settlement error codes map to HTTP statuses
  as documented in
  [`docs/payment-pacts/status-mapping.md`](../../docs/payment-pacts/status-mapping.md).

Side-by-side old SDK and new Payment Pacts client examples are in
[`docs/payment-pacts/examples.md`](../../docs/payment-pacts/examples.md).

## Development

```bash
npm install
npm run build
npm test
```
