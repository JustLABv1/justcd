package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/render"
	"github.com/justlab/justcd/services/backend/internal/store"
	"github.com/justlab/justcd/services/backend/internal/syncer"
)

type planView struct {
	PartialExclusions []core.Identity       `json:"partialExclusions,omitempty"`
	ID                string                `json:"id"`
	Plan              core.Plan             `json:"plan"`
	Trigger           *store.GitPushTrigger `json:"trigger,omitempty"`
	Resources         []core.Identity       `json:"resources"`
	CreatedBy         string                `json:"createdBy"`
	CreatedAt         time.Time             `json:"createdAt"`
	ExpiresAt         time.Time             `json:"expiresAt"`
	Status            string                `json:"status"`
}

func toPlanView(record store.PlanRecord) planView {
	plan := record.Plan
	var partial []core.Identity
	if record.Status == "current" {
		partial = core.PartialExclusions(plan)
	}
	plan.Changes = append([]core.Change{}, plan.Changes...)
	plan.Ignored = append([]core.Change{}, plan.Ignored...)
	resources := make([]core.Identity, 0, len(record.Desired))
	for _, resource := range record.Desired {
		resources = append(resources, resource.Identity)
	}
	for index := range plan.Changes {
		plan.Changes[index].Before = redactManifest(plan.Changes[index].Before)
		plan.Changes[index].After = redactManifest(plan.Changes[index].After)
	}
	for index := range plan.Ignored {
		plan.Ignored[index].Before = redactManifest(plan.Ignored[index].Before)
		plan.Ignored[index].After = redactManifest(plan.Ignored[index].After)
	}
	return planView{PartialExclusions: partial, ID: record.ID, Plan: plan, Trigger: record.Trigger, Resources: resources, CreatedBy: record.CreatedBy, CreatedAt: record.CreatedAt, ExpiresAt: record.ExpiresAt, Status: record.Status}
}

func redactManifest(raw json.RawMessage) json.RawMessage {
	if len(raw) == 0 {
		return raw
	}
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return json.RawMessage(`"[redacted]"`)
	}
	root, _ := value.(map[string]any)
	if strings.EqualFold(stringValue(root["kind"]), "Secret") {
		if _, ok := root["data"]; ok {
			root["data"] = "[redacted]"
		}
		if _, ok := root["stringData"]; ok {
			root["stringData"] = "[redacted]"
		}
	}
	encoded, err := json.Marshal(redactObject(root))
	if err != nil {
		return json.RawMessage(`"[redacted]"`)
	}
	return encoded
}

// sensitiveKey reports a field whose value may be credential material.
func sensitiveKey(key string) bool {
	lower := strings.ToLower(key)
	for _, part := range []string{"password", "token", "secret", "privatekey", "accesskey", "authorization", "credential"} {
		if strings.Contains(lower, part) {
			return true
		}
	}
	return false
}

// referenceContainers are Kubernetes fields that name a Secret or request a token
// without carrying it; inside them only referenceFields stay visible.
var referenceContainers = map[string]bool{"secretKeyRef": true, "secretRef": true, "imagePullSecrets": true, "serviceAccountToken": true}
var referenceFields = map[string]bool{"name": true, "key": true, "secretName": true, "path": true, "items": true, "mode": true, "defaultMode": true, "optional": true, "audience": true, "expirationSeconds": true}

func redactObject(value any) any {
	return redactValue(value, false, false)
}

// redactValue masks strings and numbers under sensitive field names. Booleans and
// nulls carry no secret, and Kubernetes references (secretKeyRef, imagePullSecrets,
// secret volumes, secretName) keep their names, so the diff still shows what changed.
func redactValue(value any, sensitive, reference bool) any {
	switch typed := value.(type) {
	case map[string]any:
		result := make(map[string]any, len(typed))
		_, isVolume := typed["name"]
		for key, item := range typed {
			childReference := reference || referenceContainers[key] || (key == "secret" && isVolume)
			child := sensitive || sensitiveKey(key)
			if key == "secretName" || (reference && referenceFields[key]) || (childReference && !reference) {
				child = false
			}
			// An env var or similar name/value pair named like a credential.
			if key == "value" && sensitiveKey(stringValue(typed["name"])) {
				child = true
			}
			result[key] = redactValue(item, child, childReference)
		}
		return result
	case []any:
		result := make([]any, len(typed))
		for i, item := range typed {
			result[i] = redactValue(item, sensitive, reference)
		}
		return result
	case string, float64, json.Number:
		if sensitive {
			return "[redacted]"
		}
		return value
	default:
		return value
	}
}

func stringValue(value any) string {
	text, _ := value.(string)
	return text
}

