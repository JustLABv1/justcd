package store

import (
	"context"
	"errors"
	"strings"
)

var ErrApplicationAlreadyPaused = errors.New("application is already paused")
var ErrApplicationNotPaused = errors.New("application is not paused")

// StartApplicationPause is a deliberate pause by a person. Running operations
// finish; queued and new ones wait, and the application is left out of health
// statistics. Its sync policy and auto-sync state are not changed.
func (s *Store) StartApplicationPause(ctx context.Context, applicationID, actorID, reason string) error {
	reason = strings.TrimSpace(reason)
	if len(reason) > 1000 {
		return errors.New("pause reason must be at most 1000 characters")
	}
	return s.setApplicationPause(ctx, applicationID, actorID, true, reason)
}

// EndApplicationPause lifts a deliberate pause and lets held operations continue.
func (s *Store) EndApplicationPause(ctx context.Context, applicationID, actorID string) error {
	return s.setApplicationPause(ctx, applicationID, actorID, false, "")
}

func (s *Store) setApplicationPause(ctx context.Context, applicationID, actorID string, pause bool, reason string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var paused bool
	if err := tx.QueryRowContext(ctx, `SELECT paused_at IS NOT NULL FROM applications WHERE id=$1 FOR UPDATE`, applicationID).Scan(&paused); err != nil {
		return err
	}
	if pause && paused {
		return ErrApplicationAlreadyPaused
	}
	if !pause && !paused {
		return ErrApplicationNotPaused
	}
	action, details := "application.paused", map[string]any{"reason": reason}
	if pause {
		_, err = tx.ExecContext(ctx, `UPDATE applications SET paused_at=NOW(),paused_by=NULLIF($2,''),pause_reason=$3,updated_at=NOW() WHERE id=$1`, applicationID, actorID, reason)
	} else {
		action, details = "application.resumed", map[string]any{}
		_, err = tx.ExecContext(ctx, `UPDATE applications SET paused_at=NULL,paused_by=NULL,pause_reason='',updated_at=NOW() WHERE id=$1`, applicationID)
	}
	if err != nil {
		return err
	}
	// Re-evaluate queued entries now, so the hold appears or ends immediately.
	if _, err := tx.ExecContext(ctx, `UPDATE operations SET schedule_check_at=NULL WHERE status='queued' AND application_id=$1`, applicationID); err != nil {
		return err
	}
	if err := auditResource(ctx, tx, actorID, action, "application", applicationID, details); err != nil {
		return err
	}
	return tx.Commit()
}
