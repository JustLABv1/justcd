package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

var ErrClusterAlreadyPaused = errors.New("cluster is already paused")
var ErrClusterNotPaused = errors.New("cluster is not paused")

// PauseCluster holds every deployment to the cluster. Running operations were
// admitted before the pause and finish; queued and new operations wait.
func (s *Store) PauseCluster(ctx context.Context, clusterID, actorID, reason string) error {
	reason = strings.TrimSpace(reason)
	if len(reason) > 1000 {
		return errors.New("pause reason must be at most 1000 characters")
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var paused bool
	if err := tx.QueryRowContext(ctx, `SELECT sync_paused_at IS NOT NULL FROM clusters WHERE id=$1 FOR UPDATE`, clusterID).Scan(&paused); err != nil {
		return err
	}
	if paused {
		return ErrClusterAlreadyPaused
	}
	if _, err := tx.ExecContext(ctx, `UPDATE clusters SET sync_paused_at=NOW(),sync_paused_by=NULLIF($2,''),sync_pause_reason=$3,updated_at=NOW() WHERE id=$1`, clusterID, actorID, reason); err != nil {
		return err
	}
	// Re-evaluate queued entries now so they show the hold immediately.
	if _, err := tx.ExecContext(ctx, `UPDATE operations SET schedule_check_at=NULL WHERE status='queued' AND application_id IN (SELECT id FROM applications WHERE cluster_id=$1)`, clusterID); err != nil {
		return err
	}
	if err := auditResource(ctx, tx, actorID, "cluster.sync_paused", "cluster", clusterID, map[string]any{"reason": reason}); err != nil {
		return err
	}
	return tx.Commit()
}

// ResumeCluster lifts the hold. Each application's own pause state is untouched.
func (s *Store) ResumeCluster(ctx context.Context, clusterID, actorID string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var paused bool
	if err := tx.QueryRowContext(ctx, `SELECT sync_paused_at IS NOT NULL FROM clusters WHERE id=$1 FOR UPDATE`, clusterID).Scan(&paused); err != nil {
		return err
	}
	if !paused {
		return ErrClusterNotPaused
	}
	if _, err := tx.ExecContext(ctx, `UPDATE clusters SET sync_paused_at=NULL,sync_paused_by=NULL,sync_pause_reason='',updated_at=NOW() WHERE id=$1`, clusterID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE operations SET schedule_check_at=NULL WHERE status='queued' AND application_id IN (SELECT id FROM applications WHERE cluster_id=$1)`, clusterID); err != nil {
		return err
	}
	if err := auditResource(ctx, tx, actorID, "cluster.sync_resumed", "cluster", clusterID, map[string]any{}); err != nil {
		return err
	}
	return tx.Commit()
}

func auditResource(ctx context.Context, tx *sql.Tx, actorID, action, resourceType, resourceID string, details map[string]any) error {
	raw, err := json.Marshal(details)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO audit_events(actor_id,action,resource_type,resource_id,details) VALUES(NULLIF($1,''),$2,$3,$4,$5)`, actorID, action, resourceType, resourceID, raw)
	return err
}
