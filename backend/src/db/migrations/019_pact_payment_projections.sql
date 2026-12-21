-- Migration 019: Projected payment state and idempotent escrow/registry event log (PACT-073 / #427).
--
-- Design notes:
-- - Forward-only additive migration; does not alter `pacts` or `indexer_checkpoint`.
-- - `pact_payment_events` enforces global event identity uniqueness at the persistence
--   boundary (`event_identity` PRIMARY KEY) and records `payload_digest` so conflicting
--   payloads for the same identity are detected and rejected.
-- - `pact_payment_projections` stores the latest canonical payment state per pact and is
--   updated inside the same PostgreSQL transaction as `indexer_checkpoint`.

CREATE TABLE IF NOT EXISTS pact_payment_events (
    event_identity  TEXT PRIMARY KEY,
    source          TEXT NOT NULL CHECK (source IN ('registry', 'provider')),
    schema_version  TEXT NOT NULL,
    pact_id         VARCHAR(64) NOT NULL,
    operation_id    TEXT NOT NULL,
    event_kind      TEXT NOT NULL,
    payload_digest  CHAR(64) NOT NULL,
    ledger_sequence BIGINT NOT NULL CHECK (ledger_sequence > 0),
    ledger_hash     TEXT,
    tx_hash         TEXT,
    amount_stroops  TEXT NOT NULL,
    asset_code      TEXT,
    asset_issuer    TEXT,
    applied_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pact_payment_events_pact_ledger
    ON pact_payment_events (pact_id, ledger_sequence DESC);

CREATE TABLE IF NOT EXISTS pact_payment_projections (
    pact_id             VARCHAR(64) PRIMARY KEY,
    payment_state       TEXT NOT NULL CHECK (
        payment_state IN (
            'draft',
            'awaiting_funding',
            'funding_pending',
            'funded',
            'released',
            'refunded',
            'cancelled'
        )
    ),
    escrow_status       TEXT NOT NULL,
    amount_stroops      TEXT NOT NULL,
    asset_code          TEXT,
    asset_issuer        TEXT,
    escrow_address      TEXT,
    buyer               VARCHAR(64),
    seller              VARCHAR(64),
    last_event_identity TEXT NOT NULL REFERENCES pact_payment_events(event_identity),
    last_event_ledger   BIGINT NOT NULL CHECK (last_event_ledger > 0),
    last_operation_id   TEXT NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pact_payment_projections_state_updated
    ON pact_payment_projections (payment_state, updated_at DESC);