func (s *Server) createPlanNow(w http.ResponseWriter, r *http.Request) {
	applicationID := r.PathValue("applicationID")
	app, err := s.Store.ApplicationByID(r.Context(), applicationID)
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	role := "deployer"
	if app.Decommissioning || app.ConfigurationMissing {
		role = "owner"
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, role) {
		return
	}
	var record store.PlanRecord
	preview := r.URL.Query().Get("preview") == "true"
	if preview && (app.Decommissioning || app.ConfigurationMissing) {
		writeError(w, http.StatusConflict, "application configuration changed; review its deletion status before planning")
		return
	}
	if app.Decommissioning || app.ConfigurationMissing {
		record, err = s.Syncer.BuildDecommissionPlan(r.Context(), app, currentUser(r).ID)
	} else {
		active, checkErr := s.Store.ApplicationHasActiveOperation(r.Context(), app.ID)
		if checkErr != nil {
			writeStoreError(w, "could not check active operations")
			return
		}
		if active || preview {
			record, err = s.Syncer.PreviewPlan(r.Context(), app)
		} else {
			record, err = s.Syncer.BuildPlan(r.Context(), app.ID, currentUser(r).ID)
		}
	}
	if err != nil {
		var conflicts *syncer.OwnershipConflicts
		if errors.As(err, &conflicts) {
			writeClassifiedError(w, http.StatusConflict, conflicts.Error(), apiErrorMetadata{
				code:        "resource.ownership_conflict",
				category:    "kubernetes",
				retryable:   false,
				remediation: "Review the existing resources and resolve ownership before applying this plan.",
			}, map[string]any{"conflict": conflicts.Items[0], "conflicts": conflicts.Items})
			return
		}
		var conflict *syncer.OwnershipConflict
		if errors.As(err, &conflict) {
			writeClassifiedError(w, http.StatusConflict, conflict.Error(), apiErrorMetadata{
				code:        "resource.ownership_conflict",
				category:    "kubernetes",
				retryable:   false,
				remediation: "Review the existing resource and resolve ownership before applying this plan.",
			}, map[string]any{"conflict": conflict})
			return
		}
		s.Logger.WarnContext(r.Context(), "plan calculation failed", "applicationId", app.ID, "error", err)
		writePlanFailure(w, http.StatusUnprocessableEntity, "could not calculate a safe plan", app.ID, err)
		return
	}
	writeJSON(w, http.StatusCreated, toPlanView(record))
}

func (s *Server) listPlans(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		return
	}
	items, err := s.Store.ListPlans(r.Context(), app.ID, 20)
	if err != nil {
		s.Logger.ErrorContext(r.Context(), "could not load application plans", "applicationId", app.ID, "error", err)
		writeStoreError(w, "could not load plans")
		return
	}
	views := make([]planView, 0, len(items))
	for _, item := range items {
		views = append(views, toPlanView(item))
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": views})
}

func (s *Server) getPlan(w http.ResponseWriter, r *http.Request) {
	record, err := s.Store.PlanByID(r.Context(), r.PathValue("planID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "plan not found")
		return
	}
	app, err := s.Store.ApplicationByID(r.Context(), record.Plan.ApplicationID)
	if err != nil || !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		if err != nil {
			writeError(w, http.StatusNotFound, "application not found")
		}
		return
	}
	images, err := core.WorkloadImages(record.Desired)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read plan image inventory")
		return
	}
	writeJSON(w, http.StatusOK, struct {
		planView
		Images []string `json:"images"`
	}{planView: toPlanView(record), Images: images})
}

