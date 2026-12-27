-- Manual rollback for 020_payment_schema_baseline.sql (PACT-020 / #399).
--
-- NOT auto-applied: runMigrations only scans src/db/migrations/*.sql.
-- Forward-only means this file is never added to that directory.
--
-- Preconditions:
--   1. Stop API, worker, and migration writers.
--   2. Capture a full backup and a schema-only snapshot of the current state.
--   3. Confirm no payment_pacts/payment_events row must be retained.
-- Do not run this while a payment could still be pending; reconcile canonical
-- chain state first.
--
-- Only objects created by migration 020 are removed. Legacy tables, views,
-- indexes, and the schema_migrations history are intentionally left intact.

DROP VIEW IF EXISTS payment_pact_legacy_projection;
DROP TABLE IF EXISTS payment_events;
DROP TABLE IF EXISTS payment_pacts;
