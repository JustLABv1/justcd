package syncer

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/kube"
	"github.com/justlab/justcd/services/backend/internal/observability"
	"github.com/justlab/justcd/services/backend/internal/render"
	"github.com/justlab/justcd/services/backend/internal/schedule"
	"github.com/justlab/justcd/services/backend/internal/store"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
)

type StalePlanError struct{ Fresh store.PlanRecord }

func (e *StalePlanError) Error() string { return "plan changed and requires a new review" }

func (s *Service) Apply(ctx context.Context, planID, actorID, approvalID string) (store.Operation, error) {
	var approvalIDs []string
	if approvalID != "" {
		approvalIDs = []string{approvalID}
	}
	return s.ApplyWithApprovals(ctx, planID, actorID, approvalIDs)
}

func (s *Service) ApplyWithApprovals(ctx context.Context, planID, actorID string, approvalIDs []string) (store.Operation, error) {
	record, err := s.Store.PlanByID(ctx, planID)
	if err != nil {
		return store.Operation{}, err
	}
	app, err := s.Store.ApplicationByID(ctx, record.Plan.ApplicationID)
	if err != nil {
		return store.Operation{}, err
	}
	if record.Plan.Rollback != nil {
		actor, err := s.Store.UserByID(ctx, actorID)
		if err != nil {
			return store.Operation{}, errors.New("rollback actor is no longer available")
		}
		role, err := s.Store.WorkspaceRole(ctx, actor, app.WorkspaceID)
		if err != nil || role != "owner" {
			return store.Operation{}, errors.New("rollback can only be applied by a workspace owner")
		}
	}
	// Enqueue must not wait for Git rendering or Kubernetes discovery/dry runs.
	// The worker rechecks the exact reviewed digest before any resource mutation
	// and records validation failures in the operation's visible progress.
	if record.Status != "current" || !time.Now().Before(record.ExpiresAt) {
		return store.Operation{}, store.ErrPlanNotCurrent
	}
	if err := s.Store.CheckPlanGuardrails(ctx, record.ID); err != nil {
		return store.Operation{}, err
	}
	for _, change := range record.Plan.Changes {
		if change.ValidationBlocked != "" {
			return store.Operation{}, errors.New(change.ValidationBlocked)
		}
		if change.RecreationRequired && change.Recreation == nil {
			return store.Operation{}, errors.New("select a StatefulSet recreation policy or exclude the update before applying")
		}
		if change.RecreationBlocked != "" {
			return store.Operation{}, errors.New(change.RecreationBlocked)
		}
	}
	required := core.RequiredApprovalCount(record.Plan)
	if required > 0 {
		if len(approvalIDs) < required {
			return store.Operation{}, fmt.Errorf("plan requires %d eligible approval(s)", required)
		}
		approvals := make([]core.DeletionApproval, 0, len(approvalIDs))
		seenIDs := make(map[string]bool, len(approvalIDs))
		seenActors := make(map[string]bool, len(approvalIDs))
		for _, approvalID := range approvalIDs {
			if approvalID == "" || seenIDs[approvalID] {
				return store.Operation{}, errors.New("approval IDs must be unique and non-empty")
			}
			seenIDs[approvalID] = true
			stored, err := s.Store.ApprovalByID(ctx, approvalID)
			if err != nil || stored.UsedAt != nil || stored.PlanID != record.ID {
				return store.Operation{}, errors.New("approval is expired, already used, or unavailable")
			}
			if seenActors[stored.Approval.ActorID] {
				return store.Operation{}, errors.New("approvals must come from distinct workspace members")
			}
			seenActors[stored.Approval.ActorID] = true
			approver, err := s.Store.UserByID(ctx, stored.Approval.ActorID)
			role := ""
			if err == nil {
				role, err = s.Store.WorkspaceRole(ctx, approver, app.WorkspaceID)
			}
			if err != nil || role == "" || !core.ApprovalRoleAllows(record.Plan, role, stored.Approval.ActorID) {
				return store.Operation{}, errors.New("approver is no longer eligible for this plan")
			}
			stored.Approval.OwnerApproval = core.IsOwnerApprover(record.Plan, role, stored.Approval.ActorID)
			approvals = append(approvals, stored.Approval)
		}
		if err := core.AuthorizeApplyMany(record.Plan, approvals, time.Now()); err != nil {
			return store.Operation{}, err
		}
	} else if len(approvalIDs) > 0 {
		return store.Operation{}, errors.New("this plan does not require an approval")
	}
	progress, err := store.NewOperationProgress(record.Plan)
	if err != nil {
		return store.Operation{}, err
	}
	return s.Store.QueueOperation(ctx, app.ID, record.ID, actorID, approvalIDs, record.Plan.Digest, observability.TraceParent(ctx), 90*time.Second, progress)
}

