CREATE TABLE git_connection_tests (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES git_sources(id) ON DELETE CASCADE,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    succeeded BOOLEAN NOT NULL,
    revision TEXT NOT NULL,
    PRIMARY KEY (workspace_id, source_id, checked_at)
);
