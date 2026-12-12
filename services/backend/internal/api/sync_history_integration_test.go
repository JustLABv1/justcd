//go:build integration

package api

import (
	"context"
	"encoding/json"
	"github.com/justlab/justcd/services/backend/internal/store"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

func TestIntegrationSyncHistory(t *testing.T) {
	dsn := os.Getenv("JUSTCD_E2E_DATABASE_URL")
	if dsn == "" {
		t.Skip("set JUSTCD_E2E_DATABASE_URL to a disposable PostgreSQL database")
	}
	db := openWorkspaceAuthorizationDB(t, dsn)
	ctx := context.Background()
	_, err := db.DB.ExecContext(ctx, `INSERT INTO users(id,email) VALUES('history-viewer','history@example.invalid');
 INSERT INTO workspaces(id,name) VALUES('history-workspace','History');
 INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES('history-workspace','history-viewer','viewer');
 INSERT INTO git_sources(id,workspace_id,name,repository_url) VALUES('history-source','history-workspace','Git','https://example.invalid/repo.git');
 INSERT INTO clusters(id,workspace_id,name,api_server) VALUES('history-cluster','history-workspace','Cluster','https://example.invalid');
 INSERT INTO applications(id,workspace_id,name,source_id,revision,manifest_path,renderer,cluster_id,namespaces,sync_policy) VALUES('history-app','history-workspace','App','history-source','main','deploy','yaml','history-cluster','[{"namespace":"dev"}]','manual');
 INSERT INTO plans(id,application_id,revision,digest,changes,desired,created_by,expires_at) VALUES('history-plan','history-app','main','digest','[]','[]','history-viewer',NOW()+interval '1 hour');`)
	if err != nil {
		t.Fatal(err)
	}

	start := time.Date(2026, 10, 11, 12, 0, 0, 0, time.UTC)
	end := start.Add(24 * time.Hour)
	_, err = db.DB.ExecContext(ctx, `INSERT INTO operations(id,application_id,plan_id,status,started_at)
 SELECT 'run-' || i,'history-app','history-plan','succeeded',$1::timestamptz FROM generate_series(1,125) i`, start)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.DB.ExecContext(ctx, `INSERT INTO operations(id,application_id,plan_id,operation_type,status,started_at) VALUES
 ('failed','history-app','history-plan','sync','failed',$1::timestamptz + interval '1 hour'),
 ('cancelled','history-app','history-plan','rollback','cancelled',$1::timestamptz + interval '1 hour'),
 ('queued','history-app','history-plan','sync','queued',$1::timestamptz + interval '2 hours'),
 ('running','history-app','history-plan','sync','running',$1::timestamptz + interval '2 hours'),
 ('before','history-app','history-plan','sync','failed',$1::timestamptz - interval '1 microsecond'),
 ('at-end','history-app','history-plan','sync','failed',$2),
 ('resource','history-app','history-plan','resource_action','failed',$1)`, start, end)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE operations SET finished_at=started_at+interval '90 seconds' WHERE id='failed'`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE plans SET created_at=$1,changes='[{}]' WHERE id='history-plan'`, start.Add(3*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO pod_restart_history VALUES ('history-app',$1,$1,4)`, start.Add(4*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE operations SET schedule_deferred=true,next_allowed_at=$1 WHERE id='queued'`, end); err != nil {
		t.Fatal(err)
	}
	history, err := db.SyncHistory(ctx, "history-app", start, end, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if history.WaitingDeployments != 1 || history.NextAllowedAt == nil || !history.NextAllowedAt.Equal(end) {
		t.Fatal("missing scheduled deployment")
	}
	if len(history.Buckets) != 24 || history.BucketSeconds != 3600 {
		t.Fatalf("invalid range: %#v", history)
	}
	if history.Buckets[0].Succeeded != 125 || history.Buckets[1].Failed != 1 || history.Buckets[1].Cancelled != 1 || history.Buckets[2].Active != 2 {
		t.Fatalf("incorrect outcomes: %#v", history.Buckets[:3])
	}
	if b := history.Buckets[1]; b.Rollbacks != 1 || b.TimedRuns != 1 || b.DurationSeconds != 90 {
		t.Fatalf("incorrect run metrics: %#v", b)
	}
	if changes, restarts := history.Buckets[3].PlannedChanges, history.Buckets[4].PodRestarts; changes == nil || *changes != 1 || restarts == nil || *restarts != 4 || history.Buckets[0].PodRestarts != nil {
		t.Fatalf("incorrect independent observations: %#v", history.Buckets[:5])
	}
	for i, bucket := range history.Buckets {
		if !bucket.StartedAt.Equal(start.Add(time.Duration(i) * time.Hour)) {
			t.Fatal("bucket timestamp misaligned")
		}
		if i > 2 && (bucket.Succeeded+bucket.Failed+bucket.Cancelled+bucket.Active != 0) {
			t.Fatalf("empty bucket contains data: %#v", bucket)
		}
	}
	empty, err := db.SyncHistory(ctx, "missing-app", start, end, time.Hour)
	if err != nil || len(empty.Buckets) != 24 || empty.Buckets[0].Succeeded != 0 {
		t.Fatalf("invalid empty history: %#v %v", empty, err)
	}
	server := &Server{Store: db}
	request := func(query, user string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/?"+query, nil)
		r.SetPathValue("applicationID", "history-app")
		r = r.WithContext(context.WithValue(ctx, userContextKey, store.User{ID: user}))
		w := httptest.NewRecorder()
		server.applicationSyncHistory(w, r)
		return w
	}
	for _, rangeName := range []string{"24h", "7d"} {
		w := request("range="+rangeName, "history-viewer")
		if w.Code != http.StatusOK {
			t.Fatalf("viewer denied: %d %s", w.Code, w.Body.String())
		}
		var response store.SyncHistory
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		wantBuckets, wantSeconds := 24, 3600
		if rangeName == "7d" {
			wantBuckets, wantSeconds = 28, 21600
		}
		if len(response.Buckets) != wantBuckets || response.BucketSeconds != wantSeconds {
			t.Fatalf("wrong %s range: %#v", rangeName, response)
		}
	}
	if w := request("range=365d", "history-viewer"); w.Code != http.StatusBadRequest {
		t.Fatalf("invalid range accepted: %d", w.Code)
	}
	if w := request("range=24h", "outsider"); w.Code != http.StatusForbidden {
		t.Fatalf("workspace isolation failed: %d", w.Code)
	}

	// Include multiple applications, a never-synced application, an old rollback,
	// and a newer resource action that must not replace the latest sync.
	_, err = db.DB.ExecContext(ctx, `INSERT INTO workspaces(id,name) VALUES('history-other-workspace','Other');
 INSERT INTO applications(id,workspace_id,name,source_id,revision,manifest_path,renderer,cluster_id,namespaces,sync_policy)
 SELECT x.id,x.workspace_id,x.name,'history-source','main','deploy','yaml','history-cluster','[{"namespace":"dev"}]','manual'
 FROM (VALUES ('history-old-app','history-workspace','Old app'),('history-new-app','history-workspace','New app'),('history-second-app','history-workspace','Second app'),('history-other-app','history-other-workspace','Other app')) AS x(id,workspace_id,name);`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.DB.ExecContext(ctx, `INSERT INTO operations(id,application_id,operation_type,status,started_at,finished_at) VALUES
 ('old-rollback','history-old-app','rollback','succeeded',$1::timestamptz - interval '30 days',$1::timestamptz - interval '30 days' + interval '1 minute'),
 ('new-resource-action','history-old-app','resource_action','failed',$2,NULL),
 ('second-workspace-run','history-second-app','sync','succeeded',$1,NULL),
 ('other-workspace-run','history-other-app','sync','succeeded',$1,NULL)`, start, end)
	if err != nil {
		t.Fatal(err)
	}
	workspaceHistory, err := db.WorkspaceSyncHistory(ctx, "history-workspace", start, end, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if len(workspaceHistory.Applications) != 4 || workspaceHistory.Buckets[0].Succeeded != 126 {
		t.Fatalf("workspace aggregation leaked or lost data: %#v", workspaceHistory)
	}
	latest := workspaceHistory.Applications
	if latest[0].ApplicationID != "history-app" || latest[0].StartedAt == nil || !latest[0].StartedAt.Equal(end) {
		t.Fatalf("latest run must include runs outside the selected chart range: %#v", latest[0])
	}
	if latest[2].ApplicationID != "history-old-app" || latest[2].Type != "rollback" || latest[2].Status != "succeeded" || latest[2].FinishedAt == nil {
		t.Fatalf("old rollback lost or replaced by resource action: %#v", latest[2])
	}
	if latest[3].ApplicationID != "history-new-app" || latest[3].StartedAt != nil || latest[3].Status != "" {
		t.Fatalf("never-synced app has fabricated history: %#v", latest[3])
	}
	// Recent runs: newest first, at most ten, resource actions excluded.
	if len(latest[0].Recent) != 10 || latest[0].Recent[0] != "failed" || latest[0].DeployedAt == nil {
		t.Fatalf("recent runs of a busy app: %#v", latest[0])
	}
	if len(latest[2].Recent) != 1 || latest[2].Recent[0] != "succeeded" || latest[2].DeployedAt == nil || !latest[2].DeployedAt.Equal(*latest[2].FinishedAt) {
		t.Fatalf("recent runs must skip resource actions and report the deploy time: %#v", latest[2])
	}
	if latest[3].Recent == nil || len(latest[3].Recent) != 0 || latest[3].DeployedAt != nil {
		t.Fatalf("never-synced app must have an empty, non-null run list: %#v", latest[3])
	}
	emptyWorkspace, err := db.WorkspaceSyncHistory(ctx, "missing-workspace", start, end, time.Hour)
	if err != nil || len(emptyWorkspace.Applications) != 0 || len(emptyWorkspace.Buckets) != 24 {
		t.Fatalf("invalid empty workspace history: %#v %v", emptyWorkspace, err)
	}
	workspaceRequest := func(rangeName, user string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/?range="+rangeName, nil)
		r.SetPathValue("workspaceID", "history-workspace")
		r = r.WithContext(context.WithValue(ctx, userContextKey, store.User{ID: user}))
		w := httptest.NewRecorder()
		server.workspaceSyncHistory(w, r)
		return w
	}
	for _, rangeName := range []string{"24h", "7d"} {
		w := workspaceRequest(rangeName, "history-viewer")
		var response store.WorkspaceSyncHistory
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &response) != nil || len(response.Applications) != 4 {
			t.Fatalf("workspace viewer history failed: %d %s", w.Code, w.Body.String())
		}
		wantBuckets := 24
		if rangeName == "7d" {
			wantBuckets = 28
		}
		if len(response.Buckets) != wantBuckets {
			t.Fatalf("wrong workspace range: %#v", response)
		}
	}
	if w := workspaceRequest("365d", "history-viewer"); w.Code != http.StatusBadRequest {
		t.Fatalf("invalid workspace range accepted: %d", w.Code)
	}
	if w := workspaceRequest("24h", "outsider"); w.Code != http.StatusForbidden {
		t.Fatalf("workspace history authorization failed: %d", w.Code)
	}
}
