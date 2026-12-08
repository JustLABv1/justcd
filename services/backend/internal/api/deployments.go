package api

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/store"
	"github.com/justlab/justcd/services/backend/internal/syncer"
)

// listDeployments is the rollout history: finished sync and rollback runs with
// the revision each deployed and the rollback target that restores it.
func (s *Server) listDeployments(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		return
	}
	limit, offset := 20, 0
	if raw := r.URL.Query().Get("limit"); raw != "" {
		limit, err = strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > 100 {
			writeError(w, http.StatusBadRequest, "limit must be between 1 and 100")
			return
		}
	}
	if raw := r.URL.Query().Get("offset"); raw != "" {
		offset, err = strconv.Atoi(raw)
		if err != nil || offset < 0 || offset > 1000000 {
			writeError(w, http.StatusBadRequest, "offset must be between 0 and 1000000")
			return
		}
	}
	items, total, err := s.Store.ListDeployments(r.Context(), app.ID, limit, offset)
	if err != nil {
		writeStoreError(w, "could not load deployment history")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": total, "hasMore": offset+len(items) < total})
}

// syncResource reconciles one resource: it builds a plan from the current Git
// revision that excludes every other change, and queues it when no review is
// required. It is the per-resource "sync" and "retry" of the resource view.
func (s *Server) syncResource(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "deployer") {
		return
	}
	if _, _, err := s.Store.ReviewByPreviewApplication(r.Context(), app.ID); err == nil {
		writeError(w, http.StatusConflict, "preview deployments must be handled through pull request review")
		return
	} else if !errors.Is(err, sql.ErrNoRows) {
		writeStoreError(w, "could not verify preview policy")
		return
	}
	if app.Decommissioning || app.ConfigurationMissing {
		writeError(w, http.StatusConflict, "application deletion must be resumed or cancelled through its reviewed deletion plan")
		return
	}
	var input struct {
		Identity core.Identity `json:"identity"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	target := input.Identity
	if target.ClusterID == "" {
		target.ClusterID = app.ClusterID
	}
	target.ClusterScoped = target.Namespace == ""
	if target.APIVersion == "" || target.Kind == "" || target.Name == "" {
		writeError(w, http.StatusBadRequest, "identity requires apiVersion, kind and name")
		return
	}
	active, err := s.Store.ApplicationHasActiveOperation(r.Context(), app.ID)
	if err != nil {
		writeStoreError(w, "could not check active application operations")
		return
	}
	if active {
		writeError(w, http.StatusConflict, "application already has an active operation")
		return
	}
	baseline, _, err := s.Syncer.CalculatePlan(r.Context(), app)
	if err != nil {
		writePlanFailure(w, http.StatusUnprocessableEntity, "could not compare the resource with Git", app.ID, err)
		return
	}
	var selection core.PlanSelection
	found := false
	for _, change := range baseline.Changes {
		if change.Identity.Key() == target.Key() {
			found = true
			continue
		}
		selection.Resources = append(selection.Resources, change.Identity)
	}
	if !found {
		writeJSON(w, http.StatusOK, map[string]any{"status": "up_to_date"})
		return
	}
	record, err := s.Syncer.BuildPlanWithSelection(r.Context(), app, currentUser(r).ID, selection)
	if err != nil {
		writePlanFailure(w, http.StatusUnprocessableEntity, "could not build a plan for this resource", app.ID, err)
		return
	}
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "sync.resource_requested", "application", app.ID, map[string]any{"planId": record.ID, "kind": target.Kind, "namespace": target.Namespace, "name": target.Name})
	if record.Plan.RequiresApproval {
		writeJSON(w, http.StatusAccepted, map[string]any{"status": "review_required", "plan": toPlanView(record)})
		return
	}
	operation, err := s.Syncer.ApplyWithApprovals(r.Context(), record.ID, currentUser(r).ID, nil)
	if err != nil {
		var stale *syncer.StalePlanError
		if errors.Is(err, store.ErrPlanNotCurrent) || errors.As(err, &stale) {
			writeError(w, http.StatusConflict, "the resource changed while its plan was built; try again")
			return
		}
		writeError(w, http.StatusConflict, "resource plan could not be queued; review it before syncing")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"status": "queued", "operation": operation, "plan": toPlanView(record)})
}

// getDeployment is what one rollout-history entry deployed: the resources it
// created, updated or deleted and each resource's result. Diffs come from the plan.
func (s *Server) getDeployment(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		return
	}
	detail, err := s.Store.DeploymentDetailByOperation(r.Context(), app.ID, r.PathValue("operationID"))
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "deployment not found")
		return
	}
	if err != nil {
		writeStoreError(w, "could not load deployment")
		return
	}
	writeJSON(w, http.StatusOK, detail)
}
