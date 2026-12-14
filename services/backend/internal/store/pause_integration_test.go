//go:build integration

package store

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func testClusterPause(t *testing.T, ctx context.Context, s *Store) {
	t.Helper()
	if err := s.EnsureSystemActor(ctx); err != nil {
		t.Fatal(err)
	}
	app, err := s.ApplicationByID(ctx, "integration-app")
	if err != nil {
		t.Fatal(err)
	}
	app.ID, app.Name = "integration-cluster-paused-app", "Cluster pause fixture"
	app.SyncPolicy, app.AutoSyncPaused = "auto-safe", false
	if err := s.CreateApplication(ctx, app); err != nil {
		t.Fatal(err)
	}
	defer s.DB.ExecContext(ctx, `DELETE FROM applications WHERE id=$1`, app.ID)
	defer s.DB.ExecContext(ctx, `UPDATE clusters SET sync_paused_at=NULL,sync_paused_by=NULL,sync_pause_reason='' WHERE id=$1`, app.ClusterID)

	if err := s.PauseCluster(ctx, app.ClusterID, "integration-owner", "  Node upgrade  "); err != nil {
		t.Fatal(err)
	}
	if err := s.PauseCluster(ctx, app.ClusterID, "integration-owner", ""); !errors.Is(err, ErrClusterAlreadyPaused) {
		t.Fatalf("second pause must conflict: %v", err)
	}
	cluster, err := s.ClusterByID(ctx, app.ClusterID)
	if err != nil || cluster.SyncPausedAt == nil || cluster.SyncPauseReason != "Node upgrade" {
		t.Fatalf("pause state not stored: %+v %v", cluster, err)
	}
	paused, err := s.ApplicationByID(ctx, app.ID)
	if err != nil || !paused.ClusterSyncPaused || paused.AutoSyncPaused {
		t.Fatalf("cluster pause must be visible without changing the application pause: %+v %v", paused, err)
	}
	due, err := s.DueApplications(ctx, 100)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range due {
		if item.ClusterID == app.ClusterID {
			t.Fatalf("applications on a paused cluster must not be due: %s", item.ID)
		}
	}

	const planID = "integration-cluster-pause-plan"
	if _, err := s.DB.ExecContext(ctx, `INSERT INTO plans(id,application_id,revision,digest,changes,desired,created_by,expires_at) VALUES($1,$2,'fixture','cluster-pause-digest','[]','[]','integration-owner',NOW()+INTERVAL '1 hour')`, planID, app.ID); err != nil {
		t.Fatal(err)
	}
	queued, err := s.QueueOperation(ctx, app.ID, planID, "justcd-system", nil, "cluster-pause-digest", "", time.Minute, OperationProgress{Phase: "queued"})
	if err != nil {
		t.Fatal(err)
	}
	if !queued.ScheduleDeferred || len(queued.WaitingReasons) != 1 || !strings.Contains(queued.WaitingReasons[0], "deployments paused — Node upgrade") || queued.NextAllowedAt != nil {
		t.Fatalf("queued operation must wait for the cluster: %+v", queued)
	}
	if err := s.OverrideOperationSchedule(ctx, queued.ID, "integration-owner", "Hotfix"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.ExecContext(ctx, `UPDATE cluster_operation_gates SET next_operation_at=NOW() WHERE cluster_id=$1`, app.ClusterID); err != nil {
		t.Fatal(err)
	}
	if op, claimed, err := s.ClaimQueuedOperation(ctx, time.Minute); err != nil || claimed {
		t.Fatalf("an emergency override must not bypass a cluster pause: %+v %v %v", op, claimed, err)
	}
	held, err := s.OperationByID(ctx, queued.ID)
	if err != nil || held.Status != "queued" || held.Message != "Waiting for pause to end" {
		t.Fatalf("overridden operation must stay held: %+v %v", held, err)
	}

	if err := s.ResumeCluster(ctx, app.ClusterID, "integration-owner"); err != nil {
		t.Fatal(err)
	}
	if err := s.ResumeCluster(ctx, app.ClusterID, "integration-owner"); !errors.Is(err, ErrClusterNotPaused) {
		t.Fatalf("second resume must conflict: %v", err)
	}
	if _, err := s.DB.ExecContext(ctx, `UPDATE cluster_operation_gates SET next_operation_at=NOW() WHERE cluster_id=$1`, app.ClusterID); err != nil {
		t.Fatal(err)
	}
	op, claimed, err := s.ClaimQueuedOperation(ctx, time.Minute)
	if err != nil || !claimed || op.ID != queued.ID {
		t.Fatalf("resume must release the held operation: %+v %v %v", op, claimed, err)
	}
	if err := s.FinishOperation(ctx, op.ID, "succeeded", "cluster pause fixture"); err != nil {
		t.Fatal(err)
	}
	var actions int
	if err := s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_events WHERE resource_type='cluster' AND resource_id=$1 AND action IN ('cluster.sync_paused','cluster.sync_resumed')`, app.ClusterID).Scan(&actions); err != nil || actions != 2 {
		t.Fatalf("pause and resume must be audited: %d %v", actions, err)
	}
}

func testApplicationPause(t *testing.T, ctx context.Context, s *Store) {
	t.Helper()
	app, err := s.ApplicationByID(ctx, "integration-app")
	if err != nil {
		t.Fatal(err)
	}
	app.ID, app.Name = "integration-paused-app", "Application pause fixture"
	app.SyncPolicy, app.AutoSyncPaused = "auto-safe", false
	if err := s.CreateApplication(ctx, app); err != nil {
		t.Fatal(err)
	}
	defer s.DB.ExecContext(ctx, `DELETE FROM applications WHERE id=$1`, app.ID)

	if err := s.StartApplicationPause(ctx, app.ID, "integration-owner", "Load test"); err != nil {
		t.Fatal(err)
	}
	if err := s.StartApplicationPause(ctx, app.ID, "integration-owner", ""); !errors.Is(err, ErrApplicationAlreadyPaused) {
		t.Fatalf("second pause must conflict: %v", err)
	}
	paused, err := s.ApplicationByID(ctx, app.ID)
	if err != nil || paused.PausedAt == nil || paused.PauseReason != "Load test" || paused.AutoSyncPaused || paused.SyncPolicy != "auto-safe" {
		t.Fatalf("pause must be stored without changing sync settings: %+v %v", paused, err)
	}
	due, err := s.DueApplications(ctx, 100)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range due {
		if item.ID == app.ID {
			t.Fatal("a paused application must not be due")
		}
	}
	const planID = "integration-app-pause-plan"
	if _, err := s.DB.ExecContext(ctx, `INSERT INTO plans(id,application_id,revision,digest,changes,desired,created_by,expires_at) VALUES($1,$2,'fixture','app-pause-digest','[]','[]','integration-owner',NOW()+INTERVAL '1 hour')`, planID, app.ID); err != nil {
		t.Fatal(err)
	}
	queued, err := s.QueueOperation(ctx, app.ID, planID, "justcd-system", nil, "app-pause-digest", "", time.Minute, OperationProgress{Phase: "queued"})
	if err != nil {
		t.Fatal(err)
	}
	if !queued.ScheduleDeferred || len(queued.WaitingReasons) != 1 || queued.WaitingReasons[0] != "Application paused — Load test" {
		t.Fatalf("queued operation must wait for the pause: %+v", queued)
	}
	if err := s.OverrideOperationSchedule(ctx, queued.ID, "integration-owner", "Hotfix"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.ExecContext(ctx, `UPDATE cluster_operation_gates SET next_operation_at=NOW() WHERE cluster_id=$1`, app.ClusterID); err != nil {
		t.Fatal(err)
	}
	if op, claimed, err := s.ClaimQueuedOperation(ctx, time.Minute); err != nil || claimed {
		t.Fatalf("an emergency override must not bypass an application pause: %+v %v %v", op, claimed, err)
	}
	if err := s.EndApplicationPause(ctx, app.ID, "integration-owner"); err != nil {
		t.Fatal(err)
	}
	if err := s.EndApplicationPause(ctx, app.ID, "integration-owner"); !errors.Is(err, ErrApplicationNotPaused) {
		t.Fatalf("second resume must conflict: %v", err)
	}
	if _, err := s.DB.ExecContext(ctx, `UPDATE cluster_operation_gates SET next_operation_at=NOW() WHERE cluster_id=$1`, app.ClusterID); err != nil {
		t.Fatal(err)
	}
	op, claimed, err := s.ClaimQueuedOperation(ctx, time.Minute)
	if err != nil || !claimed || op.ID != queued.ID {
		t.Fatalf("resume must release the held operation: %+v %v %v", op, claimed, err)
	}
	if err := s.FinishOperation(ctx, op.ID, "succeeded", "application pause fixture"); err != nil {
		t.Fatal(err)
	}
	var actions int
	if err := s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_events WHERE resource_type='application' AND resource_id=$1 AND action IN ('application.paused','application.resumed')`, app.ID).Scan(&actions); err != nil || actions != 2 {
		t.Fatalf("pause and resume must be audited: %d %v", actions, err)
	}
}