func (s *Service) executeQueuedOperation(ctx context.Context, operation store.Operation) (store.Operation, error) {
	ctx, span := otel.Tracer("justcd/syncer").Start(ctx, "operation.apply")
	defer span.End()
	attributes := []attribute.KeyValue{
		attribute.String("operation.id", operation.ID),
		attribute.String("application.id", operation.ApplicationID),
		attribute.String("operation.type", operation.Type),
	}
	if operation.PlanID != nil {
		attributes = append(attributes, attribute.String("plan.id", *operation.PlanID))
	}
	span.SetAttributes(attributes...)
	if operation.PlanID == nil {
		observability.MarkError(span, errors.New("queued operation has no plan"))
		return operation, errors.New("queued operation has no plan")
	}
	operationID, planID := operation.ID, *operation.PlanID
	record, err := s.Store.PlanByID(ctx, planID)
	if err != nil {
		return operation, err
	}
	ctx = kube.WithExecution(ctx, operationID, planID, record.Plan.Digest)
	app, err := s.Store.ApplicationByID(ctx, record.Plan.ApplicationID)
	if err != nil {
		return operation, err
	}
	actorID := ""
	if operation.ActorID != nil {
		actorID = *operation.ActorID
	}
	finishFailure := func(cause error, planStatus string) (store.Operation, error) {
		finishCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		var incompleteRecreation *recreationFailure
		if errors.Is(cause, store.ErrOperationCancelled) && !errors.As(cause, &incompleteRecreation) {
			if err := s.Store.FinishCancelledOperation(finishCtx, operation); err != nil {
				return operation, err
			}
			return s.Store.OperationByID(finishCtx, operationID)
		}
		message := safeApplyFailure(cause, operation.Progress, operation.Type)
		// Concurrent steps name the resource that failed; fall back to the
		// single current resource for failures outside a resource step.
		var step *resourceStepError
		if errors.As(cause, &step) {
			failed := step.identity
			operation.Progress.Current = &failed
		}
		var appliedError *AppliedResourceError
		if errors.As(cause, &appliedError) && operation.Progress.Current != nil {
			for i := range operation.Progress.Resources {
				r := &operation.Progress.Resources[i]
				if r.Identity.Key() == operation.Progress.Current.Key() {
					r.MutationApplied, r.Stage, r.ReasonCode = true, "ownership_cleanup", "ownership_cleanup_failed"
					var changed *ownershipChangedError
					if errors.As(cause, &changed) {
						r.ReasonCode, r.ChangedPaths = "live_state_changed_after_apply", changed.Paths
					}
				}
			}
		}
		if errors.As(cause, &incompleteRecreation) && operation.Progress.Current != nil {
			for i := range operation.Progress.Resources {
				if operation.Progress.Resources[i].Identity.Key() == operation.Progress.Current.Key() {
					operation.Progress.Resources[i].ReasonCode = "statefulset_recreation_incomplete"
				}
			}
		}
		operation.Progress.Stop(message)
		operation.Progress.SetFailureDetail(kubernetesFailureDetail(cause))
		if err := s.Store.SetOperationProgress(finishCtx, operationID, operation.Progress); err != nil {
			return operation, errors.Join(cause, err)
		}
		persisted, err := s.Store.OperationByID(finishCtx, operationID)
		if err != nil {
			return operation, errors.Join(cause, err)
		}
		automatic := !app.AutoSyncPaused && !persisted.Progress.CancelRequested && operation.Type == "sync" && !record.Plan.Decommission && record.Plan.Rollback == nil
		decision := DecideRetry(ctx, app.RetryPolicy, operation.AttemptCount, cause, time.Now().UTC(), retryJitterSample(), automatic)
		if persisted.Progress.CancelRequested {
			decision.NextRetryAt = nil
			decision.TerminalReason = "cancelled_after_failure_requires_review"
		}
		if planStatus == "stale" {
			decision.NextRetryAt = nil
			decision.TerminalReason = "plan_changed_requires_review"
		}
		if operation.Type == "rollback" {
			decision.NextRetryAt = nil
			decision.TerminalReason = "rollback_requires_review"
		}
		if record.Plan.Decommission {
			decision.NextRetryAt = nil
			decision.TerminalReason = "decommission_requires_review"
		}
		if decision.NextRetryAt != nil {
			message += " A fresh plan will be built automatically after the retry backoff."
		}
		if err := s.Store.FinishOperationWithRetry(finishCtx, operationID, app.ID, message, decision.AttemptCount, decision.ErrorCode, decision.NextRetryAt, decision.TerminalReason, planStatus); err != nil {
			return operation, errors.Join(cause, err)
		}
		operation.Status, operation.Message = "failed", message
		operation.AttemptCount = decision.AttemptCount
		operation.ErrorCode = decision.ErrorCode
		operation.NextRetryAt = decision.NextRetryAt
		operation.TerminalReason = decision.TerminalReason
		now := time.Now().UTC()
		operation.FinishedAt = &now
		s.reportEnvironmentDeployment(app, operationID, record, record.Plan.Revision, "failed")
		return operation, cause
	}
	if actorID != systemActorID {
		actor, err := s.Store.UserByID(ctx, actorID)
		if err != nil {
			return finishFailure(errors.New("sync actor is no longer available"), "failed")
		}
		role, err := s.Store.WorkspaceRole(ctx, actor, app.WorkspaceID)
		if err != nil || (role != "owner" && role != "deployer") {
			return finishFailure(errors.New("sync actor no longer has deploy permission"), "failed")
		}
		if record.Plan.Decommission && role != "owner" {
			return finishFailure(errors.New("decommission requires a workspace owner"), "failed")
		}
		if record.Plan.Rollback != nil && role != "owner" {
			return finishFailure(errors.New("rollback requires a workspace owner"), "failed")
		}
	}
	if err := s.Store.CheckPlanGuardrails(ctx, record.ID); err != nil {
		return finishFailure(err, "stale")
	}
	authorizationTime := time.Now()
	// The schedule may delay a request already authorized and durably consumed.
	// Expiry still applies at enqueue; role, digest, and exact change checks remain live.
	if operation.ScheduleDeferred {
		authorizationTime = operation.StartedAt
	}
	if required := core.RequiredApprovalCount(record.Plan); required > 0 {
		approvalIDs := operation.ApprovalIDs
		if len(approvalIDs) == 0 && operation.ApprovalID != "" {
			approvalIDs = []string{operation.ApprovalID}
		}
		if len(approvalIDs) < required {
			return finishFailure(fmt.Errorf("queued operation has %d of %d required approvals", len(approvalIDs), required), "failed")
		}
		approvals := make([]core.DeletionApproval, 0, len(approvalIDs))
		seenActors := make(map[string]bool, len(approvalIDs))
		for _, approvalID := range approvalIDs {
			stored, err := s.Store.ApprovalByID(ctx, approvalID)
			if err != nil || stored.PlanID != record.ID || stored.UsedAt == nil {
				return finishFailure(errors.New("queued approval is unavailable"), "failed")
			}
			if seenActors[stored.Approval.ActorID] {
				return finishFailure(errors.New("queued approvals are not from distinct workspace members"), "failed")
			}
			seenActors[stored.Approval.ActorID] = true
			approver, err := s.Store.UserByID(ctx, stored.Approval.ActorID)
			role := ""
			if err == nil {
				role, err = s.Store.WorkspaceRole(ctx, approver, app.WorkspaceID)
			}
			if err != nil || role == "" || !core.ApprovalRoleAllows(record.Plan, role, stored.Approval.ActorID) {
				return finishFailure(errors.New("approver is no longer eligible for this plan"), "failed")
			}
			stored.Approval.OwnerApproval = core.IsOwnerApprover(record.Plan, role, stored.Approval.ActorID)
			approvals = append(approvals, stored.Approval)
		}
		if err := core.AuthorizeApplyMany(record.Plan, approvals, authorizationTime); err != nil {
			return finishFailure(err, "failed")
		}
	}
	operation.Progress.Phase = "validating"
	if err := s.Store.SetOperationProgress(ctx, operationID, operation.Progress); err != nil {
		return finishFailure(err, "failed")
	}
	recheckCtx, recheckDone := s.beginStage(ctx, stageRecheck)
	fresh, observed, err := s.recheck(recheckCtx, app, record)
	recheckDone()
	if err != nil {
		return finishFailure(err, "failed")
	}
	if record.Status != "current" || !authorizationTime.Before(record.ExpiresAt) || fresh.Digest != record.Plan.Digest {
		return finishFailure(errors.New("plan changed after approval while sync was queued"), "stale")
	}
	input, err := s.loadPlanInput(ctx, app)
	if err != nil {
		return finishFailure(err, "failed")
	}
	input.Selection = record.Plan.Selection
	if observed != nil {
		// The recheck has just read every object; the pre-operation
		// checkpoint reuses those reads instead of scanning again.
		input.Live = observed
	}
	input.IgnoreRules, err = s.Store.IgnoreRules(ctx, app.ID)
	if err != nil {
		return finishFailure(err, "failed")
	}
	orderedChanges, err := core.OrderChanges(record.Plan.Changes)
	if err != nil {
		return finishFailure(err, "failed")
	}
	// Queued operations created by older executors may have a different row
	// order. Preserve their results while aligning the timeline with execution.
	orderedProgress, err := store.NewOperationProgress(record.Plan)
	if err != nil {
		return finishFailure(err, "failed")
	}
	rank := make(map[string]int, len(orderedProgress.Resources))
	for i, resource := range orderedProgress.Resources {
		rank[resource.Identity.Key()] = i
	}
	sort.SliceStable(operation.Progress.Resources, func(i, j int) bool {
		return rank[operation.Progress.Resources[i].Identity.Key()] < rank[operation.Progress.Resources[j].Identity.Key()]
	})
	desired := make(map[string]core.Resource, len(record.Desired))
	for _, resource := range record.Desired {
		desired[resource.Identity.Key()] = resource
	}
	for _, change := range orderedChanges {
		if change.Kind != core.Delete {
			if _, exists := desired[change.Identity.Key()]; !exists {
				return finishFailure(fmt.Errorf("desired resource missing for %s %s/%s", change.Identity.Kind, change.Identity.Namespace, change.Identity.Name), "failed")
			}
		}
	}
	if len(record.Plan.Changes) > 0 && !record.Plan.Decommission {
		checkpointCtx, checkpointDone := s.beginStage(ctx, stageCheckpoint)
		checkpoint, err := s.SavePreOperationCheckpoint(checkpointCtx, app, operationID, input)
		checkpointDone()
		if err != nil {
			return finishFailure(fmt.Errorf("could not durably save the pre-operation checkpoint: %w", err), "failed")
		}
		operation.RollbackCheckpointID = checkpoint.ID
	}
	// Admission is checked again after potentially slow live-state validation.
	// Once admitted, the complete operation may finish beyond the window end.
	if operation.ScheduleOverrideReason != "" {
		if err := s.Store.CheckScheduleOverrideOwner(ctx, app.WorkspaceID, operation.ScheduleOverrideActorID); err != nil {
			return finishFailure(err, "failed")
		}
		// The override bypasses windows and freezes, never a pause.
		hold, err := s.Store.PauseHold(ctx, app.ID)
		if err != nil {
			return finishFailure(err, "failed")
		}
		if hold != "" {
			decision := schedule.Decision{Reasons: []string{hold}}
			if err := s.Store.DeferScheduledOperation(ctx, operationID, decision); err != nil {
				return finishFailure(err, "failed")
			}
			operation.Status, operation.Message = "queued", "Waiting for deployment schedule"
			operation.WaitingReasons, operation.NextAllowedAt = decision.Reasons, nil
			return operation, nil
		}
	} else {
		decision, err := s.Store.ApplicationSchedule(ctx, app.ID)
		if err != nil {
			return finishFailure(err, "failed")
		}
		if !decision.Allowed {
			if err := s.Store.DeferScheduledOperation(ctx, operationID, decision); err != nil {
				return finishFailure(err, "failed")
			}
			operation.Status, operation.Message = "queued", "Waiting for deployment schedule"
			operation.WaitingReasons, operation.NextAllowedAt = decision.Reasons, decision.NextAllowedAt
			return operation, nil
		}
	}
	operation.Progress.Phase = "applying"
	if err := s.Store.SetOperationProgress(ctx, operationID, operation.Progress); err != nil {
		return finishFailure(err, "failed")
	}
	// Progress is shared by the resources of a wave. Every change to it is made
	// under progressMu, and each write persists the complete document.
	var progressMu sync.Mutex
	lastProgressWrite := time.Now()
	writeProgress := func() error {
		if err := s.Store.SetOperationProgress(ctx, operationID, operation.Progress); err != nil {
			return err
		}
		lastProgressWrite = time.Now()
		return nil
	}
	pointAtRunning := func() {
		operation.Progress.Current = nil
		for i := range operation.Progress.Resources {
			if r := operation.Progress.Resources[i]; r.Status == "running" || r.Status == "retrying" {
				identity := r.Identity
				operation.Progress.Current = &identity
				return
			}
		}
	}
	// beginResources starts a whole wave in one transaction, which also
	// rechecks cancellation and the guardrail snapshot before any of it runs.
	beginResources := func(identities []core.Identity) error {
		progressMu.Lock()
		defer progressMu.Unlock()
		next := operation.Progress
		next.Resources = append([]store.ResourceProgress(nil), next.Resources...)
		for _, identity := range identities {
			next.BeginResource(identity, operation.AttemptCount)
		}
		first := identities[0]
		next.Current = &first
		if err := s.Store.BeginOperationResource(ctx, operationID, next); err != nil {
			return err
		}
		operation.Progress = next
		lastProgressWrite = time.Now()
		return nil
	}
	completeResource := func(identity core.Identity) error {
		progressMu.Lock()
		defer progressMu.Unlock()
		operation.Progress.CompleteResource(identity)
		pointAtRunning()
		if err := writeProgress(); err != nil {
			return err
		}
		s.checkpoint("resource.recorded")
		return nil
	}
	// A stage that records a cluster mutation is written immediately: recovery
	// relies on it. Earlier stages only update the timeline, so they are
	// written at most once per progressWriteInterval.
	stageReporter := func(identity core.Identity) func(string, bool) error {
		return func(stage string, applied bool) error {
			progressMu.Lock()
			defer progressMu.Unlock()
			for i := range operation.Progress.Resources {
				r := &operation.Progress.Resources[i]
				if r.Identity.Key() == identity.Key() {
					r.Stage = stage
					r.MutationApplied = r.MutationApplied || applied
				}
			}
			if !applied && time.Since(lastProgressWrite) < progressWriteInterval {
				return nil
			}
			return writeProgress()
		}
	}
	for _, identity := range record.Plan.NamespaceCreations {
		if !app.CreateNamespaces || record.Plan.Decommission || record.Plan.Rollback != nil || identity.ClusterID != app.ClusterID || identity.Kind != "Namespace" || identity.APIVersion != "v1" || !identity.ClusterScoped || identity.Namespace != "" {
			return finishFailure(errors.New("invalid namespace prerequisite"), "failed")
		}
		client, err := namespaceProvisioningClient(input, identity.Name)
		if err != nil {
			return finishFailure(err, "failed")
		}
		if err := beginResources([]core.Identity{identity}); err != nil {
			return finishFailure(err, "failed")
		}
		if err := createNamespacePrerequisite(ctx, client.Dynamic.Resource(namespaceResource), identity.Name); err != nil {
			return finishFailure(&resourceStepError{identity: identity, err: fmt.Errorf("create namespace %q: %w", identity.Name, err)}, "failed")
		}
		if err := completeResource(identity); err != nil {
			return finishFailure(err, "failed")
		}
	}
	waves, err := s.executionWaves(record.Plan)
	if err != nil {
		return finishFailure(err, "failed")
	}
	applyCtx, applyDone := s.beginStage(ctx, stageApply)
	for _, wave := range waves {
		if wave[0].Kind == core.Delete {
			applyDone()
			applyDone = func() {}
			break
		}
		if err := s.Store.RenewOperationLease(ctx, operationID, 90*time.Second); err != nil {
			applyDone()
			return finishFailure(err, "failed")
		}
		identities := make([]core.Identity, len(wave))
		for i, change := range wave {
			identities[i] = change.Identity
		}
		// Rollback steps revalidate the operation per resource and reuse the
		// result, so executionWaves keeps them one per wave.
		if record.Plan.Rollback != nil {
			input, err = s.ValidateRollbackResourceStep(applyCtx, operation, record, app, actorID)
			if err != nil {
				applyDone()
				return finishFailure(err, "failed")
			}
		}
		if err := beginResources(identities); err != nil {
			applyDone()
			return finishFailure(err, "failed")
		}
		stepInput := input
		started := make([]bool, len(wave))
		err := forEachLimit(len(wave), input.concurrency(), func(i int) error {
			started[i] = true
			change := wave[i]
			resource := desired[change.Identity.Key()]
			stepCtx := context.WithValue(applyCtx, resourceStageKey{}, stageReporter(resource.Identity))
			if err := s.applyResource(stepCtx, stepInput, app.ID, resource, change); err != nil {
				return &resourceStepError{identity: resource.Identity, err: err}
			}
			return completeResource(resource.Identity)
		})
		if err != nil {
			// Members that never started were not attempted. Return them to
			// queued so the stopped operation reports them as skipped.
			progressMu.Lock()
			for i, change := range wave {
				if started[i] {
					continue
				}
				for j := range operation.Progress.Resources {
					if r := &operation.Progress.Resources[j]; r.Identity.Key() == change.Identity.Key() {
						r.Status, r.Stage, r.StartedAt = "queued", "", nil
					}
				}
			}
			progressMu.Unlock()
			applyDone()
			return finishFailure(err, "failed")
		}
	}
	applyDone()
	_, deleteDone := s.beginStage(ctx, stageDelete)
	for _, wave := range waves {
		change := wave[0]
		if change.Kind != core.Delete {
			continue
		}
		progressMu.Lock()
		operation.Progress.Phase = "deleting"
		err := writeProgress()
		progressMu.Unlock()
		if err != nil {
			deleteDone()
			return finishFailure(err, "failed")
		}
		if err := s.Store.RenewOperationLease(ctx, operationID, 90*time.Second); err != nil {
			deleteDone()
			return finishFailure(err, "failed")
		}
		if record.Plan.Rollback != nil {
			input, err = s.ValidateRollbackResourceStep(ctx, operation, record, app, actorID)
			if err != nil {
				deleteDone()
				return finishFailure(err, "failed")
			}
		}
		if err := beginResources([]core.Identity{change.Identity}); err != nil {
			deleteDone()
			return finishFailure(err, "failed")
		}
		if err := s.deleteResource(ctx, input, app.ID, change); err != nil {
			deleteDone()
			return finishFailure(&resourceStepError{identity: change.Identity, err: err}, "failed")
		}
		if err := completeResource(change.Identity); err != nil {
			deleteDone()
			return finishFailure(err, "failed")
		}
	}
	deleteDone()
	operation.Progress.Phase = "complete"
	if err := s.Store.BeginOperationResource(ctx, operationID, operation.Progress); err != nil {
		return finishFailure(err, "failed")
	}
	health := "synced"
	if record.Plan.Decommission {
		health = "decommissioned"
	}
	if record.Plan.Rollback != nil {
		rollbackRevision := record.Plan.Rollback.Revision
		requireRevision := rollbackRevision == ""
		if err := s.Store.PinApplicationForRollback(ctx, app.ID, record.ID, record.Plan.Rollback.Settings, rollbackRevision, requireRevision); err != nil {
			return finishFailure(fmt.Errorf("cluster changes completed but JustCD could not pin the rollback target: %w", err), "failed")
		}
		app.SourceID = record.Plan.Rollback.Settings.SourceID
		app.ManifestPath = record.Plan.Rollback.Settings.ManifestPath
		app.TargetManifestPath = record.Plan.Rollback.Settings.TargetManifestPath
		app.NamespaceManifestPaths = record.Plan.Rollback.Settings.NamespaceManifestPaths
		app.Renderer = record.Plan.Rollback.Settings.Renderer
		app.HelmChart = record.Plan.Rollback.Settings.HelmChart
		app.KustomizeHelmEnabled = record.Plan.Rollback.Settings.KustomizeHelmEnabled
		app.KustomizeNamespaceOverride = record.Plan.Rollback.Settings.KustomizeNamespaceOverride
		app.HelmValuesFiles = record.Plan.Rollback.Settings.HelmValuesFiles
		app.HelmValuesYAML = record.Plan.Rollback.Settings.HelmValuesYAML
		app.TargetHelmValuesFiles = record.Plan.Rollback.Settings.TargetHelmValuesFiles
		app.TargetHelmValuesYAML = record.Plan.Rollback.Settings.TargetHelmValuesYAML
		app.NamespaceHelmValues = record.Plan.Rollback.Settings.NamespaceHelmValues
		if rollbackRevision != "" {
			app.Revision = rollbackRevision
		}
	}
	if !record.Plan.Decommission {
		snapshotRevision, snapshotSettings := record.Plan.Revision, rollbackSettings(app)
		if record.Plan.Rollback != nil {
			snapshotRevision = record.Plan.Rollback.Revision
			snapshotSettings = record.Plan.Rollback.Settings
		}
		if _, err := s.SaveSuccessfulDeploymentSnapshot(ctx, app, operationID, snapshotRevision, snapshotSettings, input); err != nil {
			return finishFailure(fmt.Errorf("cluster changes completed but the deployment snapshot could not be saved: %w", err), "failed")
		}
	}
	lastSyncedRevision := record.Plan.Revision
	if record.Plan.Rollback != nil {
		lastSyncedRevision = record.Plan.Rollback.Revision
	}
	message := "Sync completed successfully"
	action := "sync.succeeded"
	if record.Plan.Rollback != nil {
		message = "Rollback completed successfully; automatic reconciliation is paused"
		action = "rollback.succeeded"
	}
	operation.Progress.Phase = "complete"
	details := map[string]any{"operationId": operationID, "planId": record.ID, "revision": lastSyncedRevision, "digest": record.Plan.Digest, "changes": len(record.Plan.Changes)}
	if target := record.Plan.Rollback; target != nil {
		details["rollbackTarget"] = map[string]any{"kind": target.Kind, "id": target.ID, "revision": target.Revision}
	}
	operation.Message = message
	s.checkpoint("operation.before_complete")
	if err := s.Store.CompleteDeployment(ctx, operation, lastSyncedRevision, health, action, details); err != nil {
		return operation, err
	}
	s.checkpoint("operation.completed")
	operation.Status = "succeeded"
	operation.Message = message
	now := time.Now().UTC()
	operation.FinishedAt = &now
	if record.Plan.Rollback != nil {
		s.supersedeHealthGates(app)
		s.reportEnvironmentDeployment(app, operationID, record, lastSyncedRevision, "success")
	} else if !record.Plan.Decommission && !s.startHealthGate(app, operationID, record, lastSyncedRevision) {
		s.reportEnvironmentDeployment(app, operationID, record, lastSyncedRevision, "success")
	}
	return operation, nil
}

