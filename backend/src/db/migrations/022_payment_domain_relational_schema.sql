-- PACT-069: relational snapshots and audit references for accepted payments.
--
-- Depends on the additive PACT-020 payment_pacts/payment_events tables and the
-- PACT-079 pact_delivery_revisions table. Do not copy delivery history into a
-- second owner. The migration runner applies this file transactionally; any
-- missing dependency or invalid backfill fails the migration without partial
-- schema changes.
--
-- Amounts remain exact numeric base units (never floating point); identifiers
-- remain opaque strings. No terms text, evidence bytes, signatures, or secrets
-- are stored here.

DO $$
BEGIN
    IF to_regclass('payment_pacts') IS NULL OR to_regclass('payment_events') IS NULL THEN
        RAISE EXCEPTION 'PACT-069 requires the PACT-020 payment_pacts and payment_events tables';
    END IF;
    IF to_regclass('pact_delivery_revisions') IS NULL THEN
        RAISE EXCEPTION 'PACT-069 requires the PACT-079 pact_delivery_revisions table';
    END IF;
END;
$$;

ALTER TABLE payment_pacts
    ADD COLUMN IF NOT EXISTS current_version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS accepted_version INTEGER,
    ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;

ALTER TABLE payment_pacts
    ADD CONSTRAINT payment_pacts_current_version_positive
        CHECK (current_version > 0),
    ADD CONSTRAINT payment_pacts_accepted_version_valid
        CHECK (
            accepted_version IS NULL
            OR (accepted_version > 0 AND accepted_version <= current_version)
        );

CREATE TABLE IF NOT EXISTS payment_pact_versions (
    pact_id             VARCHAR(128) NOT NULL
                        REFERENCES payment_pacts (pact_id) ON DELETE RESTRICT,
    version             INTEGER NOT NULL CHECK (version > 0),
    terms_digest        CHAR(64) NOT NULL CHECK (terms_digest ~ '^[0-9a-f]{64}$'),
    amount_base_units   NUMERIC NOT NULL CHECK (
                            amount_base_units >= 0
                            AND amount_base_units = trunc(amount_base_units)
                            AND amount_base_units < 1e39
                        ),
    asset_code          VARCHAR(16) NOT NULL CHECK (length(asset_code) BETWEEN 1 AND 16),
    asset_issuer        VARCHAR(64),
    network             VARCHAR(32) NOT NULL CHECK (length(network) BETWEEN 1 AND 32),
    due_at              TIMESTAMPTZ NOT NULL,
    accepted_at         TIMESTAMPTZ,
    recorded_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (pact_id, version),
    UNIQUE (pact_id, version, terms_digest)
);

INSERT INTO payment_pact_versions (
    pact_id, version, terms_digest, amount_base_units, asset_code,
    asset_issuer, network, due_at, accepted_at, recorded_at
)
SELECT
    pact_id, current_version, terms_digest, amount_base_units, asset_code,
    asset_issuer, network, due_at,
    accepted_at,
    created_at
FROM payment_pacts
ON CONFLICT (pact_id, version) DO NOTHING;

UPDATE payment_pacts
SET accepted_version = current_version
WHERE agreement_state = 'accepted' AND accepted_version IS NULL;

ALTER TABLE payment_pacts
    ADD CONSTRAINT payment_pacts_current_version_fk
        FOREIGN KEY (pact_id, current_version)
        REFERENCES payment_pact_versions (pact_id, version)
        DEFERRABLE INITIALLY DEFERRED,
    ADD CONSTRAINT payment_pacts_accepted_version_fk
        FOREIGN KEY (pact_id, accepted_version)
        REFERENCES payment_pact_versions (pact_id, version)
        DEFERRABLE INITIALLY DEFERRED,
    ADD CONSTRAINT payment_pacts_accepted_version_required
        CHECK (agreement_state <> 'accepted' OR accepted_version IS NOT NULL);

