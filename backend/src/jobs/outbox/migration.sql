-- Durable Transactional Job Outbox Schema (Issue #500 / PACT-076)
-- PACT-084 (#435): scheduled deadline reminders and cancellable obsolete jobs.
-- Commits outbox jobs atomically alongside domain state transitions with
-- tenant-scoped deduplication, lease fencing, exponential backoff, and DLQ inspection.

CREATE TABLE IF NOT EXISTS job_outbox (
  id                TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL,
  job_type          TEXT NOT NULL,
  dedup_key         TEXT NOT NULL,
  settlement_id     TEXT,
  payload_json      JSONB NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'leased', 'completed', 'dead_letter', 'cancelled')),
  attempts          INT NOT NULL DEFAULT 0,
  max_attempts      INT NOT NULL DEFAULT 5,
  next_attempt_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_owner       TEXT,
  lease_token       TEXT,
  lease_expires_at  TIMESTAMPTZ,
  last_error        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at      TIMESTAMPTZ,
  CONSTRAINT uq_job_outbox_tenant_dedup UNIQUE (tenant_id, dedup_key)
);

CREATE INDEX IF NOT EXISTS idx_job_outbox_claimable
  ON job_outbox (status, next_attempt_at, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_job_outbox_tenant_status
  ON job_outbox (tenant_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_job_outbox_type_claimable
  ON job_outbox (job_type, status, next_attempt_at, lease_expires_at);

CREATE TABLE IF NOT EXISTS job_outbox_audit (
  id           TEXT PRIMARY KEY,
  job_id       TEXT NOT NULL REFERENCES job_outbox(id) ON DELETE CASCADE,
  tenant_id    TEXT NOT NULL,
  actor        TEXT NOT NULL,
  action       TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_job_outbox_audit_job
  ON job_outbox_audit (job_id, occurred_at DESC);