func (s *Server) approvePlanNow(w http.ResponseWriter, r *http.Request) {
	record, app, ok := s.authorizedPlan(w, r, "viewer")
	if !ok {
		return
	}
	var input struct {
		Comment    string `json:"comment"`
		PlanDigest string `json:"planDigest"`
	}
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil && err != io.EOF {
			writeError(w, http.StatusBadRequest, "invalid approval request")
			return
		}
	}
	input.Comment = strings.TrimSpace(input.Comment)
	if len(input.Comment) > 1000 {
		writeError(w, http.StatusBadRequest, "approval comment must be at most 1000 characters")
		return
	}
	if input.PlanDigest != "" && input.PlanDigest != record.Plan.Digest {
		writeError(w, http.StatusConflict, "plan has changed; review it again before approving")
		return
	}
	if err := record.Plan.ValidateChanges(); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	required := core.RequiredApprovalCount(record.Plan)
	if required == 0 {
		writeError(w, http.StatusConflict, "this plan does not require approval")
		return
	}
	role, roleErr := s.Store.WorkspaceRole(r.Context(), currentUser(r), app.WorkspaceID)
	if roleErr != nil || role == "" || !core.ApprovalRoleAllows(record.Plan, role, currentUser(r).ID) {
		writeError(w, http.StatusForbidden, "you are not an eligible approver for this plan")
		return
	}
	fresh, err := s.Syncer.RecheckPlan(r.Context(), app, record)
	if err != nil {
		writePlanFailure(w, http.StatusUnprocessableEntity, "could not safely recheck the plan", app.ID, err)
		return
	}
	if record.Status != "current" || !time.Now().Before(record.ExpiresAt) || fresh.Digest != record.Plan.Digest {
		refreshed, err := s.Syncer.RefreshPlan(r.Context(), app, currentUser(r).ID, record)
		if err != nil {
			writeError(w, http.StatusConflict, "plan is no longer current; refresh it before approval")
			return
		}
		writeClassifiedError(w, http.StatusConflict, "plan is stale; review the refreshed plan", apiErrorMetadata{
			code:        "plan.stale",
			category:    "plan",
			retryable:   false,
			remediation: "Review the refreshed plan and submit a new approval before continuing.",
		}, map[string]any{"plan": toPlanView(refreshed)})
		return
	}
	activeApprovals, err := s.Store.ListPlanApprovals(r.Context(), record.ID, record.Plan.Digest)
	if err != nil {
		writeStoreError(w, "could not load existing approvals")
		return
	}
	for _, existing := range activeApprovals {
		if existing.Approval.ActorID == currentUser(r).ID {
			writeError(w, http.StatusConflict, "you have already approved this plan")
			return
		}
	}
	tally, _ := s.planApprovalTally(r.Context(), record.Plan, app.WorkspaceID, activeApprovals)
	if core.ApprovalsComplete(record.Plan, tally) {
		writeError(w, http.StatusConflict, "this plan already has all required approvals")
		return
	}
	if !core.ApprovalWouldCount(record.Plan, tally, role, currentUser(r).ID) {
		writeError(w, http.StatusForbidden, "the remaining approvals must come from application owners")
		return
	}
	deletes := make([]core.Change, 0)
	privileged := make([]core.Change, 0)
	for _, change := range record.Plan.Changes {
		if change.Kind == core.Delete {
			deletes = append(deletes, change)
		}
		if change.Identity.ClusterScoped {
			privileged = append(privileged, change)
		}
	}
	approvalID := store.NewID()
	expires := time.Now().Add(10 * time.Minute)
	if record.ExpiresAt.Before(expires) {
		expires = record.ExpiresAt
	}
	approval := core.DeletionApproval{PlanDigest: record.Plan.Digest, ActorID: currentUser(r).ID, Deletes: deletes, Privileged: privileged, ExpiresAt: expires}
	if err := s.Store.CreateApproval(r.Context(), approvalID, record.ID, approval, expires, input.Comment); err != nil {
		if strings.Contains(err.Error(), "already") || strings.Contains(err.Error(), "required approvals") {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		if strings.Contains(err.Error(), "eligible") {
			writeError(w, http.StatusForbidden, err.Error())
			return
		}
		if strings.Contains(err.Error(), "plan is no longer current") {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeStoreError(w, "could not save approval")
		return
	}
	// Reload after saving: concurrent approvers may have completed the threshold.
	activeApprovals, err = s.Store.ListPlanApprovals(r.Context(), record.ID, record.Plan.Digest)
	if err != nil {
		writeStoreError(w, "approval recorded, but could not reload plan approvals")
		return
	}
	tally, approvalIDs := s.planApprovalTally(r.Context(), record.Plan, app.WorkspaceID, activeApprovals)
	approvalState := "pending"
	if core.ApprovalsComplete(record.Plan, tally) {
		approvalState = "threshold_met"
	}
	s.Metrics.RecordApproval(approvalState)
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "plan.approved", "application", app.ID, map[string]any{"planId": record.ID, "approvalId": approvalID, "digest": record.Plan.Digest, "kind": record.Plan.ApprovalKind, "deletions": len(deletes), "privilegedChanges": len(privileged), "comment": input.Comment})
	response := map[string]any{"id": approvalID, "planId": record.ID, "planDigest": record.Plan.Digest, "expiresAt": expires, "requiredApprovals": required, "approvedApprovals": tally.Total, "requiredOwnerApprovals": core.RequiredOwnerApprovalCount(record.Plan), "approvedOwnerApprovals": tally.Owners, "comment": input.Comment}
	if shouldAutoApplyApprovedPlan(app, record.Plan, tally) {
		operation, queueErr := s.queueApprovedAutoSync(r, app, record, approvalIDs)
		if queueErr != nil {
			var stale *syncer.StalePlanError
			if errors.As(queueErr, &stale) {
				writeClassifiedError(w, http.StatusConflict, "plan changed after approval; review the refreshed plan", apiErrorMetadata{code: "plan.stale", category: "plan", remediation: "Review and approve the refreshed plan before syncing."}, map[string]any{"plan": toPlanView(stale.Fresh)})
				return
			}
			s.Logger.WarnContext(r.Context(), "approved automatic sync could not be queued", "applicationId", app.ID, "planId", record.ID, "error", queueErr)
			response["autoApplyError"] = "Approval recorded, but automatic sync could not be queued. Refresh the plan and operation state before retrying Apply."
		} else {
			response["operation"] = operation
			s.Logger.InfoContext(r.Context(), "approved automatic sync queued", "applicationId", app.ID, "planId", record.ID, "operationId", operation.ID)
		}
	}
	writeJSON(w, http.StatusCreated, response)
}

