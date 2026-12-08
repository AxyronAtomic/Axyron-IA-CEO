-- Outbox worker support (C02 Fase 1b)
-- Adds lease/retry columns used by queue worker store. Existing rows remain valid.

ALTER TABLE outbox_events ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 3;
ALTER TABLE outbox_events ADD COLUMN locked_at TEXT NULL;
ALTER TABLE outbox_events ADD COLUMN locked_by TEXT NULL;
ALTER TABLE outbox_events ADD COLUMN last_error TEXT NULL;
ALTER TABLE outbox_events ADD COLUMN processed_at TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_outbox_events_lock ON outbox_events(status, locked_by, locked_at);