// kubernetesFailureDetail explains a Kubernetes API rejection in a form that is safe to show users.
// Messages are only passed through for reasons whose text describes policy or availability
// (permissions, quota, admission, existence). Validation errors can echo submitted values, so they
// are reduced to the offending field paths and error types. Anything else yields no detail.
// progressWriteInterval bounds how often timeline-only stage changes reach the
// database. Stages that record a mutation are always written immediately.
const progressWriteInterval = time.Second

// resourceStepError attributes a failure to the resource whose step failed,
// since several resources of a wave can be running at once.
type resourceStepError struct {
	identity core.Identity
	err      error
}

func (e *resourceStepError) Error() string { return e.err.Error() }
func (e *resourceStepError) Unwrap() error { return e.err }

// executionWaves returns the plan's changes in execution order, grouped into
// waves whose members may be applied concurrently. StatefulSet recreations,
// rollback steps and sequential mode (Concurrency of one) run one at a time.
func (s *Service) executionWaves(plan core.Plan) ([][]core.Change, error) {
	waves, err := core.OrderChangeWaves(plan.Changes)
	if err != nil {
		return nil, err
	}
	if s.concurrency() > 1 && plan.Rollback == nil {
		split := make([][]core.Change, 0, len(waves))
		for _, wave := range waves {
			var rest []core.Change
			for _, change := range wave {
				if change.Recreation != nil || change.RecreationRequired {
					split = append(split, []core.Change{change})
				} else {
					rest = append(rest, change)
				}
			}
			if len(rest) > 0 {
				split = append(split, rest)
			}
		}
		return split, nil
	}
	single := make([][]core.Change, 0, len(plan.Changes))
	for _, wave := range waves {
		for _, change := range wave {
			single = append(single, []core.Change{change})
		}
	}
	return single, nil
}