// Approval authorizes this exact snapshot; auto-safe configuration authorizes
// the system to queue it once all required approvals have been recorded.
func shouldAutoApplyApprovedPlan(app store.Application, plan core.Plan, approved core.ApprovalTally) bool {
	return (app.SyncPolicy == "auto-safe" || app.SyncPolicy == "auto") && !app.AutoSyncPaused && !app.Decommissioning && !app.ConfigurationMissing && plan.Rollback == nil && !plan.Decommission && core.RequiredApprovalCount(plan) > 0 && core.ApprovalsComplete(plan, approved)
}

func (s *Server) queueApprovedAutoSync(r *http.Request, app store.Application, record store.PlanRecord, approvalIDs []string) (store.Operation, error) {
	previewReview, previewConnection, err := s.Store.ReviewByPreviewApplication(r.Context(), app.ID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return store.Operation{}, err
	}
	if err == nil {
		if err := s.validatePRDeployment(r.Context(), previewConnection, previewReview, app, record); err != nil {
			return store.Operation{}, err
		}
	}
	return s.Syncer.ApplyWithApprovals(r.Context(), record.ID, "justcd-system", approvalIDs)
}

func (s *Server) listPlanApprovals(w http.ResponseWriter, r *http.Request) {
	record, app, ok := s.authorizedPlan(w, r, "viewer")
	if !ok {
		return
	}
	required := core.RequiredApprovalCount(record.Plan)
	// Starting a sync consumes the plan's approvals, so once one is running or done they keep
	// counting, and an applied plan keeps its approvers. A failed sync consumes nothing that counts.
	applied := record.Status == "applied"
	if !applied {
		live, liveErr := s.Store.PlanHasLiveOperation(r.Context(), record.ID)
		if liveErr != nil {
			writeStoreError(w, "could not load plan approvals")
			return
		}
		applied = live
	}
	list := s.Store.ListPlanApprovals
	if applied {
		list = s.Store.ListPlanApprovalHistory
	}
	items, err := list(r.Context(), record.ID, record.Plan.Digest)
	if err != nil {
		writeStoreError(w, "could not load plan approvals")
		return
	}
	type approvalView struct {
		ID          string     `json:"id"`
		ActorID     string     `json:"actorId"`
		DisplayName string     `json:"displayName"`
		Email       string     `json:"email"`
		Comment     string     `json:"comment"`
		Role        string     `json:"role,omitempty"`
		Eligible    bool       `json:"eligible"`
		Owner       bool       `json:"applicationOwner"`
		ExpiresAt   time.Time  `json:"expiresAt"`
		CreatedAt   time.Time  `json:"createdAt"`
		UsedAt      *time.Time `json:"usedAt,omitempty"`
	}
	approvals := make([]approvalView, 0, len(items))
	approvedActors := make(map[string]bool, len(items))
	var tally core.ApprovalTally
	currentUserApproved := false
	for _, item := range items {
		user, userErr := s.Store.UserByID(r.Context(), item.Approval.ActorID)
		role := ""
		if userErr == nil {
			role, _ = s.Store.WorkspaceRole(r.Context(), user, app.WorkspaceID)
		}
		eligible := userErr == nil && role != "" && core.ApprovalRoleAllows(record.Plan, role, item.Approval.ActorID)
		// The apply counted this approval at the time, whatever the approver's role is today.
		if applied && item.UsedAt != nil {
			eligible = true
		}
		name, email := "Former workspace member", ""
		if userErr == nil {
			name, email = user.DisplayName, user.Email
			if name == "" {
				name = email
			}
		}
		owner := eligible && core.IsOwnerApprover(record.Plan, role, item.Approval.ActorID)
		approvals = append(approvals, approvalView{ID: item.ID, ActorID: item.Approval.ActorID, DisplayName: name, Email: email, Comment: item.Comment, Role: role, Eligible: eligible, Owner: owner, ExpiresAt: item.Approval.ExpiresAt, CreatedAt: item.CreatedAt, UsedAt: item.UsedAt})
		if eligible && !approvedActors[item.Approval.ActorID] {
			tally.Total++
			if owner {
				tally.Owners++
			}
		}
		if eligible {
			approvedActors[item.Approval.ActorID] = true
			if item.Approval.ActorID == currentUser(r).ID {
				currentUserApproved = true
			}
		}
	}
	currentRole, roleErr := s.Store.WorkspaceRole(r.Context(), currentUser(r), app.WorkspaceID)
	canApprove := required > 0 && record.Status == "current" && time.Now().Before(record.ExpiresAt) && roleErr == nil && currentRole != "" && core.ApprovalRoleAllows(record.Plan, currentRole, currentUser(r).ID) && !currentUserApproved && core.ApprovalWouldCount(record.Plan, tally, currentRole, currentUser(r).ID)
	view := map[string]any{
		"planId":                 record.ID,
		"planDigest":             record.Plan.Digest,
		"approvalKind":           record.Plan.ApprovalKind,
		"requiredApprovals":      required,
		"approvedApprovals":      tally.Total,
		"requiredOwnerApprovals": core.RequiredOwnerApprovalCount(record.Plan),
		"approvedOwnerApprovals": tally.Owners,
		"approvalsComplete":      required > 0 && core.ApprovalsComplete(record.Plan, tally),
		"approverRoles":          record.Plan.ApproverRoles,
		"approverUserIds":        record.Plan.ApproverUserIDs,
		"currentUserApproved":    currentUserApproved,
		"currentUserOwner":       roleErr == nil && core.IsOwnerApprover(record.Plan, currentRole, currentUser(r).ID),
		"canApprove":             canApprove,
		"approvals":              approvals,
	}
	if record.Plan.OwnerApproval != nil {
		view["ownerApproverIds"] = record.Plan.OwnerApproval.ApproverIDs
		view["ownerApprovalFallback"] = record.Plan.OwnerApproval.Fallback
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) applyPlan(w http.ResponseWriter, r *http.Request) {
	record, app, ok := s.authorizedPlan(w, r, "deployer")
	if !ok {
		return
	}
	previewReview, previewConnection, previewErr := s.Store.ReviewByPreviewApplication(r.Context(), app.ID)
	if previewErr != nil && !errors.Is(previewErr, sql.ErrNoRows) {
		writeStoreError(w, "could not verify preview policy")
		return
	}
	if previewErr == nil && !record.Plan.Decommission {
		if err := s.validatePRDeployment(r.Context(), previewConnection, previewReview, app, record); err != nil {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
	}
	if record.Plan.Decommission && !s.requireWorkspaceRole(w, r, app.WorkspaceID, "owner") {
		return
	}
	if record.Plan.Rollback != nil && !s.requireWorkspaceRole(w, r, app.WorkspaceID, "owner") {
		return
	}
	var input struct {
		ApprovalIDs []string `json:"approvalIds"`
		ApprovalID  string   `json:"approvalId"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if input.ApprovalID != "" && len(input.ApprovalIDs) > 0 {
		writeError(w, http.StatusBadRequest, "use either approvalId or approvalIds")
		return
	}
	approvalIDs := input.ApprovalIDs
	if input.ApprovalID != "" {
		approvalIDs = []string{input.ApprovalID}
	}
	operation, err := s.Syncer.ApplyWithApprovals(r.Context(), record.ID, currentUser(r).ID, approvalIDs)
	if err != nil {
		if errors.Is(err, store.ErrPlanNotCurrent) {
			writeClassifiedError(w, http.StatusConflict, err.Error(), apiErrorMetadata{
				code: "plan.unavailable", category: "plan", retryable: false,
				remediation: "Generate and review a fresh plan before syncing.",
			}, nil)
			return
		}
		var stale *syncer.StalePlanError
		if errors.As(err, &stale) {
			writeClassifiedError(w, http.StatusConflict, "plan is stale; review the refreshed plan", apiErrorMetadata{
				code:        "plan.stale",
				category:    "plan",
				retryable:   false,
				remediation: "Review the refreshed plan and submit a new approval before applying it.",
			}, map[string]any{"plan": toPlanView(stale.Fresh)})
			return
		}
		if strings.Contains(err.Error(), "approv") || strings.Contains(err.Error(), "already has an active operation") || strings.Contains(err.Error(), "changed after approval") {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		s.Logger.ErrorContext(r.Context(), "plan apply failed", "applicationId", app.ID, "planId", record.ID, "error", err)
		writeClassifiedError(w, http.StatusBadGateway, "sync failed", apiErrorMetadata{
			code:        "sync.apply_failed",
			category:    "kubernetes",
			retryable:   false,
			remediation: "Inspect the operation results, refresh the plan, and retry only after resolving the failed resource.",
		}, map[string]any{"applicationId": app.ID, "operation": operation})
		return
	}
	s.Logger.InfoContext(r.Context(), "deployment operation queued", "applicationId", app.ID, "planId", record.ID, "operationId", operation.ID, "operationType", operation.Type)
	writeJSON(w, http.StatusAccepted, map[string]any{"operation": operation})
}

func (s *Server) createPlanSelection(w http.ResponseWriter, r *http.Request) {
	record, app, ok := s.authorizedPlan(w, r, "deployer")
	if !ok {
		return
	}
	if record.Plan.Decommission {
		if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "owner") {
			return
		}
		var selection core.PlanSelection
		if err := decodeJSON(w, r, &selection); err != nil {
			return
		}
		if len(selection.Resources) > 0 || len(selection.Fields) > 0 || len(selection.Recreations) > 0 {
			writeError(w, http.StatusBadRequest, "deletion plans only support the keepNamespaces option")
			return
		}
		selected, err := s.Syncer.SelectDecommissionNamespaces(r.Context(), app, record, currentUser(r).ID, selection.KeepNamespaces)
		if err != nil {
			writeError(w, http.StatusConflict, "could not update namespace retention; refresh the plan and try again")
			return
		}
		writeJSON(w, http.StatusCreated, toPlanView(selected))
		return
	}
	if record.Plan.Rollback != nil {
		writeError(w, http.StatusBadRequest, "rollback plans are immutable and cannot exclude resources or fields")
		return
	}
	var input core.PlanSelection
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if input.KeepNamespaces {
		writeError(w, http.StatusBadRequest, "namespace retention is only available for deletion plans")
		return
	}
	if len(input.Resources) > 10000 || len(input.Fields) > 10000 || len(input.Recreations) > 1000 {
		writeError(w, http.StatusBadRequest, "plan selection contains too many exclusions")
		return
	}
	freshSource, _, err := s.Syncer.CalculatePlanWithSelection(r.Context(), app, record.Plan.Selection)
	// If the previous replacement cannot be validated, start a clean review.
	// Never carry its approvals or a destructive selection into the new plan.
	resetRecreation := err != nil && len(record.Plan.Selection.Recreations) > 0
	if err != nil && !resetRecreation {
		writePlanFailure(w, http.StatusUnprocessableEntity, "could not safely recheck the plan", app.ID, err)
		return
	}
	if resetRecreation || record.Status != "current" || !time.Now().Before(record.ExpiresAt) || freshSource.Digest != record.Plan.Digest {
		selection := record.Plan.Selection
		if resetRecreation {
			selection = core.PlanSelection{}
		}
		refreshed, buildErr := s.Syncer.BuildPlanWithSelection(r.Context(), app, currentUser(r).ID, selection)
		if buildErr != nil {
			writeError(w, http.StatusConflict, "plan is stale; refresh it before changing the selection")
			return
		}
		writeClassifiedError(w, http.StatusConflict, "plan is stale; review the refreshed plan", apiErrorMetadata{
			code:        "plan.stale",
			category:    "plan",
			retryable:   false,
			remediation: "Review the refreshed plan and submit a new selection before continuing.",
		}, map[string]any{"plan": toPlanView(refreshed)})
		return
	}
	baseline, _, err := s.Syncer.CalculatePlan(r.Context(), app)
	if err != nil {
		writePlanFailure(w, http.StatusUnprocessableEntity, "could not safely validate the selected changes", app.ID, err)
		return
	}
	availableResources := map[string]bool{}
	availableFields := map[string]map[string]bool{}
	for _, change := range baseline.Changes {
		key := change.Identity.Key()
		availableResources[key] = true
		availableFields[key] = map[string]bool{}
		alreadyIgnored := map[string]bool{}
		for _, path := range change.IgnoredPaths {
			alreadyIgnored[path] = true
		}
		for _, path := range change.ChangedPaths {
			canonical, canonicalErr := render.CanonicalJSONPointer(path)
			if canonicalErr == nil && !alreadyIgnored[canonical] {
				availableFields[key][canonical] = true
			}
		}
	}
	for i := range input.Resources {
		identity := &input.Resources[i]
		if identity.ClusterID == "" {
			identity.ClusterID = app.ClusterID
		}
		identity.ClusterScoped = identity.Namespace == ""
		if !availableResources[identity.Key()] {
			writeError(w, http.StatusBadRequest, "resource exclusion must target an exact resource with a change in this plan")
			return
		}
	}
	for i := range input.Fields {
		field := &input.Fields[i]
		if field.Identity.ClusterID == "" {
			field.Identity.ClusterID = app.ClusterID
		}
		field.Identity.ClusterScoped = field.Identity.Namespace == ""
		canonical, pathErr := render.CanonicalJSONPointer(field.Path)
		if pathErr != nil {
			writeError(w, http.StatusBadRequest, pathErr.Error())
			return
		}
		field.Path = canonical
		if !availableFields[field.Identity.Key()][field.Path] {
			writeError(w, http.StatusBadRequest, "field exclusion must target a changed field in this plan; arrays can only be excluded as a whole")
			return
		}
	}
	seenRecreations := map[string]bool{}
	for i := range input.Recreations {
		selected := &input.Recreations[i]
		if selected.Identity.ClusterID == "" {
			selected.Identity.ClusterID = app.ClusterID
		}
		key := selected.Identity.Key()
		valid := false
		for _, change := range baseline.Changes {
			if change.Identity.Key() == key && change.RecreationRequired && change.Kind == core.Update {
				valid = true
			}
		}
		if !valid || seenRecreations[key] || (selected.PropagationPolicy != "Orphan" && selected.PropagationPolicy != "Foreground" && selected.PropagationPolicy != "Background") {
			writeError(w, http.StatusBadRequest, "recreation must select a unique immutable StatefulSet update and Orphan, Foreground, or Background propagation")
			return
		}
		for _, identity := range input.Resources {
			if identity.Key() == key {
				writeError(w, http.StatusBadRequest, "cannot both recreate and exclude a StatefulSet")
				return
			}
		}
		for _, field := range input.Fields {
			if field.Identity.Key() == key {
				writeError(w, http.StatusBadRequest, "cannot recreate a StatefulSet with excluded fields")
				return
			}
		}
		seenRecreations[key] = true
	}
	newRecord, err := s.Syncer.BuildPlanWithSelection(r.Context(), app, currentUser(r).ID, input)
	if err != nil {
		s.Logger.Warn("selected plan calculation failed", "applicationId", app.ID, "error", err)
		writePlanFailure(w, http.StatusUnprocessableEntity, "could not safely create a selected plan", app.ID, err)
		return
	}
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "plan.selection_created", "application", app.ID, map[string]any{"sourcePlanId": record.ID, "planId": newRecord.ID, "digest": newRecord.Plan.Digest, "excludedResources": len(input.Resources), "excludedFields": len(input.Fields)})
	writeJSON(w, http.StatusCreated, toPlanView(newRecord))
}

func (s *Server) listIgnoreRules(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		return
	}
	items, err := s.Store.IgnoreRules(r.Context(), app.ID)
	if err != nil {
		writeStoreError(w, "could not load ignore rules")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) createIgnoreRule(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "owner") {
		return
	}
	var input struct {
		Identity core.Identity `json:"identity"`
		Path     string        `json:"path"`
		Reason   string        `json:"reason"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	input.Reason = strings.TrimSpace(input.Reason)
	input.Path = strings.TrimSpace(input.Path)
	if len(input.Reason) < 5 || len(input.Reason) > 500 {
		writeError(w, http.StatusBadRequest, "an ignore reason between 5 and 500 characters is required")
		return
	}
	if input.Identity.ClusterID == "" {
		input.Identity.ClusterID = app.ClusterID
	}
	input.Identity.ClusterScoped = input.Identity.Namespace == ""
	if input.Path != "" {
		canonical, pathErr := render.CanonicalJSONPointer(input.Path)
		if pathErr != nil {
			writeError(w, http.StatusBadRequest, pathErr.Error())
			return
		}
		input.Path = canonical
	}
	if err := s.Syncer.ValidateIgnoreRule(r.Context(), app, input.Identity, input.Path); err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	rule := core.IgnoreRule{ID: store.NewID(), Identity: input.Identity, Path: input.Path, Reason: input.Reason}
	if err := s.Store.CreateIgnoreRule(r.Context(), app.ID, currentUser(r).ID, rule); err != nil {
		if strings.Contains(err.Error(), "currently syncing") {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeError(w, http.StatusConflict, "an identical ignore rule already exists or could not be saved")
		return
	}
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "application.ignore_rule_created", "application", app.ID, map[string]any{"ruleId": rule.ID, "identity": rule.Identity, "path": rule.Path, "reason": rule.Reason})
	writeJSON(w, http.StatusCreated, rule)
}

func (s *Server) deleteIgnoreRule(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "owner") {
		return
	}
	rule, err := s.Store.DeleteIgnoreRule(r.Context(), app.ID, r.PathValue("ruleID"))
	if errors.Is(err, store.ErrGitManagedIgnore) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "ignore rule not found")
		return
	}
	if err != nil {
		if strings.Contains(err.Error(), "currently syncing") {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeStoreError(w, "could not delete ignore rule")
		return
	}
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "application.ignore_rule_deleted", "application", app.ID, map[string]any{"ruleId": rule.ID, "identity": rule.Identity, "path": rule.Path, "reason": rule.Reason})
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) authorizedPlan(w http.ResponseWriter, r *http.Request, minimum string) (store.PlanRecord, store.Application, bool) {
	record, err := s.Store.PlanByID(r.Context(), r.PathValue("planID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "plan not found")
		return store.PlanRecord{}, store.Application{}, false
	}
	app, err := s.Store.ApplicationByID(r.Context(), record.Plan.ApplicationID)
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return store.PlanRecord{}, store.Application{}, false
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, minimum) {
		return store.PlanRecord{}, store.Application{}, false
	}
	return record, app, true
}

