-- PACT-091 / Issue #375: optional reminder consent and per-user timezone.
-- Required in-app settlement status is independent of optional email reminders.
CREATE TABLE IF NOT EXISTS user_notification_preferences (
 address VARCHAR(64) PRIMARY KEY,
 email_reminders_enabled BOOLEAN NOT NULL DEFAULT FALSE,
 timezone TEXT NOT NULL DEFAULT 'UTC',
 unsubscribe_token_hash CHAR(64) UNIQUE,
 unsubscribed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 CONSTRAINT user_notification_preferences_timezone_length CHECK(length(timezone) BETWEEN 1 AND 100)
);
CREATE INDEX IF NOT EXISTS idx_user_notification_preferences_email_enabled ON user_notification_preferences(updated_at DESC) WHERE email_reminders_enabled=TRUE;
