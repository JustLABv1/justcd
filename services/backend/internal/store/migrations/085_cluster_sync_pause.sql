-- A paused cluster holds every deployment to it: automatic reconciliation stops
-- and queued operations wait until the cluster is resumed. Emergency schedule
-- overrides do not bypass it, because the cluster may be shared.
ALTER TABLE clusters
    ADD COLUMN sync_paused_at TIMESTAMPTZ,
    ADD COLUMN sync_paused_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN sync_pause_reason TEXT NOT NULL DEFAULT '';