func (s *Server) listApplicationResources(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		return
	}
	managed, err := s.Store.ManagedResources(r.Context(), app.ID)
	if err != nil {
		writeStoreError(w, "could not load application resources")
		return
	}
	type resourceView struct {
		Identity        core.Identity `json:"identity"`
		UID             string        `json:"uid"`
		ResourceVersion string        `json:"resourceVersion"`
		Adopted         bool          `json:"adopted"`
	}
	items := make([]resourceView, 0, len(managed))
	for _, item := range managed {
		item.Identity.ClusterScoped = item.Identity.Namespace == ""
		items = append(items, resourceView{Identity: item.Identity, UID: item.UID, ResourceVersion: item.ResourceVersion, Adopted: item.Adopted})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) listApplicationOperations(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		return
	}
	limit, offset := 50, 0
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
	status, operationType, query := r.URL.Query().Get("status"), r.URL.Query().Get("type"), strings.TrimSpace(r.URL.Query().Get("q"))
	switch status {
	case "", "queued", "running", "succeeded", "failed", "cancelled":
	default:
		writeError(w, http.StatusBadRequest, "invalid operation status filter")
		return
	}
	switch operationType {
	case "", "sync", "rollback", "resource_action":
	default:
		writeError(w, http.StatusBadRequest, "invalid operation type filter")
		return
	}
	if len(query) > 256 {
		writeError(w, http.StatusBadRequest, "operation search must be at most 256 bytes")
		return
	}
	items, err := s.Store.ListOperationsFilteredPage(r.Context(), app.ID, limit+1, offset, status, operationType, query)
	if err != nil {
		writeStoreError(w, "could not load application operations")
		return
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	total, err := s.Store.CountOperationsFiltered(r.Context(), app.ID, status, operationType, query)
	if err != nil {
		writeStoreError(w, "could not load application operations")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "hasMore": hasMore, "total": total})
}

