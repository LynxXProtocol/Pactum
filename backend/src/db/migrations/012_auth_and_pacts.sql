-- Migration 012: Authentication challenges, account links, revoked sessions,
-- and versioned Payment Pact drafts + high-entropy revocable invitations (#495, #496).

CREATE TABLE IF NOT EXISTS auth_challenges (
    challenge_id VARCHAR(64) PRIMARY KEY,
    address      VARCHAR(64) NOT NULL,
    purpose      VARCHAR(32) NOT NULL,
    nonce        VARCHAR(128) NOT NULL,
    context      VARCHAR(256),
    message      TEXT NOT NULL,
    issued_at    TIMESTAMPTZ NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL,
    used_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_auth_challenges_address_expires
    ON auth_challenges (address, expires_at DESC);

CREATE TABLE IF NOT EXISTS account_links (
    linked_address  VARCHAR(64) PRIMARY KEY,
    primary_address VARCHAR(64) NOT NULL,
    verified_at     TIMESTAMPTZ NOT NULL,
    revoked_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_account_links_primary
    ON account_links (primary_address) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS revoked_sessions (
    session_id VARCHAR(64) PRIMARY KEY,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS pacts (
    id               VARCHAR(64) PRIMARY KEY,
    seller           VARCHAR(64) NOT NULL,
    buyer            VARCHAR(64),
    resolver         VARCHAR(64),
    status           VARCHAR(32) NOT NULL,
    current_version  INTEGER NOT NULL DEFAULT 1,
    accepted_version INTEGER,
    terms_hash       VARCHAR(64) NOT NULL,
    terms            JSONB NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    accepted_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_pacts_seller ON pacts (seller, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pacts_buyer ON pacts (buyer, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pacts_resolver ON pacts (resolver, updated_at DESC);

CREATE TABLE IF NOT EXISTS pact_versions (
    pact_id    VARCHAR(64) NOT NULL REFERENCES pacts(id) ON DELETE CASCADE,
    version    INTEGER NOT NULL,
    terms      JSONB NOT NULL,
    terms_hash VARCHAR(64) NOT NULL,
    created_by VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    frozen     BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (pact_id, version)
);

CREATE TABLE IF NOT EXISTS pact_invitations (
    id             VARCHAR(64) PRIMARY KEY,
    pact_id        VARCHAR(64) NOT NULL REFERENCES pacts(id) ON DELETE CASCADE,
    version        INTEGER NOT NULL,
    terms_hash     VARCHAR(64) NOT NULL,
    token_hash     VARCHAR(64) NOT NULL UNIQUE,
    token_prefix   VARCHAR(16) NOT NULL,
    created_by     VARCHAR(64) NOT NULL,
    intended_buyer VARCHAR(64),
    expires_at     TIMESTAMPTZ NOT NULL,
    revoked_at     TIMESTAMPTZ,
    accepted_at    TIMESTAMPTZ,
    accepted_by    VARCHAR(64),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pact_invitations_pact
    ON pact_invitations (pact_id, created_at DESC);
