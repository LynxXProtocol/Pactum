# Additive payment-schema migration baseline (PACT-020 / #399)

Migration `020_payment_schema_baseline.sql` introduces the payment-domain
tables without editing any historical migration. Historical files keep their
original bytes and recorded SHA-256 checksums; the deterministic snapshot pins
`001`..`014`.

## Forward-only boundaries

- **Immutable history.** Never edit an applied file in
  `backend/src/db/migrations/`. Checksums are stored in `schema_migrations`
  and a changed file fails the migration run.
- **Additive DDL only.** A new migration may create new tables, indexes, and
  views. It must not rename, drop, truncate, or rewrite legacy tables or
  rewrite historical rows. Changes after `020` use `021_`, `022_`, and so on.
- **Idempotent retries.** New objects use `IF NOT EXISTS` where PostgreSQL
  supports it. `payment_pact_legacy_projection` uses `CREATE OR REPLACE VIEW`
  for its new, uniquely named view.
- **Separate ownership.** `payment_pacts` and `payment_events` have no foreign
  key to `pacts`, `commitment_index`, or `pact_transaction_intents`. Payment
  relations own their keys; PACT-009/PACT-013 relations stay unchanged.
- **Transactional apply.** `runMigrations()` applies each file inside a
  transaction and records the checksum only after the SQL succeeds. A failed
  apply leaves no partial payment tables and no migration row.

## Tables and legacy-read compatibility

| Object                           | Purpose                                                                                                                  | Legacy compatibility                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `payment_pacts`                  | Payment-domain aggregate keyed by `pact_id` with separate agreement, funding, and lifecycle states.                      | Legacy tables are untouched. Old readers keep using their existing tables.                 |
| `payment_events`                 | Append-only public event projection, unique per `(source_transaction_hash, source_event_index)` for idempotent indexing. | Never stores private terms, evidence, signed envelopes, or secrets.                        |
| `payment_pact_legacy_projection` | Read-only mapping of `funding_state` to legacy `Pending`/`Fulfilled`/`Late`/`NULL`.                                      | Mirrors `status-mapping.md`: `refunded` and `cancelled` map to `NULL`, never a completion. |

Read paths must handle both states during rollout:

1. **Before 020**: no `payment_pacts` row exists. Serve the legacy read shape
   from existing tables, and do not infer a receipt from a legacy status.
2. **After 020, row missing**: treat the pact as legacy/unprojected. Do not
   create a payment row during a read.
3. **After 020, row present**: use `payment_pacts` for payment state; the
   projection view is only a legacy display adapter.

## Rollback and recovery strategy

The baseline is forward-only, but recovery is proven by keeping the rollback
script outside the auto-applied migrations directory and testing it against a
prior-schema snapshot.

1. **Before rollout**, capture:
   ```sh
   pg_dump --schema-only --file=prior-014-schema.sql "$DATABASE_URL"
   pg_dump --format=custom --file=prior-014-full.dump "$DATABASE_URL"
   ```
2. **If 020 fails during apply**, the runner transaction rolls back
   automatically. Fix the migration and deploy a new file; do not edit 020 after
   any environment has applied it.
3. **If 020 applied but must be reverted**, stop all writers, take a fresh
   backup, and reconcile any pending payment against canonical chain state.
   Then apply `backend/src/db/rollbacks/020_payment_schema_baseline_rollback.sql`
   manually:
   ```sh
   psql "$DATABASE_URL" -f backend/src/db/rollbacks/020_payment_schema_baseline_rollback.sql
   ```
   The script drops only the projection view, `payment_events`, and
   `payment_pacts`. Legacy tables and `schema_migrations` stay intact. Delete
   the 020 row from `schema_migrations` only if the schema is confirmed back at
   019 and the migration will be re-applied later.
4. **If the database is restored from the prior snapshot**, verify legacy
   tables and checksums match the snapshot, then roll forward again when ready.
5. **Prefer forward repair** once payment rows exist: add a new migration that
   fixes the schema and keeps existing rows. Do not drop persisted payment data
   while a payment may be pending.

## Deterministic snapshots and checks

- `backend/tests/fixtures/payment-schema-prior-014.json` records every legacy
  migration filename and SHA-256 checksum, plus the legacy table names present
  before 020.
- `backend/src/db/paymentSchemaMigration.test.ts` verifies:
  - all prior migration checksums still match the snapshot;
  - migration 020 is purely additive and references no legacy table;
  - the rollback script removes only objects created by 020 and leaves legacy
    tables and migration history alone;
  - a simulated apply/recovery keeps the prior schema snapshot intact and
    round-trips the migration boundary.

Run the focused checks:

```sh
cd backend
node -r ts-node/register --test src/db/migrations.test.ts src/db/paymentSchemaMigration.test.ts
```

Note: this repository has no root `pnpm check` script or package manager lock
for pnpm; npm scripts and Node's test runner are the closest equivalents.
