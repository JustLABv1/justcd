-- Application owners are workspace members who are responsible for one
-- application. Ownership never grants workspace permissions; approval rules
-- can name owners as approvers and require a minimum number of their approvals.
-- The table deliberately has no id column: application queries select owners
-- through a correlated subquery that refers to the outer applications.id.
CREATE TABLE application_owners (
    application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (application_id, user_id)
);
CREATE INDEX application_owners_user_idx ON application_owners(user_id);

-- manual: owners are edited in JustCD. repository: justcd.yaml defines them and
-- every change waits for an owner proposal to be approved.
ALTER TABLE applications
    ADD COLUMN owners_source TEXT NOT NULL DEFAULT 'manual' CHECK (owners_source IN ('manual', 'repository')),
    ADD COLUMN repository_approval_policy JSONB,
    -- justcd.yaml owner references that matched no active workspace member.
    ADD COLUMN owners_unresolved JSONB NOT NULL DEFAULT '[]'::jsonb;

-- A Git push can propose owners but cannot apply them: a workspace owner or a
-- current application owner must approve the exact proposed set.
CREATE TABLE application_owner_proposals (
    application_id TEXT PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
    user_ids JSONB NOT NULL,
    configuration_commit TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'rejected')),
    decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Snapshot of the owner part of a plan's approval rule.
ALTER TABLE plans ADD COLUMN owner_approval JSONB;
