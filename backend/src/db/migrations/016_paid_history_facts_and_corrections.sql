-- Migration 016: Paid-history projected settlement facts and append-only
-- auditable reputation corrections (#506, #510).

CREATE TABLE IF NOT EXISTS paid_history_facts (
    subject                 VARCHAR(64) NOT NULL,
    pact_id                 VARCHAR(128) NOT NULL,
    record                  JSONB NOT NULL,
    original_record_hash    VARCHAR(64) NOT NULL,
    original_settlement_ref JSONB NOT NULL,
    projected_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (subject, pact_id)
);

CREATE INDEX IF NOT EXISTS idx_paid_history_facts_subject
    ON paid_history_facts (subject, projected_at DESC);

CREATE TABLE IF NOT EXISTS paid_history_corrections (
    correction_id           VARCHAR(64) PRIMARY KEY,
    subject                 VARCHAR(64) NOT NULL,
    pact_id                 VARCHAR(128) NOT NULL,
    version                 INTEGER NOT NULL,
    action                  VARCHAR(32) NOT NULL,
    reason                  TEXT NOT NULL,
    provenance              JSONB NOT NULL,
    original_settlement_ref JSONB NOT NULL,
    corrected_fields        JSONB,
    idempotency_key         VARCHAR(128),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (subject, pact_id, version),
    FOREIGN KEY (subject, pact_id) REFERENCES paid_history_facts(subject, pact_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_paid_history_corrections_idempotency
    ON paid_history_corrections (subject, pact_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_paid_history_corrections_subject_pact
    ON paid_history_corrections (subject, pact_id, version ASC);
