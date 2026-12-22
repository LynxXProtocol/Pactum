# Payment-domain relational schema (PACT-069)

Migration `022_payment_domain_relational_schema.sql` adds the relational
ownership model for payment snapshots, parties, escrow bindings, transaction
attempts, and typed audit references. It does not rewrite `pacts`, legacy
commitment counters, or historical migrations.

## Ownership and dependencies

- `payment_pacts` remains the payment aggregate and is supplied by the PACT-020
  additive migration. Existing `pacts` and `pact_versions` continue to own the
  legacy draft and invitation lifecycle.
- `payment_pact_versions` stores versioned payment facts and a terms digest,
  not terms text. `payment_pact_parties` stores version-specific party roles.
- `payment_escrow_bindings` binds exactly one escrow reference to a version
  and digest. An escrow contract address may be shared across pact instances;
  `(network, escrow_address, binding_reference)` identifies the specific
  binding. The bootstrap uses the pact ID as `binding_reference` because the
  PACT-020 aggregate has no separate instance-reference field yet.
- Delivery revisions remain owned by PACT-079 in `pact_delivery_revisions`.
  This migration adds a `NOT VALID` foreign key to `payment_pacts`: preexisting
  revisions remain readable, while new rows must reference a payment pact.
  Audit references use a composite pact/revision key, so another pact's
  delivery cannot be attached.
- `payment_attempts` has unique pact/operation/idempotency and
  pact/operation/attempt-number keys. Its request fingerprint and identity are
  immutable; only the declared attempt-state transitions are allowed. A
  terminal `confirmed` or `failed` attempt cannot be changed.
- `payment_audit_references` stores only typed IDs and optional SHA-256
  digests. It never stores transaction payloads, private terms, evidence bytes,
  signatures, or free-form failure messages.

PACT-020 and PACT-079 must be applied before this migration. The agreed
dependencies are their `payment_pacts`/`payment_events` and
`pact_delivery_revisions` table contracts. If either is absent, migration
`019` fails explicitly and transactionally. In particular, do not duplicate
the delivery revision tables or bypass the accepted-version lifecycle owner.

## Compatibility and amount contract

The migration backfills one snapshot from each existing `payment_pacts` row,
copies available party addresses, and derives `accepted_version` only for
accepted rows. It does not invent an acceptance timestamp or treat a legacy
`escrow_address` as a verified binding; those require authoritative data from
the accepted-terms/escrow service boundary. It sets the aggregate's
`current_version` to `1` when the additive column is first introduced.
Historical data in legacy tables and numeric counters is not modified.

New amount columns use PostgreSQL `NUMERIC` with an integer and 39-digit
bound. Callers must send base-unit amounts as decimal strings; floating-point
conversion is not part of this schema contract. IDs are strings, not generated
numeric sequences. Public payment state remains separate from delivery/work
state and legacy reputation status as specified by PACT-015.

Database uniqueness makes competing reservations for the same
`(pact_id, operation, idempotency_key)` converge on one attempt. A service must
still compare the stored request fingerprint on replay and must authorize the
authenticated actor against the version's party set before reaching storage.
The database membership foreign key provides an additional ownership guard,
not a replacement for the service authorization boundary. Retry, state
transition, and audit writes belong in one transaction at that service
boundary.

## Validation

The focused PostgreSQL fixture test creates the PACT-020 and PACT-079 interface
tables in an isolated schema, applies migration `019`, and checks exact amount
round-tripping, party and escrow backfill, malformed values, non-party
attempts, concurrent idempotency reservation, attempt recovery/state
transitions, and audit-reference ownership.

Run it with:

```sh
cd backend
PACTUM_PAYMENT_SCHEMA_TEST_DATABASE_URL=postgres://... \
  node -r ts-node/register --test src/db/paymentDomainSchema.test.ts
```

The PostgreSQL cases skip when the dedicated test database URL is unset; the
schema-contract assertions still run. The fixture contains synthetic IDs and
amounts only.
