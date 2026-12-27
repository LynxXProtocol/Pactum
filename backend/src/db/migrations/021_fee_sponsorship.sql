CREATE TABLE IF NOT EXISTS fee_sponsorship_requests (
    inner_hash CHAR(64) PRIMARY KEY,
    account VARCHAR(56) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'reserved'
        CHECK (status IN ('reserved', 'pending', 'success', 'failed')),
    fee_bump_hash CHAR(64),
    fee_bump_xdr TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fee_sponsorship_account_created
    ON fee_sponsorship_requests (account, created_at DESC);
