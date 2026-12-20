-- Migration 014: Dispute evidence submissions, append-only decision rationales,
-- and resolver allocation commands (PACT-081 / #432).
--
-- Security & immutability guarantees:
-- - Evidence metadata never stores plaintext bytes or file names (ciphertext lives
--   encrypted at rest in `pact_evidence` from PACT-075 / 013_evidence.sql).
-- - Decision rationales are strictly append-only (enforced by trigger) and hash-chained
--   per pact via `(sequence, previous_digest, rationale_digest)`.
-- - Resolver allocations are immutable once committed and bounded to one per pact.

CREATE TABLE IF NOT EXISTS pact_dispute_states (
    pact_id            VARCHAR(64) PRIMARY KEY REFERENCES pacts(id) ON DELETE CASCADE,
    status             VARCHAR(32) NOT NULL CHECK (status IN ('active', 'resolved')),
    opened_by          VARCHAR(64) NOT NULL,
    opened_reason_hash CHAR(64) NOT NULL,
    fee_recipient      VARCHAR(64),
    fixed_fee_minor    BIGINT NOT NULL DEFAULT 0 CHECK (fixed_fee_minor >= 0),
    opened_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at        TIMESTAMPTZ,
    resolution_digest  CHAR(64)
);

CREATE TABLE IF NOT EXISTS pact_dispute_evidence_submissions (
    id                  VARCHAR(64) PRIMARY KEY,
    pact_id             VARCHAR(64) NOT NULL REFERENCES pacts(id) ON DELETE CASCADE,
    evidence_id         TEXT NOT NULL,
    uploader_role       VARCHAR(16) NOT NULL CHECK (uploader_role IN ('buyer', 'seller')),
    uploader_address    VARCHAR(64) NOT NULL,
    version             INTEGER NOT NULL CHECK (version > 0),
    content_type        TEXT NOT NULL CHECK (
        content_type IN ('application/pdf', 'image/png', 'image/jpeg', 'text/plain')
    ),
    size_bytes          BIGINT NOT NULL CHECK (size_bytes > 0),
    sha256              CHAR(64) NOT NULL,
    idempotency_key     VARCHAR(128) NOT NULL,
    payload_fingerprint CHAR(64) NOT NULL,
    submitted_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (pact_id, uploader_address, version),
    UNIQUE (pact_id, uploader_address, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_pact_dispute_evidence_pact
    ON pact_dispute_evidence_submissions (pact_id, submitted_at ASC);

CREATE TABLE IF NOT EXISTS pact_dispute_rationales (
    id                  VARCHAR(64) PRIMARY KEY,
    pact_id             VARCHAR(64) NOT NULL REFERENCES pacts(id) ON DELETE CASCADE,
    sequence            INTEGER NOT NULL CHECK (sequence > 0),
    resolver_address    VARCHAR(64) NOT NULL,
    outcome_kind        VARCHAR(32) NOT NULL CHECK (
        outcome_kind IN ('note', 'paid', 'refunded', 'split_resolved', 'cancelled')
    ),
    rationale_digest    CHAR(64) NOT NULL,
    previous_digest     CHAR(64),
    rationale_summary   TEXT NOT NULL CHECK (length(trim(rationale_summary)) > 0),
    idempotency_key     VARCHAR(128) NOT NULL,
    payload_fingerprint CHAR(64) NOT NULL,
    recorded_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (pact_id, sequence),
    UNIQUE (pact_id, resolver_address, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_pact_dispute_rationales_pact
    ON pact_dispute_rationales (pact_id, sequence ASC);

CREATE TABLE IF NOT EXISTS pact_resolver_allocations (
    id                  VARCHAR(64) PRIMARY KEY,
    pact_id             VARCHAR(64) NOT NULL UNIQUE REFERENCES pacts(id) ON DELETE CASCADE,
    resolver_address    VARCHAR(64) NOT NULL,
    seller_recipient    VARCHAR(64) NOT NULL,
    buyer_recipient     VARCHAR(64) NOT NULL,
    fee_recipient       VARCHAR(64),
    seller_amount_minor BIGINT NOT NULL CHECK (seller_amount_minor >= 0),
    buyer_amount_minor  BIGINT NOT NULL CHECK (buyer_amount_minor >= 0),
    fixed_fee_minor     BIGINT NOT NULL CHECK (fixed_fee_minor >= 0),
    total_amount_minor  BIGINT NOT NULL CHECK (
        total_amount_minor = seller_amount_minor + buyer_amount_minor + fixed_fee_minor
    ),
    outcome_kind        VARCHAR(32) NOT NULL CHECK (
        outcome_kind IN ('paid', 'refunded', 'split_resolved', 'cancelled')
    ),
    rationale_id        VARCHAR(64) NOT NULL REFERENCES pact_dispute_rationales(id),
    rationale_digest    CHAR(64) NOT NULL,
    allocation_digest   CHAR(64) NOT NULL,
    idempotency_key     VARCHAR(128) NOT NULL,
    payload_fingerprint CHAR(64) NOT NULL,
    allocated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (pact_id, resolver_address, idempotency_key)
);

CREATE OR REPLACE FUNCTION pactum_reject_append_only_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Append-only dispute record in % cannot be modified or deleted', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_pact_dispute_rationales_immutable ON pact_dispute_rationales;
CREATE TRIGGER trg_pact_dispute_rationales_immutable
    BEFORE UPDATE OR DELETE ON pact_dispute_rationales
    FOR EACH ROW EXECUTE FUNCTION pactum_reject_append_only_mutation();

DROP TRIGGER IF EXISTS trg_pact_resolver_allocations_immutable ON pact_resolver_allocations;
CREATE TRIGGER trg_pact_resolver_allocations_immutable
    BEFORE UPDATE OR DELETE ON pact_resolver_allocations
    FOR EACH ROW EXECUTE FUNCTION pactum_reject_append_only_mutation();
