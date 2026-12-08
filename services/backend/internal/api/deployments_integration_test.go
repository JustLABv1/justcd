//go:build integration

package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/justlab/justcd/services/backend/internal/store"
)

func TestIntegrationApplicationDeploymentHistory(t *testing.T) {
	dsn := os.Getenv("JUSTCD_E2E_DATABASE_URL")
	if dsn == "" {
		t.Skip("set JUSTCD_E2E_DATABASE_URL to a disposable PostgreSQL database")
	}
	db := openWorkspaceAuthorizationDB(t, dsn)
	ctx := context.Background()
	_, err := db.DB.ExecContext(ctx, `INSERT INTO users(id,email) VALUES('rollout-viewer','rollout@example.invalid');
 INSERT INTO workspaces(id,name) VALUES('rollout-workspace','Rollout');
 INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES('rollout-workspace','rollout-viewer','viewer');
 INSERT INTO git_sources(id,workspace_id,name,repository_url) VALUES('rollout-source','rollout-workspace','Git','https://example.invalid/repo.git');
 INSERT INTO clusters(id,workspace_id,name,api_server) VALUES('rollout-cluster','rollout-workspace','Cluster','https://example.invalid');
 INSERT INTO applications(id,workspace_id,name,source_id,revision,manifest_path,renderer,cluster_id,namespaces,sync_policy) VALUES('rollout-app','rollout-workspace','App','rollout-source','main','deploy','yaml','rollout-cluster','[{"namespace":"dev"}]','manual');
 INSERT INTO plans(id,application_id,revision,digest,changes,desired,created_by,expires_at) VALUES
  ('rollout-plan-1','rollout-app','aaaaaaa','d1','[{"kind":"create"},{"kind":"create"},{"kind":"update"}]','[]','rollout-viewer',NOW()+interval '1 hour'),
  ('rollout-plan-2','rollout-app','bbbbbbb','d2','[{"kind":"delete"}]','[]','rollout-viewer',NOW()+interval '1 hour');
 INSERT INTO operations(id,application_id,plan_id,actor_id,status,started_at,finished_at) VALUES
  ('rollout-op-1','rollout-app','rollout-plan-1','rollout-viewer','succeeded','2026-10-12T10:00:00Z','2026-10-12T10:01:00Z'),
  ('rollout-op-2','rollout-app','rollout-plan-2','rollout-viewer','failed','2026-10-12T11:00:00Z','2026-10-12T11:01:00Z'),
  ('rollout-op-3','rollout-app','rollout-plan-2','rollout-viewer','running','2026-10-12T12:00:00Z',NULL);
 INSERT INTO rollback_snapshots(id,application_id,operation_id,kind,revision,resource_count,payload_cipher) VALUES
  ('rollout-snap-1','rollout-app','rollout-op-1','successful_sync','aaaaaaa',3,'\x00'),
  ('rollout-snap-2','rollout-app','rollout-op-2','pre_operation','aaaaaaa',3,'\x00');
 UPDATE operations SET rollback_checkpoint_id='rollout-snap-2' WHERE id='rollout-op-2'`)
	if err != nil {
		t.Fatal(err)
	}
	server := &Server{Store: db}
	request := func(query string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/?"+query, nil)
		r.SetPathValue("applicationID", "rollout-app")
		r = r.WithContext(context.WithValue(ctx, userContextKey, store.User{ID: "rollout-viewer"}))
		w := httptest.NewRecorder()
		server.listDeployments(w, r)
		return w
	}
	w := request("")
	var response struct {
		Items   []store.Deployment `json:"items"`
		Total   int                `json:"total"`
		HasMore bool               `json:"hasMore"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	// The running operation is not part of the history yet.
	if w.Code != http.StatusOK || response.Total != 2 || len(response.Items) != 2 || response.HasMore {
		t.Fatalf("unexpected history: %d %#v", w.Code, response)
	}
	failed, succeeded := response.Items[0], response.Items[1]
	if failed.OperationID != "rollout-op-2" || failed.Status != "failed" || failed.CheckpointID != "rollout-snap-2" || failed.RollbackTargetID != "" || failed.Deletes != 1 || failed.Revision != "bbbbbbb" {
		t.Fatalf("failed run: %#v", failed)
	}
	if succeeded.OperationID != "rollout-op-1" || succeeded.RollbackTargetID != "rollout-snap-1" || succeeded.CheckpointID != "" || succeeded.Creates != 2 || succeeded.Updates != 1 || succeeded.ResourceCount != 3 || succeeded.ActorID != "rollout-viewer" || succeeded.ActorName != "rollout@example.invalid" || succeeded.Verification == nil || succeeded.Verification.Status != "unknown" || failed.Verification != nil {
		t.Fatalf("successful run: %#v", succeeded)
	}
	if w := request("limit=1"); w.Code != http.StatusOK {
		t.Fatalf("limit: %d", w.Code)
	} else if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || len(response.Items) != 1 || !response.HasMore {
		t.Fatalf("paged history: %v %#v", err, response)
	}
	detail := func(operationID string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/", nil)
		r.SetPathValue("applicationID", "rollout-app")
		r.SetPathValue("operationID", operationID)
		r = r.WithContext(context.WithValue(ctx, userContextKey, store.User{ID: "rollout-viewer"}))
		w := httptest.NewRecorder()
		server.getDeployment(w, r)
		return w
	}
	if w := detail("rollout-op-1"); w.Code != http.StatusOK {
		t.Fatalf("detail: %d %s", w.Code, w.Body.String())
	} else {
		var body store.DeploymentDetail
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || len(body.Changes) != 3 || body.Changes[2].Kind != "update" || body.Resources == nil {
			t.Fatalf("detail body: %v %s", err, w.Body.String())
		}
	}
	// A running operation is not a deployment yet.
	if w := detail("rollout-op-3"); w.Code != http.StatusNotFound {
		t.Fatalf("running detail: %d", w.Code)
	}
	for _, query := range []string{"limit=0", "limit=101", "offset=-1"} {
		if w := request(query); w.Code != http.StatusBadRequest {
			t.Fatalf("%s: %d", query, w.Code)
		}
	}
}
