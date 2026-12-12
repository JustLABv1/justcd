CREATE TABLE pod_restart_history (
    application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    hour_start TIMESTAMPTZ NOT NULL,
    observed_at TIMESTAMPTZ NOT NULL,
    restarts BIGINT NOT NULL,
    PRIMARY KEY (application_id, hour_start)
);
