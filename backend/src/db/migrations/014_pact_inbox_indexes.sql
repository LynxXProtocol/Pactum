-- PACT-077: stable keyset pagination for the authenticated pact inbox.
--
-- Inbox pages order by (updated_at DESC, id DESC) using bytewise (C) ordering
-- for the id tie-break, matching the in-memory store and avoiding locale
-- differences for opaque identifiers. These indexes extend the original
-- role/address indexes from 012_auth_and_pacts.sql with the id sort key.
-- Payment/work projection filters remain an application boundary until the
-- PACT-069/PACT-073 schemas are persisted; no payment-owned tables are
-- modified here.

CREATE INDEX IF NOT EXISTS idx_pacts_seller_inbox
    ON pacts (seller, updated_at DESC, (id COLLATE "C") DESC);

CREATE INDEX IF NOT EXISTS idx_pacts_buyer_inbox
    ON pacts (buyer, updated_at DESC, (id COLLATE "C") DESC);

CREATE INDEX IF NOT EXISTS idx_pacts_resolver_inbox
    ON pacts (resolver, updated_at DESC, (id COLLATE "C") DESC);