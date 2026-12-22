-- Inverse of 019_delivery_revisions.sql (PACT-079 / #430).
--
-- NOT auto-applied: runMigrations only scans src/db/migrations/*.sql. Apply
-- manually with `psql -f` only after exporting the three tables: dropping them
-- deletes the delivery history that buyer approval and settlement rely on.
-- Do not roll back while any pact has a delivery awaiting approval or release.

DROP TABLE IF EXISTS pact_delivery_approvals;
DROP TABLE IF EXISTS pact_delivery_revision_evidence;
DROP TABLE IF EXISTS pact_delivery_revisions;
DROP FUNCTION IF EXISTS pact_delivery_reject_mutation();
