-- Migration 012: Profile export, visibility settings, and app-data deletion controls (PACT-129 / Issue #461)
--
-- Separates mutable app-hosted profile/pact metadata (which users can restrict or delete)
-- from immutable Stellar/Soroban on-chain evidence references.

CREATE TABLE IF NOT EXISTS user_profile_settings (
  address                   TEXT PRIMARY KEY,
  display_name              TEXT,
  visibility                TEXT NOT NULL DEFAULT 'private'
                              CHECK (visibility IN ('private', 'counterparties_only', 'public')),
  allow_public_profile      BOOLEAN NOT NULL DEFAULT FALSE,
  allow_reputation_indexing BOOLEAN NOT NULL DEFAULT TRUE,
  data_deleted_at           TIMESTAMPTZ,
  version                   INTEGER NOT NULL DEFAULT 1,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pact_app_metadata (
  pact_id                TEXT NOT NULL,
  owner_address          TEXT NOT NULL,
  counterparty_address   TEXT NOT NULL,
  role                   TEXT NOT NULL CHECK (role IN ('issuer', 'counterparty')),
  asset_code             TEXT NOT NULL,
  asset_contract         TEXT,
  exact_amount_raw       TEXT NOT NULL,
  asset_decimals         INTEGER NOT NULL DEFAULT 7 CHECK (asset_decimals >= 0 AND asset_decimals <= 18),
  status                 TEXT NOT NULL,
  due_at                 TIMESTAMPTZ,
  app_notes              TEXT,
  chain_tx_hash          TEXT,
  chain_ledger_sequence  BIGINT,
  deleted_from_app_at    TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (pact_id, owner_address)
);

CREATE INDEX IF NOT EXISTS idx_pact_app_metadata_owner
  ON pact_app_metadata (owner_address, created_at DESC, pact_id DESC);

CREATE INDEX IF NOT EXISTS idx_pact_app_metadata_counterparty
  ON pact_app_metadata (owner_address, counterparty_address);

CREATE TABLE IF NOT EXISTS profile_deletion_audit (
  idempotency_key          TEXT PRIMARY KEY,
  address                  TEXT NOT NULL,
  app_records_deleted      INTEGER NOT NULL DEFAULT 0,
  chain_evidence_preserved INTEGER NOT NULL DEFAULT 0,
  requested_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_profile_deletion_audit_address
  ON profile_deletion_audit (address, completed_at DESC);
