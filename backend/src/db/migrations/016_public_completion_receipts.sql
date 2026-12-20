-- Consent links contain no agreement terms. Revocation is permanent for a link.
CREATE TABLE IF NOT EXISTS public_completion_receipts (
  token TEXT PRIMARY KEY,
  owner_address TEXT NOT NULL,
  pact_id TEXT NOT NULL,
  evidence_fingerprint TEXT NOT NULL,
  consent_version TEXT NOT NULL CHECK (consent_version = 'pact-public-receipt.v1'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_public_receipts_active
  ON public_completion_receipts(owner_address, pact_id) WHERE revoked_at IS NULL;
