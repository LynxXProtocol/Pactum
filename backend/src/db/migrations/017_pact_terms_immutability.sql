-- Migration 014: Immutable terms hash versioning and party snapshots (PACT-078 / issue #429)
--
-- Additive, forward-only changes. Existing rows keep NULL in the new columns and
-- are verified through the legacy hash fallback until they are next written.
-- No existing column or constraint is modified.

ALTER TABLE pacts
    ADD COLUMN IF NOT EXISTS terms_hash_version VARCHAR(32);

ALTER TABLE pact_versions
    ADD COLUMN IF NOT EXISTS terms_hash_version VARCHAR(32),
    ADD COLUMN IF NOT EXISTS seller VARCHAR(64),
    ADD COLUMN IF NOT EXISTS buyer VARCHAR(64),
    ADD COLUMN IF NOT EXISTS resolver VARCHAR(64);

ALTER TABLE pact_invitations
    ADD COLUMN IF NOT EXISTS terms_hash_version VARCHAR(32),
    ADD COLUMN IF NOT EXISTS seller VARCHAR(64),
    ADD COLUMN IF NOT EXISTS buyer VARCHAR(64),
    ADD COLUMN IF NOT EXISTS resolver VARCHAR(64);