func kubernetesFailureDetail(cause error) string {
	var api apierrors.APIStatus
	var recreation *recreationFailure
	if cause == nil || errors.As(cause, &recreation) || !errors.As(cause, &api) {
		return ""
	}
	status := api.Status()
	reason := string(status.Reason)
	if reason == "" {
		return ""
	}
	switch status.Reason {
	case metav1.StatusReasonForbidden, metav1.StatusReasonUnauthorized, metav1.StatusReasonNotFound,
		metav1.StatusReasonAlreadyExists, metav1.StatusReasonServiceUnavailable, metav1.StatusReasonTimeout,
		metav1.StatusReasonServerTimeout, metav1.StatusReasonTooManyRequests:
		return reason + ": " + compactMessage(status.Message, 600)
	case metav1.StatusReasonInvalid, metav1.StatusReasonBadRequest:
		fields := []string{}
		if status.Details != nil {
			for _, c := range status.Details.Causes {
				if c.Field != "" {
					fields = append(fields, fmt.Sprintf("%s (%s)", c.Field, c.Type))
				}
			}
		}
		if len(fields) == 0 {
			return reason
		}
		if len(fields) > 8 {
			fields = append(fields[:8], "…")
		}
		return reason + ": " + strings.Join(fields, ", ")
	}
	return reason
}

