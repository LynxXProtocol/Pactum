-- PACT-075: private delivery/dispute evidence, encrypted at rest.
-- Rows hold AES-256-GCM ciphertext plus the per-evidence data key wrapped
-- by the deployment master key; plaintext and file names are never stored.
-- No foreign key is guessed while the payment-domain schema is undecided.
CREATE TABLE IF NOT EXISTS pact_evidence (
  id TEXT PRIMARY KEY,
  pact_id TEXT NOT NULL,
  uploader_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  content_type TEXT NOT NULL CHECK (
    content_type IN ('application/pdf', 'image/png', 'image/jpeg', 'text/plain')
  ),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  sha256 CHAR(64) NOT NULL,
  ciphertext BYTEA NOT NULL,
  iv BYTEA NOT NULL,
  auth_tag BYTEA NOT NULL,
  wrapped_data_key BYTEA NOT NULL,
  wrap_iv BYTEA NOT NULL,
  wrap_auth_tag BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (pact_id, uploader_id, version)
);
CREATE INDEX IF NOT EXISTS idx_pact_evidence_pact_id
  ON pact_evidence (pact_id);
