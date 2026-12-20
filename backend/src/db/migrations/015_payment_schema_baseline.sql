-- Migration 015: additive payment-domain schema baseline (PACT-020 / #399).
--
-- Forward-only. Historical migrations 001..014 are immutable and are not
-- edited here. Every statement below is additive: new objects use the
-- `payment_` prefix, do not alter or drop legacy tables, and use IF NOT EXISTS
-- so a retried migration is idempotent. There is deliberately no foreign key
-- to the legacy `pacts`/`commitment_index` tables because their ownership is
-- separate (PACT-009 / PACT-013); payment-domain relations own their own keys.
--
-- The migration runner (`timescale.ts`) applies this file in one transaction
-- and records its checksum in `schema_migrations`. Rollback is manual, from
-- `src/db/rollbacks/015_payment_schema_baseline_rollback.sql`, after the
-- recovery checks in docs/payment-pacts/payment-schema-migrations.md.

CREATE TABLE IF NOT EXISTS payment_pacts (
    pact_id                 VARCHAR(128) PRIMARY KEY,
    schema_version          VARCHAR(32) NOT NULL DEFAULT 'payment-schema.v1',
    agreement_state         VARCHAR(16) NOT NULL DEFAULT 'draft'
                            CHECK (agreement_state IN ('draft', 'accepted', 'cancelled')),
    funding_state           VARCHAR(24) NOT NULL DEFAULT 'draft'
                            CHECK (funding_state IN (
                                'draft',
                                'awaiting_funding',
                                'funding_pending',
                                'funded',
                                'released',
                                'refunded',
                                'cancelled'
                            )),
    lifecycle               VARCHAR(16) NOT NULL DEFAULT 'active'
                            CHECK (lifecycle IN ('active', 'frozen', 'closed')),
    buyer                   VARCHAR(64),
    seller                  VARCHAR(64),
    resolver                VARCHAR(64),
    terms_digest            CHAR(64) NOT NULL
                            CHECK (terms_digest ~ '^[0-9a-f]{64}$'),
    amount_base_units       NUMERIC(39, 0) NOT NULL
                            CHECK (amount_base_units >= 0),
    asset_code              VARCHAR(16) NOT NULL
                            CHECK (length(asset_code) BETWEEN 1 AND 16),
    asset_issuer            VARCHAR(64),
    network                 VARCHAR(32) NOT NULL
                            CHECK (length(network) BETWEEN 1 AND 32),
    due_at                  TIMESTAMPTZ NOT NULL,
    escrow_address          VARCHAR(64),
    accepted_policy_id      VARCHAR(128),
    accepted_policy_version INTEGER
                            CHECK (accepted_policy_version IS NULL
                                OR accepted_policy_version > 0),
    released_at             TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (buyer IS NULL OR length(buyer) > 0),
    CHECK (seller IS NULL OR length(seller) > 0),
    CHECK (resolver IS NULL OR length(resolver) > 0),
    CHECK ((accepted_policy_id IS NULL) = (accepted_policy_version IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_payment_pacts_seller_updated
    ON payment_pacts (seller, updated_at DESC)
    WHERE seller IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_pacts_buyer_updated
    ON payment_pacts (buyer, updated_at DESC)
    WHERE buyer IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_pacts_resolver_updated
    ON payment_pacts (resolver, updated_at DESC)
    WHERE resolver IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_pacts_funding_state
    ON payment_pacts (funding_state, updated_at DESC);

-- Append-only public payment projection events. Payloads must contain only
-- public on-chain data: no private terms, evidence, signatures, or secrets.
CREATE TABLE IF NOT EXISTS payment_events (
    event_id                BIGSERIAL PRIMARY KEY,
    pact_id                 VARCHAR(128) NOT NULL
                            REFERENCES payment_pacts (pact_id) ON DELETE RESTRICT,
    event_type              VARCHAR(64) NOT NULL
                            CHECK (length(event_type) > 0),
    source_transaction_hash CHAR(64) NOT NULL
                            CHECK (source_transaction_hash ~ '^[0-9a-f]{64}$'),
    source_event_index      INTEGER NOT NULL
                            CHECK (source_event_index >= 0),
    ledger_sequence         BIGINT
                            CHECK (ledger_sequence IS NULL OR ledger_sequence > 0),
    payload                 JSONB NOT NULL DEFAULT '{}'::jsonb
                            CHECK (jsonb_typeof(payload) = 'object'),
    observed_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (source_transaction_hash, source_event_index)
);

CREATE INDEX IF NOT EXISTS idx_payment_events_pact_observed
    ON payment_events (pact_id, observed_at DESC, event_id DESC);

-- Legacy readers can consume the additive payment projection without
-- querying the new state columns directly. `NULL` means the legacy vocabulary
-- cannot represent a completion (refunded/cancelled are not completions).
CREATE OR REPLACE VIEW payment_pact_legacy_projection AS
SELECT
    pact_id,
    funding_state,
    lifecycle,
    CASE funding_state
        WHEN 'released' THEN
            CASE
                WHEN released_at IS NOT NULL AND released_at > due_at THEN 'Late'
                ELSE 'Fulfilled'
            END
        WHEN 'refunded' THEN NULL
        WHEN 'cancelled' THEN NULL
        ELSE 'Pending'
    END AS legacy_status,
    updated_at
FROM payment_pacts;