func compactMessage(message string, limit int) string {
	message = strings.Join(strings.Fields(message), " ")
	if runes := []rune(message); len(runes) > limit {
		return string(runes[:limit]) + "…"
	}
	return message
}

func safeApplyFailure(cause error, progress store.OperationProgress, operationType ...string) string {
	var recreation *recreationFailure
	if errors.As(cause, &recreation) {
		return recreation.Error()
	}
	name := "Sync"
	if len(operationType) > 0 && operationType[0] == "rollback" {
		name = "Rollback"
	}
	var appliedError *AppliedResourceError
	if errors.As(cause, &appliedError) {
		return fmt.Sprintf("%s stopped after Kubernetes applied the current resource, but ownership cleanup failed. %d of %d resources fully completed; the current resource may be partially applied. No automatic rollback was attempted. Review cluster state and rebuild the plan.", name, len(progress.Completed), progress.Total)
	}
	if len(progress.Completed) > 0 {
		reason := ""
		if cause != nil && strings.Contains(cause.Error(), "changed after") {
			reason = " Live state or ownership changed after review."
		}
		return fmt.Sprintf("%s stopped after %d of %d resources; completed resources remain applied and were not rolled back.%s Review cluster state and rebuild the plan before retrying.", name, len(progress.Completed), progress.Total, reason)
	}
	if apierrors.IsConflict(cause) && strings.Contains(cause.Error(), "conflict with") {
		return fmt.Sprintf("%s stopped because Kubernetes field ownership conflicts with another manager. Review the affected fields and create a fresh plan before retrying. No automatic rollback was attempted.", name)
	}
	if cause != nil && (strings.Contains(cause.Error(), "changed after") || strings.Contains(cause.Error(), "recheck")) {
		return fmt.Sprintf("%s stopped because live state changed after review. No automatic rollback was attempted. Rebuild and review the plan.", name)
	}
	return fmt.Sprintf("%s did not complete. No automatic rollback was attempted; review cluster state and server logs before retrying.", name)
}

