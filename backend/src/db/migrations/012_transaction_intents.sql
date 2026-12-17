-- PACT-072: append-only unsigned transaction intents and confirmed observations.
-- No foreign key is guessed while the payment-domain schema is undecided.
CREATE TABLE IF NOT EXISTS pact_transaction_intents (
  id BIGSERIAL PRIMARY KEY,
  actor TEXT NOT NULL,
  pact_id TEXT NOT NULL,
  action TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_fingerprint CHAR(64) NOT NULL,
  unsigned_envelope TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (actor, pact_id, action, idempotency_key)
);
CREATE TABLE IF NOT EXISTS pact_transaction_outcomes (
  intent_id BIGINT PRIMARY KEY REFERENCES pact_transaction_intents(id),
  transaction_hash CHAR(64) NOT NULL UNIQUE,
  ledger BIGINT NOT NULL CHECK (ledger > 0),
  outcome TEXT NOT NULL CHECK (outcome IN ('confirmed', 'failed')),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
