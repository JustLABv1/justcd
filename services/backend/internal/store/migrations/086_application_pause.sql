-- A deliberate pause set by a person. Unlike auto_sync_paused, which JustCD also
-- sets after failures, rollbacks and cancellations, a paused application holds
-- every deployment and is left out of health statistics until it is resumed.
ALTER TABLE applications
    ADD COLUMN paused_at TIMESTAMPTZ,
    ADD COLUMN paused_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN pause_reason TEXT NOT NULL DEFAULT '';