func (s *Service) applyResource(ctx context.Context, input planInput, applicationID string, resource core.Resource, change core.Change) error {
	// Whatever was observed before is about to change. Only the object the
	// API server returns for a completed apply is recorded again.
	input.Live.forget(resource.Identity.Key())
	if err := reportResourceStage(ctx, "checking_live", false); err != nil {
		return err
	}
	mapping, err := input.Mapper.Mapper.RESTMapping(groupKind(resource.Identity), groupVersion(resource.Identity))
	if err != nil {
		return err
	}
	client, err := clientFor(input, resource.Identity)
	if err != nil {
		return err
	}
	var resourceClient dynamic.ResourceInterface
	if mapping.Scope.Name() == "namespace" {
		resourceClient = client.Dynamic.Resource(mapping.Resource).Namespace(resource.Identity.Namespace)
	} else {
		resourceClient = client.Dynamic.Resource(mapping.Resource)
	}
	var existingUID types.UID
	var known *unstructured.Unstructured
	resourceVersion := change.LiveResourceVersion
	if change.Kind == core.Create {
		if _, err := resourceClient.Get(ctx, resource.Identity.Name, metav1.GetOptions{}); err == nil {
			return fmt.Errorf("create target %s %s/%s appeared after plan review; create a new plan", resource.Identity.Kind, resource.Identity.Namespace, resource.Identity.Name)
		} else if !apierrors.IsNotFound(err) {
			return fmt.Errorf("recheck create target %s %s/%s: %w", resource.Identity.Kind, resource.Identity.Namespace, resource.Identity.Name, err)
		}
	} else if change.Kind == core.Update {
		if change.ValidationBlocked != "" {
			return errors.New(change.ValidationBlocked)
		}
		if change.RecreationRequired && change.Recreation == nil {
			return errors.New("StatefulSet recreation policy is required")
		}
		if change.Recreation != nil {
			return s.recreateStatefulSet(ctx, input, applicationID, resource, change, resourceClient)
		}
		current, err := resourceClient.Get(ctx, resource.Identity.Name, metav1.GetOptions{})
		if err != nil {
			return fmt.Errorf("recheck update target %s %s/%s: %w", resource.Identity.Kind, resource.Identity.Namespace, resource.Identity.Name, err)
		}
		if err := validateUpdateTarget(current, change, applicationID, ignoredPathsFor(input, resource.Identity)); err != nil {
			return err
		}
		existingUID = current.GetUID()
		resourceVersion = current.GetResourceVersion()
		known = current
	}
	if err := s.ensurePublishingDatabase(ctx, input, applicationID, resource); err != nil {
		return err
	}
	object, err := render.NormalizedObject(resource)
	if err != nil {
		return err
	}
	object.SetLabels(mergeOwnerLabel(object.GetLabels(), applicationID))
	body, err := object.MarshalJSON()
	if err != nil {
		return err
	}
	if err := reportResourceStage(ctx, "applying", false); err != nil {
		return err
	}
	if change.Kind == core.Create {
		applied, err := resourceClient.Create(ctx, object, metav1.CreateOptions{FieldManager: "justcd/" + applicationID})
		if err != nil {
			return fmt.Errorf("create failed for %s %s/%s: %w", resource.Identity.Kind, resource.Identity.Namespace, resource.Identity.Name, err)
		}
		s.checkpoint("resource.applied")
		if err := reportResourceStage(ctx, "recording", true); err != nil {
			return err
		}
		current, err := render.CanonicalLive(applied, input.Cluster.ID, applicationID, resource.Identity.ClusterScoped)
		if err != nil {
			return err
		}
		current.Manifest = resource.Manifest
		if err := s.Store.UpsertManagedResource(ctx, applicationID, current); err != nil {
			return err
		}
		input.Live.set(resource.Identity.Key(), applied)
		return nil
	}
	object.SetResourceVersion(resourceVersion)
	body, err = object.MarshalJSON()
	if err != nil {
		return err
	}
	fieldManager := "justcd/" + applicationID
	patchOptions := applyPatchOptions(change, fieldManager)
	applied, err := applyWithOwnershipMigrationFrom(ctx, resourceClient, resource.Identity.Name, body, patchOptions, known)
	if err != nil {
		var appliedError *AppliedResourceError
		if errors.As(err, &appliedError) {
			return fmt.Errorf("post-apply cleanup failed for %s %s/%s: %w", resource.Identity.Kind, resource.Identity.Namespace, resource.Identity.Name, err)
		}
		return fmt.Errorf("server-side apply failed for %s %s/%s: %w", resource.Identity.Kind, resource.Identity.Namespace, resource.Identity.Name, err)
	}
	s.checkpoint("resource.applied")
	if err := reportResourceStage(ctx, "recording", true); err != nil {
		return err
	}
	if applied.GetUID() != existingUID {
		return fmt.Errorf("update target %s %s/%s was replaced during apply; create a new plan", resource.Identity.Kind, resource.Identity.Namespace, resource.Identity.Name)
	}
	current, err := render.CanonicalLive(applied, input.Cluster.ID, applicationID, resource.Identity.ClusterScoped)
	if err != nil {
		return err
	}
	current.Manifest = resource.Manifest
	if err := s.Store.UpsertManagedResource(ctx, applicationID, current); err != nil {
		return err
	}
	input.Live.set(resource.Identity.Key(), applied)
	return nil
}