// A pause set in the UI is operational state: justcd.yaml neither sets nor
// clears it, and a held sync never blocks repository discovery.
func testGitManagedApplicationPause(t *testing.T, ctx context.Context, s *Store) {
	t.Helper()
	repository := RepositoryConfiguration{ID: "integration-pause-repository", WorkspaceID: "integration-workspace", SourceID: "integration-git", Revision: "main", Enabled: true}
	if err := s.CreateRepositoryConfiguration(ctx, repository); err != nil {
		t.Fatal(err)
	}
	defer s.DB.ExecContext(ctx, `DELETE FROM repository_configurations WHERE id=$1`, repository.ID)
	binding, err := s.NamespaceBinding(ctx, repository.WorkspaceID, "integration-cluster", "default")
	if err != nil {
		t.Fatal(err)
	}
	definition := Application{WorkspaceID: repository.WorkspaceID, Name: "git-managed-paused", SourceID: repository.SourceID, Revision: repository.Revision, ManifestPath: "paused", Renderer: "yaml", ClusterID: "integration-cluster", Namespaces: []NamespaceBinding{binding}, SyncPolicy: "auto-safe", PollSeconds: 300, RetryPolicy: DefaultRetryPolicy(), ConfigurationPath: "paused/justcd.yaml", ConfigurationHash: "first"}
	if err := s.ApplyRepositoryApplications(ctx, repository, "commit-1", []Application{definition}); err != nil {
		t.Fatal(err)
	}
	var appID string
	if err := s.DB.QueryRowContext(ctx, `SELECT id FROM applications WHERE repository_configuration_id=$1 AND name=$2`, repository.ID, definition.Name).Scan(&appID); err != nil {
		t.Fatal(err)
	}
	defer s.DB.ExecContext(ctx, `DELETE FROM applications WHERE id=$1`, appID)
	if err := s.StartApplicationPause(ctx, appID, "integration-owner", "Migration"); err != nil {
		t.Fatal(err)
	}

	// A changed definition updates the application but keeps the pause.
	changed := definition
	changed.ConfigurationHash, changed.SyncPolicy = "second", "manual"
	if err := s.ApplyRepositoryApplications(ctx, repository, "commit-2", []Application{changed}); err != nil {
		t.Fatal(err)
	}
	app, err := s.ApplicationByID(ctx, appID)
	if err != nil || app.PausedAt == nil || app.PauseReason != "Migration" || app.SyncPolicy != "manual" || app.ConfigurationCommit != "commit-2" {
		t.Fatalf("Git update must apply the definition and keep the pause: %+v %v", app, err)
	}

	// A sync held by the pause must not block removing the definition.
	const planID = "integration-git-pause-plan"
	if _, err := s.DB.ExecContext(ctx, `INSERT INTO plans(id,application_id,revision,digest,changes,desired,created_by,expires_at) VALUES($1,$2,'fixture','git-pause-digest','[]','[]','integration-owner',NOW()+INTERVAL '1 hour')`, planID, appID); err != nil {
		t.Fatal(err)
	}
	queued, err := s.QueueOperation(ctx, appID, planID, "integration-owner", nil, "git-pause-digest", "", time.Minute, OperationProgress{Phase: "queued"})
	if err != nil || !queued.ScheduleDeferred {
		t.Fatalf("sync must be held by the pause: %+v %v", queued, err)
	}
	if err := s.ApplyRepositoryApplications(ctx, repository, "commit-3", []Application{}); err != nil {
		t.Fatalf("a held sync must not block removing the definition: %v", err)
	}
	app, err = s.ApplicationByID(ctx, appID)
	if err != nil || !app.ConfigurationMissing || app.PausedAt == nil {
		t.Fatalf("removal must mark the definition missing and keep the pause: %+v %v", app, err)
	}
	held, err := s.OperationByID(ctx, queued.ID)
	if err != nil || held.Status != "cancelled" {
		t.Fatalf("the held sync must be cancelled with the removal: %+v %v", held, err)
	}
}