CREATE TABLE IF NOT EXISTS payment_pact_parties (
    pact_id         VARCHAR(128) NOT NULL,
    version         INTEGER NOT NULL,
    party_role      VARCHAR(16) NOT NULL
                    CHECK (party_role IN ('buyer', 'seller', 'resolver')),
    party_address   VARCHAR(64) NOT NULL
                    CHECK (length(trim(party_address)) BETWEEN 1 AND 64),
    recorded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (pact_id, version, party_role),
    UNIQUE (pact_id, version, party_address),
    UNIQUE (pact_id, version, party_role, party_address),
    FOREIGN KEY (pact_id, version)
        REFERENCES payment_pact_versions (pact_id, version) ON DELETE RESTRICT
);

INSERT INTO payment_pact_parties (pact_id, version, party_role, party_address, recorded_at)
SELECT p.pact_id, p.current_version, party.party_role, party.party_address, p.created_at
FROM payment_pacts AS p
CROSS JOIN LATERAL (
    VALUES ('buyer', p.buyer), ('seller', p.seller), ('resolver', p.resolver)
) AS party(party_role, party_address)
WHERE party.party_address IS NOT NULL
ON CONFLICT (pact_id, version, party_role) DO NOTHING;

CREATE TABLE IF NOT EXISTS payment_escrow_bindings (
    binding_id          VARCHAR(256) PRIMARY KEY
                        CHECK (length(trim(binding_id)) BETWEEN 1 AND 256),
    pact_id             VARCHAR(128) NOT NULL,
    version             INTEGER NOT NULL,
    terms_digest        CHAR(64) NOT NULL CHECK (terms_digest ~ '^[0-9a-f]{64}$'),
    network             VARCHAR(32) NOT NULL CHECK (length(network) BETWEEN 1 AND 32),
    escrow_address      VARCHAR(128) NOT NULL
                        CHECK (length(trim(escrow_address)) BETWEEN 1 AND 128),
    binding_reference   VARCHAR(256) NOT NULL
                        CHECK (length(trim(binding_reference)) BETWEEN 1 AND 256),
    provider_version    VARCHAR(64),
    bound_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (pact_id, version),
    UNIQUE (network, escrow_address, binding_reference),
    FOREIGN KEY (pact_id, version, terms_digest)
        REFERENCES payment_pact_versions (pact_id, version, terms_digest)
        ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS payment_attempts (
    attempt_id          VARCHAR(128) PRIMARY KEY
                        CHECK (length(trim(attempt_id)) BETWEEN 1 AND 128),
    pact_id             VARCHAR(128) NOT NULL,
    version             INTEGER NOT NULL,
    actor_role          VARCHAR(16) NOT NULL
                        CHECK (actor_role IN ('buyer', 'seller', 'resolver')),
    actor_address       VARCHAR(64) NOT NULL
                        CHECK (length(trim(actor_address)) BETWEEN 1 AND 64),
    operation           VARCHAR(16) NOT NULL
                        CHECK (operation IN ('fund', 'release', 'refund', 'cancel')),
    attempt_number      INTEGER NOT NULL CHECK (attempt_number > 0),
    idempotency_key     VARCHAR(128) NOT NULL
                        CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
    request_fingerprint CHAR(64) NOT NULL
                        CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
    amount_base_units   NUMERIC NOT NULL CHECK (
                            amount_base_units >= 0
                            AND amount_base_units = trunc(amount_base_units)
                            AND amount_base_units < 1e39
                        ),
    network             VARCHAR(32) NOT NULL CHECK (length(network) BETWEEN 1 AND 32),
    status              VARCHAR(16) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'submitted', 'confirmed', 'failed', 'unknown')),
    transaction_hash    VARCHAR(128),
    error_code          VARCHAR(64)
                        CHECK (error_code IS NULL OR error_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
    submitted_at        TIMESTAMPTZ,
    completed_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (pact_id, attempt_id),
    UNIQUE (pact_id, operation, attempt_number),
    UNIQUE (pact_id, operation, idempotency_key),
    FOREIGN KEY (pact_id, version)
        REFERENCES payment_pact_versions (pact_id, version) ON DELETE RESTRICT,
    FOREIGN KEY (pact_id, version, actor_role, actor_address)
        REFERENCES payment_pact_parties (pact_id, version, party_role, party_address)
        ON DELETE RESTRICT,
    CHECK (
        (operation = 'cancel' AND amount_base_units = 0)
        OR (operation <> 'cancel' AND amount_base_units > 0)
    ),
    CHECK (status <> 'submitted' OR submitted_at IS NOT NULL),
    CHECK (
        (status IN ('confirmed', 'failed') AND completed_at IS NOT NULL)
        OR (status NOT IN ('confirmed', 'failed') AND completed_at IS NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_attempts_network_transaction
    ON payment_attempts (network, transaction_hash)
    WHERE transaction_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_attempts_pact_created
    ON payment_attempts (pact_id, created_at DESC, attempt_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_events_pact_event
    ON payment_events (pact_id, event_id);

CREATE TABLE IF NOT EXISTS payment_audit_references (
    audit_reference_id  VARCHAR(128) PRIMARY KEY
                        CHECK (length(trim(audit_reference_id)) BETWEEN 1 AND 128),
    pact_id             VARCHAR(128) NOT NULL
                        REFERENCES payment_pacts (pact_id) ON DELETE RESTRICT,
    source_kind         VARCHAR(24) NOT NULL
                        CHECK (source_kind IN ('attempt', 'event', 'delivery_revision')),
    attempt_id          VARCHAR(128),
    event_id            BIGINT,
    delivery_revision   INTEGER,
    reference_kind      VARCHAR(32) NOT NULL
                        CHECK (reference_kind ~ '^[a-z][a-z0-9_]{0,31}$'),
    reference_id        VARCHAR(256) NOT NULL
                        CHECK (length(trim(reference_id)) BETWEEN 1 AND 256),
    reference_digest    CHAR(64)
                        CHECK (reference_digest IS NULL OR reference_digest ~ '^[0-9a-f]{64}$'),
    recorded_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (source_kind = 'attempt' AND attempt_id IS NOT NULL
            AND event_id IS NULL AND delivery_revision IS NULL)
        OR (source_kind = 'event' AND attempt_id IS NULL
            AND event_id IS NOT NULL AND delivery_revision IS NULL)
        OR (source_kind = 'delivery_revision' AND attempt_id IS NULL
            AND event_id IS NULL AND delivery_revision IS NOT NULL
            AND delivery_revision > 0)
    ),
    FOREIGN KEY (pact_id, attempt_id)
        REFERENCES payment_attempts (pact_id, attempt_id) ON DELETE RESTRICT,
    FOREIGN KEY (pact_id, event_id)
        REFERENCES payment_events (pact_id, event_id) ON DELETE RESTRICT,
    FOREIGN KEY (pact_id, delivery_revision)
        REFERENCES pact_delivery_revisions (pact_id, revision) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_audit_attempt_reference
    ON payment_audit_references (pact_id, attempt_id, reference_kind, reference_id)
    WHERE attempt_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_audit_event_reference
    ON payment_audit_references (pact_id, event_id, reference_kind, reference_id)
    WHERE event_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_audit_delivery_reference
    ON payment_audit_references (
        pact_id, delivery_revision, reference_kind, reference_id
    )
    WHERE delivery_revision IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'pact_delivery_revisions_payment_pact_fk'
          AND conrelid = 'pact_delivery_revisions'::regclass
    ) THEN
        ALTER TABLE pact_delivery_revisions
            ADD CONSTRAINT pact_delivery_revisions_payment_pact_fk
            FOREIGN KEY (pact_id)
            REFERENCES payment_pacts (pact_id)
            ON DELETE RESTRICT
            NOT VALID;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION payment_domain_reject_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Payment-domain record in % is append-only', TG_TABLE_NAME
        USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION payment_domain_guard_attempt_update()
RETURNS TRIGGER AS $$
BEGIN
    IF ROW(
        NEW.attempt_id, NEW.pact_id, NEW.version, NEW.actor_role, NEW.actor_address,
        NEW.operation, NEW.attempt_number, NEW.idempotency_key, NEW.request_fingerprint,
        NEW.amount_base_units, NEW.network, NEW.created_at
    ) IS DISTINCT FROM ROW(
        OLD.attempt_id, OLD.pact_id, OLD.version, OLD.actor_role, OLD.actor_address,
        OLD.operation, OLD.attempt_number, OLD.idempotency_key, OLD.request_fingerprint,
        OLD.amount_base_units, OLD.network, OLD.created_at
    ) THEN
        RAISE EXCEPTION 'Payment attempt identity and request are immutable'
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;

    IF OLD.status IN ('confirmed', 'failed') THEN
        RAISE EXCEPTION 'Terminal payment attempts cannot be modified'
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
        (OLD.status = 'pending' AND NEW.status IN ('submitted', 'failed', 'unknown'))
        OR (OLD.status = 'submitted' AND NEW.status IN ('confirmed', 'failed', 'unknown'))
        OR (OLD.status = 'unknown' AND NEW.status IN ('submitted', 'confirmed', 'failed'))
    ) THEN
        RAISE EXCEPTION 'Invalid payment attempt state transition'
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;

    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION payment_domain_require_accepted_escrow_version()
RETURNS TRIGGER AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM payment_pact_versions AS version
        JOIN payment_pacts AS pact ON pact.pact_id = version.pact_id
        WHERE version.pact_id = NEW.pact_id
          AND version.version = NEW.version
          AND version.terms_digest = NEW.terms_digest
          AND pact.agreement_state = 'accepted'
          AND pact.accepted_version = NEW.version
    ) THEN
        RAISE EXCEPTION 'Escrow binding must reference the accepted payment version'
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION payment_domain_require_accepted_attempt_version()
RETURNS TRIGGER AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM payment_pact_versions AS version
        JOIN payment_pacts AS pact ON pact.pact_id = version.pact_id
        WHERE version.pact_id = NEW.pact_id
          AND version.version = NEW.version
          AND pact.agreement_state = 'accepted'
          AND pact.accepted_version = NEW.version
    ) THEN
        RAISE EXCEPTION 'Payment attempt must reference the accepted payment version'
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER payment_escrow_bindings_accepted_version
    BEFORE INSERT ON payment_escrow_bindings
    FOR EACH ROW EXECUTE FUNCTION payment_domain_require_accepted_escrow_version();