func applyPatchOptions(change core.Change, fieldManager string) metav1.PatchOptions {
	options := metav1.PatchOptions{FieldManager: fieldManager}
	if change.Takeover {
		force := true
		options.Force = &force
	}
	return options
}

// Validate reviewed configuration rather than the review-time version: controllers
// may update status while earlier resources in a long rollout are applied. The
// subsequent PATCH still pins the freshly checked version to reject write races.
func validateUpdateTarget(current *unstructured.Unstructured, change core.Change, applicationID string, ignoredPaths []string) error {
	if len(change.Before) == 0 {
		return validateUpdatePreconditions(change.Identity, change.LiveUID, change.LiveResourceVersion, applicationID, string(current.GetUID()), current.GetResourceVersion(), current.GetLabels()["justcd.io/application-id"])
	}
	if err := validateUpdatePreconditions(change.Identity, change.LiveUID, current.GetResourceVersion(), applicationID, string(current.GetUID()), current.GetResourceVersion(), current.GetLabels()["justcd.io/application-id"]); err != nil {
		return err
	}
	canonical, err := render.CanonicalLive(current, change.Identity.ClusterID, applicationID, change.Identity.ClusterScoped)
	if err != nil {
		return err
	}
	actual, reviewed, err := render.ServerSideComparisonManifests(canonical.Manifest, change.Before, ignoredPaths)
	if err != nil {
		return err
	}
	if !bytes.Equal(actual, reviewed) {
		return fmt.Errorf("update target %s %s/%s changed after plan review; create a new plan", change.Identity.Kind, change.Identity.Namespace, change.Identity.Name)
	}
	return nil
}

