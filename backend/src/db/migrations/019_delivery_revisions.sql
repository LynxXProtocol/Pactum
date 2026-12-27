-- PACT-079 (#430): durable delivery revisions, their evidence links and buyer
-- approvals. Only ids, digests, sizes, content types and timestamps are stored:
-- work artifacts, evidence bytes, file names and private terms never are.
--
-- Rows are append-only. A revision points at the revision before it, so prior
-- revision references are kept by the schema itself, and the trigger below
-- rejects UPDATE and DELETE.
--
-- No foreign key is guessed to a pact table or to pact_evidence while the
-- payment-domain schema (PACT-069) and the evidence store wiring (PACT-075) are
-- undecided; the API checks evidence ownership before linking it.

CREATE TABLE IF NOT EXISTS pact_delivery_revisions (
  pact_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  seller TEXT NOT NULL,
  content_digest CHAR(64) NOT NULL CHECK (content_digest ~ '^[0-9a-f]{64}$'),
  evidence_digest CHAR(64) NOT NULL CHECK (evidence_digest ~ '^[0-9a-f]{64}$'),
  previous_revision INTEGER,
  previous_content_digest CHAR(64),
  idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
  submitted_at BIGINT NOT NULL CHECK (submitted_at >= 0),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (pact_id, revision),
  UNIQUE (pact_id, idempotency_key),
  -- Written so that no branch can evaluate to NULL (a NULL CHECK passes).
  CHECK (
    (revision = 1 AND previous_revision IS NULL AND previous_content_digest IS NULL)
    OR (
      revision > 1
      AND previous_revision IS NOT NULL
      AND previous_revision = revision - 1
      AND previous_content_digest IS NOT NULL
      AND previous_content_digest ~ '^[0-9a-f]{64}$'
    )
  ),
  FOREIGN KEY (pact_id, previous_revision)
    REFERENCES pact_delivery_revisions (pact_id, revision)
);

CREATE TABLE IF NOT EXISTS pact_delivery_revision_evidence (
  pact_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  evidence_id TEXT NOT NULL,
  evidence_version INTEGER NOT NULL CHECK (evidence_version > 0),
  sha256 CHAR(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  PRIMARY KEY (pact_id, revision, evidence_id),
  FOREIGN KEY (pact_id, revision)
    REFERENCES pact_delivery_revisions (pact_id, revision)
);

CREATE INDEX IF NOT EXISTS idx_pact_delivery_revision_evidence_evidence_id
  ON pact_delivery_revision_evidence (evidence_id);

CREATE TABLE IF NOT EXISTS pact_delivery_approvals (
  pact_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  content_digest CHAR(64) NOT NULL CHECK (content_digest ~ '^[0-9a-f]{64}$'),
  buyer TEXT NOT NULL,
  approved_at BIGINT NOT NULL CHECK (approved_at >= 0),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (pact_id, revision),
  FOREIGN KEY (pact_id, revision)
    REFERENCES pact_delivery_revisions (pact_id, revision)
);

CREATE OR REPLACE FUNCTION pact_delivery_reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'pact delivery history is append-only (% on %)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS pact_delivery_revisions_append_only ON pact_delivery_revisions;
CREATE TRIGGER pact_delivery_revisions_append_only
  BEFORE UPDATE OR DELETE ON pact_delivery_revisions
  FOR EACH ROW EXECUTE FUNCTION pact_delivery_reject_mutation();

DROP TRIGGER IF EXISTS pact_delivery_revision_evidence_append_only ON pact_delivery_revision_evidence;
CREATE TRIGGER pact_delivery_revision_evidence_append_only
  BEFORE UPDATE OR DELETE ON pact_delivery_revision_evidence
  FOR EACH ROW EXECUTE FUNCTION pact_delivery_reject_mutation();

DROP TRIGGER IF EXISTS pact_delivery_approvals_append_only ON pact_delivery_approvals;
CREATE TRIGGER pact_delivery_approvals_append_only
  BEFORE UPDATE OR DELETE ON pact_delivery_approvals
  FOR EACH ROW EXECUTE FUNCTION pact_delivery_reject_mutation();
