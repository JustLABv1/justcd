package store

import (
	"context"
	"encoding/json"
	"time"
)

// Record only the outcome and resolved HEAD. Fetch errors may contain private URLs.
func (s *Store) RecordGitTest(ctx context.Context, workspace, source, revision string, succeeded bool, started time.Time) error {
	_, err := s.DB.ExecContext(ctx, `WITH prune AS (
 DELETE FROM git_connection_tests WHERE workspace_id=$1 AND source_id=$2 AND checked_at <=
 (SELECT checked_at FROM git_connection_tests WHERE workspace_id=$1 AND source_id=$2 ORDER BY checked_at DESC OFFSET 29 LIMIT 1))
 INSERT INTO git_connection_tests(workspace_id,source_id,revision,succeeded,checked_at) VALUES($1,$2,$3,$4,$5)`, workspace, source, revision, succeeded, started)
	return err
}

// ConnectionSummary is scoped to the consuming workspace, including on shared connections.
// A test from before a change to the URL, sharing agreement or credential is no longer evidence.
func (s *Store) ConnectionSummary(ctx context.Context, workspace string) (json.RawMessage, error) {
	var data json.RawMessage
	err := s.DB.QueryRowContext(ctx, `WITH sources AS (
 SELECT g.id,
 CASE WHEN g.workspace_id=$1 THEN g.credential_id ELSE sh.credential_id END AS credential,
 greatest(g.updated_at,sh.updated_at) AS changed
 FROM git_sources g LEFT JOIN workspace_git_source_shares sh ON sh.git_source_id=g.id AND sh.target_workspace_id=$1 AND sh.status='accepted'
 WHERE g.workspace_id=$1 OR sh.id IS NOT NULL
 ), targets AS (
 SELECT c.id FROM clusters c WHERE c.workspace_id IS NULL OR c.workspace_id=$1 OR EXISTS (
 SELECT 1 FROM workspace_cluster_shares sh WHERE sh.cluster_id=c.id AND sh.target_workspace_id=$1 AND sh.status='accepted')
 )
 SELECT jsonb_build_object(
 'apps',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'sourceId',source_id,'clusterId',cluster_id,'revision',revision,'namespaces',namespaces) ORDER BY name) FROM applications WHERE workspace_id=$1),'[]'),
 'profileLinks',coalesce((SELECT jsonb_agg(jsonb_build_object('credentialId',git_read_credential_id,'name',name))
 FROM publishing_profiles WHERE workspace_id=$1),'[]'),
 'statusLinks',coalesce((SELECT jsonb_agg(jsonb_build_object('credentialId',status_credential_id,'appId',application_id))
 FROM source_control_connections WHERE workspace_id=$1 AND status_credential_id IS NOT NULL),'[]'),
 'git',coalesce((SELECT jsonb_object_agg(g.id,jsonb_build_object(
 'webhook',EXISTS(SELECT 1 FROM git_push_webhooks w WHERE w.source_id=g.id),
 'tests',coalesce((SELECT jsonb_agg(jsonb_build_object('testedAt',t.checked_at,'commit',t.revision,'status',CASE WHEN t.succeeded THEN 'ok' ELSE 'failed' END) ORDER BY t.checked_at DESC)
 FROM git_connection_tests t WHERE t.workspace_id=$1 AND t.source_id=g.id AND t.checked_at>=greatest(g.changed,cr.updated_at)), '[]')))
 FROM sources g LEFT JOIN credentials cr ON cr.id=g.credential),'{}'),
 'clusters',coalesce((SELECT jsonb_object_agg(c.id,jsonb_build_object(
 'defaultId',wc.credential_id,
 'online',CASE WHEN a.cluster_id IS NOT NULL THEN NOT a.revoked AND a.last_seen_at IS NOT NULL AND a.last_seen_at>now()-interval '1 minute' END,
 'checks',coalesce((SELECT jsonb_agg(jsonb_build_object('namespace',p.namespace,'result',p.report->>'status','checkedAt',p.checked_at) ORDER BY p.checked_at DESC)
 FROM kubernetes_permission_tests p WHERE p.workspace_id=$1 AND p.cluster_id=c.id),'[]'),
 'bindings',coalesce((SELECT jsonb_agg(jsonb_build_object('namespace',b.namespace,'credentialId',b.credential_id) ORDER BY b.namespace)
 FROM namespace_bindings b
 WHERE b.workspace_id=$1 AND b.cluster_id=c.id),'[]')))
 FROM targets c LEFT JOIN workspace_cluster_credentials wc ON wc.cluster_id=c.id AND wc.workspace_id=$1
 LEFT JOIN cluster_agents a ON a.cluster_id=c.id),'{}'))`, workspace).Scan(&data)
	return data, err
}