CREATE TRIGGER payment_attempts_accepted_version
    BEFORE INSERT ON payment_attempts
    FOR EACH ROW EXECUTE FUNCTION payment_domain_require_accepted_attempt_version();

CREATE TRIGGER payment_pact_versions_append_only
    BEFORE UPDATE OR DELETE ON payment_pact_versions
    FOR EACH ROW EXECUTE FUNCTION payment_domain_reject_mutation();

CREATE TRIGGER payment_pact_parties_append_only
    BEFORE UPDATE OR DELETE ON payment_pact_parties
    FOR EACH ROW EXECUTE FUNCTION payment_domain_reject_mutation();

CREATE TRIGGER payment_escrow_bindings_append_only
    BEFORE UPDATE OR DELETE ON payment_escrow_bindings
    FOR EACH ROW EXECUTE FUNCTION payment_domain_reject_mutation();

CREATE TRIGGER payment_audit_references_append_only
    BEFORE UPDATE OR DELETE ON payment_audit_references
    FOR EACH ROW EXECUTE FUNCTION payment_domain_reject_mutation();

CREATE TRIGGER payment_attempts_state_guard
    BEFORE UPDATE ON payment_attempts
    FOR EACH ROW EXECUTE FUNCTION payment_domain_guard_attempt_update();

CREATE TRIGGER payment_attempts_no_delete
    BEFORE DELETE ON payment_attempts
    FOR EACH ROW EXECUTE FUNCTION payment_domain_reject_mutation();