var _ = errors.Is

func (s *Server) inspectRecreation(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	op, err := s.Store.OperationByID(ctx, r.PathValue("operationID"))
	if err != nil || op.PlanID == nil || op.Status != "failed" {
		writeError(w, http.StatusNotFound, "failed operation not found")
		return
	}
	app, err := s.Store.ApplicationByID(ctx, op.ApplicationID)
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		return
	}
	record, err := s.Store.PlanByID(ctx, *op.PlanID)
	if err != nil || record.Plan.ApplicationID != app.ID {
		writeError(w, http.StatusNotFound, "reviewed plan not found")
		return
	}
	for _, resource := range op.Progress.Resources {
		if resource.ReasonCode != "statefulset_recreation_incomplete" {
			continue
		}
		for _, change := range record.Plan.Changes {
			if change.Identity.Key() != resource.Identity.Key() || change.Recreation == nil {
				continue
			}
			report, err := s.Syncer.InspectRecreation(ctx, app, change)
			if err != nil {
				writeError(w, http.StatusBadGateway, "Could not verify the controller and its dependents. Check cluster access before attempting recovery.")
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, http.StatusOK, report)
			return
		}
	}
	writeError(w, http.StatusNotFound, "no interrupted StatefulSet recreation found")
}

func (s *Server) replaceScheduledPlan(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	op, err := s.Store.OperationByID(ctx, r.PathValue("operationID"))
	if err != nil {
		writeError(w, 404, "operation not found")
		return
	}
	app, err := s.Store.ApplicationByID(ctx, op.ApplicationID)
	if err != nil {
		writeError(w, 404, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "deployer") {
		return
	}
	var input struct {
		PreviewDigest string `json:"previewDigest"`
	}
	if err := decodeJSON(w, r, &input); err != nil || input.PreviewDigest == "" {
		writeError(w, 400, "a preview digest is required")
		return
	}
	if app.ConfigurationMissing || app.Decommissioning || op.Status != "queued" || !op.ScheduleDeferred || op.Type != "sync" {
		writeError(w, 409, "scheduled sync is no longer replaceable")
		return
	}
	record, err := s.Syncer.PreviewPlan(ctx, app)
	if err != nil {
		writePlanFailure(w, 422, "could not refresh the preview", app.ID, err)
		return
	}
	if record.Plan.Digest != input.PreviewDigest {
		writeError(w, 409, "Git or the cluster changed. Preview the changes again.")
		return
	}
	record.CreatedBy = currentUser(r).ID
	record.Status = "current"
	record.ExpiresAt = record.CreatedAt.Add(15 * time.Minute)
	if err := s.Store.ReplaceScheduledPlan(ctx, record, op.ID); err != nil {
		if errors.Is(err, store.ErrPlanNotCurrent) {
			writeError(w, 409, "The queued sync changed or matches this preview. Refresh before replacing it.")
			return
		}
		writeStoreError(w, "could not replace scheduled sync")
		return
	}
	writeJSON(w, 201, toPlanView(record))
}

func (s *Server) preflightPlan(w http.ResponseWriter, r *http.Request) {
	record, app, ok := s.authorizedPlan(w, r, "deployer")
	if !ok {
		return
	}
	if record.Status != "current" || record.Plan.Decommission || record.Plan.Rollback != nil || time.Now().After(record.ExpiresAt) {
		writeError(w, 409, "Check for changes to get a current sync plan.")
		return
	}
	findings, err := s.Syncer.Preflight(r.Context(), app, record)
	if errors.Is(err, store.ErrPlanNotCurrent) {
		writeError(w, 409, "The reviewed inputs changed. Check for changes again.")
		return
	}
	if err != nil {
		writePlanFailure(w, 422, "could not complete preflight checks", app.ID, err)
		return
	}
	writeJSON(w, 200, map[string]any{"checkedAt": time.Now().UTC(), "findings": findings})
}
