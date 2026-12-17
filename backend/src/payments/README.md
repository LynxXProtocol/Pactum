# Transaction intent storage (PACT-072)

`TransactionIntentStore` is an internal PostgreSQL storage boundary for unsigned
transaction intents. Its unique key is `(actor, pactId, action, idempotencyKey)`.
The SHA-256 request fingerprint also binds that scope to the exact unsigned
base64 envelope. A duplicate request returns the original record; reusing a key
with different bytes fails closed. `INSERT ... ON CONFLICT` makes reservations
safe across concurrent processes. Outcomes are stored separately and are
immutable; the transaction hash is unique so it cannot be replayed for another
intent. Ambiguous submissions are not marked failed or retried by this store.

## Integration boundary — not yet wired to routes

This module deliberately has no default authentication or chain verifier. Its
constructor requires three trusted server-side callbacks: authorization for
**every** operation, validation of an unsigned envelope against the accepted
pact and transaction policy, and verification of canonical chain outcomes. The
caller must not accept these callbacks or the authenticated principal from an
untrusted request. Until PACT-069 (payment schema/ownership) and PACT-030
(unsigned transaction validation) provide real implementations, this module
must not be exposed through a payment endpoint or used to authorize transfers.
It does not hold keys, sign transactions, submit transfers, or infer an outcome
from an HTTP response. An envelope may contain public on-chain data; verifiers
must reject private terms, signing material, signed transactions, wrong network,
asset, source, operation, expiry and authority before storage.

The migration uses separate tables without guessing a foreign key to the future
payment schema. Before rollout, reconcile migration numbering and add the agreed
ownership relation. Do not roll back or delete persisted intents while a payment
could still be pending: reconcile with canonical chain state first. Restrict
database access to the backend service and avoid logging envelope contents.

## Focused verification

The integration tests require a disposable PostgreSQL database because they
truncate the two intent tables. From the repository root, using Node 22 and an installed workspace:

```sh
npx tsc --strict --skipLibCheck --esModuleInterop --target ES2022 --module commonjs --moduleResolution node --outDir ./backend/dist-intent-test backend/src/payments/transactionIntentStore.ts backend/src/payments/transactionIntentStore.test.ts
PACTUM_INTENT_TEST_DATABASE_URL='<disposable-postgres-url>' node --test backend/dist-intent-test/transactionIntentStore.test.js
```

The tests use deterministic stub security callbacks to exercise database
behavior, not to claim a production authentication or provider integration. The
complete backend check must also be run once unrelated baseline build failures
are repaired.