func validateUpdatePreconditions(identity core.Identity, expectedUID, expectedResourceVersion, applicationID, actualUID, actualResourceVersion, actualOwner string) error {
	if actualUID != expectedUID || actualResourceVersion != expectedResourceVersion || actualOwner != applicationID {
		return fmt.Errorf("update target %s %s/%s changed after plan review; create a new plan", identity.Kind, identity.Namespace, identity.Name)
	}
	return nil
}

func (s *Service) deleteResource(ctx context.Context, input planInput, applicationID string, change core.Change) error {
	mapping, err := input.Mapper.Mapper.RESTMapping(groupKind(change.Identity), groupVersion(change.Identity))
	if err != nil {
		return err
	}
	client, err := clientFor(input, change.Identity)
	if err != nil {
		return err
	}
	var resourceClient dynamic.ResourceInterface
	if mapping.Scope.Name() == "namespace" {
		resourceClient = client.Dynamic.Resource(mapping.Resource).Namespace(change.Identity.Namespace)
	} else {
		resourceClient = client.Dynamic.Resource(mapping.Resource)
	}
	current, err := resourceClient.Get(ctx, change.Identity.Name, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("recheck delete target %s %s/%s: %w", change.Identity.Kind, change.Identity.Namespace, change.Identity.Name, err)
	}
	if string(current.GetUID()) != change.LiveUID || current.GetLabels()["justcd.io/application-id"] != applicationID {
		return errors.New("delete target UID or ownership changed after approval")
	}
	canonical, err := render.CanonicalLive(current, input.Cluster.ID, applicationID, change.Identity.ClusterScoped)
	if err != nil {
		return err
	}
	if canonical.Fingerprint != change.LiveFingerprint {
		return errors.New("delete target changed after approval; create a new plan")
	}
	uid := types.UID(change.LiveUID)
	// Controllers can update status while earlier resources are being deleted
	// (notably PDBs after workloads disappear). CanonicalLive excludes status and
	// server metadata, so unchanged reviewed content remains safe to delete. Use
	// the version just checked to reject any race between this GET and DELETE.
	resourceVersion := canonical.ResourceVersion
	err = resourceClient.Delete(ctx, change.Identity.Name, metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &resourceVersion}})
	if err != nil && !apierrors.IsNotFound(err) {
		return fmt.Errorf("delete failed for %s %s/%s: %w", change.Identity.Kind, change.Identity.Namespace, change.Identity.Name, err)
	}
	s.checkpoint("resource.deleted")
	return s.Store.DeleteManagedResource(ctx, applicationID, change.Identity)
}

func mergeOwnerLabel(labels map[string]string, applicationID string) map[string]string {
	if labels == nil {
		labels = map[string]string{}
	}
	labels["justcd.io/application-id"] = applicationID
	return labels
}
