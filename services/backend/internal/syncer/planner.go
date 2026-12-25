package syncer

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/gitops"
	"github.com/justlab/justcd/services/backend/internal/kube"
	"github.com/justlab/justcd/services/backend/internal/observability"
	"github.com/justlab/justcd/services/backend/internal/render"
	"github.com/justlab/justcd/services/backend/internal/store"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
)

type Service struct {
	Store         *store.Store
	EncryptionKey []byte
	Metrics       *observability.Metrics
	// Concurrency bounds simultaneous Kubernetes requests for one application.
	// Zero uses DefaultConcurrency; one restores strictly sequential execution.
	Concurrency int
	// Failure-injection tests observe these boundaries; production leaves nil.
	testCheckpoint func(string)
}

func (s *Service) checkpoint(name string) {
	if s.testCheckpoint != nil {
		s.testCheckpoint(name)
	}
}

type planStageError struct {
	stage string
	err   error
}

func (e *planStageError) Error() string      { return e.err.Error() }
func (e *planStageError) Unwrap() error      { return e.err }
func (e *planStageError) ErrorStage() string { return e.stage }

func statusIssue(stage string, err error, at time.Time) store.ApplicationStatusIssue {
	var configuration *PlanConfigurationError
	if errors.As(err, &configuration) {
		return store.ApplicationStatusIssue{Source: configuration.Source, Code: configuration.Code, Summary: configuration.Summary, Remediation: configuration.Remediation, Resource: configuration.Resource, ObservedAt: at}
	}
	var renderer *render.RendererError
	if errors.As(err, &renderer) {
		issue := store.ApplicationStatusIssue{Source: "render", Code: renderer.ErrorCode(), Summary: renderer.Error(), Remediation: "Correct the manifests or renderer dependencies reported in the renderer output, then build a fresh plan.", ObservedAt: at}
		if output := observability.RedactDiagnostic(renderer.Output()); output != "" {
			issue.Causes = []store.ApplicationStatusCause{{Reason: "renderer_output", Message: output}}
		} else {
			issue.Remediation = "Check the renderer configuration and backend logs for the command failure, correct the manifests or renderer dependencies, then build a fresh plan."
		}
		return issue
	}
	var fetch *gitops.FetchError
	if errors.As(err, &fetch) {
		return store.ApplicationStatusIssue{Source: "git", Code: fetch.ErrorCode(), Summary: fetch.Error(), Remediation: "Check the repository URL, selected revision, Git credentials, and provider availability, then build a fresh plan.", ObservedAt: at}
	}
	var conflict *OwnershipConflict
	if errors.As(err, &conflict) {
		return store.ApplicationStatusIssue{
			Source: "cluster", Code: "kubernetes.ownership_conflict",
			Summary:     "Existing Kubernetes resources require review before this application can adopt them.",
			Remediation: "Review the existing resources and explicitly adopt the intended resources, then refresh the plan.",
			Resource:    &conflict.Identity, Action: "adopt", ObservedAt: at,
		}
	}
	summary := "Application check failed. Review the plan error for details."
	switch stage {
	case "git":
		summary = "Git source could not be reached or read. Check the repository URL, credentials, and revision."
	case "cluster":
		summary = "A Kubernetes plan check failed. Review the backend logs for the underlying error."
	case "render":
		summary = "Manifests could not be rendered. Check the source configuration."
	}
	issue := store.ApplicationStatusIssue{Source: stage, Summary: summary, ObservedAt: at}
	if stage == "cluster" {
		issue.Causes = kubernetesFailureCauses(err)
		issue.Code = "kubernetes.plan_check_failed"
		issue.Remediation = "Inspect the failed resource and operation and the backend logs, correct the cause, then refresh the plan."
		var access *resourceAccessError
		if errors.As(err, &access) {
			issue.Resource = &access.identity
			issue.Action = access.action
			issue.Summary = fmt.Sprintf("Kubernetes %s failed for %s %s/%s (%s).", access.action, access.identity.Kind, access.identity.Namespace, access.identity.Name, access.identity.APIVersion)
		}
		switch {
		case strings.Contains(err.Error(), "field not declared in schema"), strings.Contains(err.Error(), "unknown field \""):
			issue.Code = "kubernetes.validation_failed"
			issue.Summary += " The resource contains a field not declared in the Kubernetes schema."
			issue.Remediation = "Check the rendered manifest for unknown or misplaced fields and correct the source configuration, then refresh the plan."
		case apierrors.IsInvalid(err), apierrors.IsBadRequest(err):
			issue.Code = "kubernetes.validation_failed"
			issue.Summary += " Kubernetes rejected the resource or request as invalid."
			issue.Remediation = "Check the resource schema, immutable fields, and admission policies against the existing resource. Correct the manifest and refresh the plan."
		case apierrors.IsConflict(err):
			issue.Code = "kubernetes.conflict"
			issue.Summary += " Kubernetes reported a resource or field ownership conflict."
			issue.Remediation = "Refresh the plan against current cluster state and review resource and field ownership."
		default:
			var agent *kube.AgentError
			if errors.As(err, &agent) {
				issue.Code = agent.ErrorCode()
				issue.Summary = "The cluster agent could not complete the Kubernetes plan check."
				issue.Remediation = "Check the target cluster agent and its access profiles, then refresh the plan."
				if agent.ErrorCode() == "cluster.agent_scope_denied" {
					issue.Summary = "The cluster agent's local profile denied the Kubernetes request."
					issue.Remediation = "Check the local agent profile's workspace, allowed namespaces, and denied namespaces. OpenShift project creation through a static workload profile requires that profile's clusterScope permission and an agent version supporting bound project requests; managed deployment profiles use their separate provisioning policy. Update the agent or its local policy, then refresh the plan."
				}
			} else if ClassifyRetryError(err).ErrorCode == "dependency.connection_failed" {
				issue.Code = "kubernetes.connection_failed"
				issue.Summary = "The Kubernetes API connection failed. Check cluster connectivity."
				issue.Remediation = "Check cluster connectivity and the Kubernetes API endpoint, then refresh the plan."
			} else if errors.Is(err, context.DeadlineExceeded) || apierrors.IsTimeout(err) || apierrors.IsServerTimeout(err) {
				issue.Code = "kubernetes.request_timeout"
				issue.Summary += " The plan check timed out."
			} else if apierrors.IsTooManyRequests(err) || apierrors.IsServiceUnavailable(err) || apierrors.IsInternalError(err) {
				issue.Code = "kubernetes.request_failed"
				issue.Summary += " Kubernetes could not complete the request."
			}
		}
	}
	if apierrors.IsForbidden(err) {
		issue.Source = "cluster"
		issue.Code = "kubernetes.permission_denied"
		issue.Summary = "The Kubernetes credential lacks permission for this resource."
		issue.Remediation = "Grant the required Kubernetes RBAC permission, or exclude the resource in application Settings if JustCD should not manage it, then refresh the plan."
		var access *resourceAccessError
		if errors.As(err, &access) {
			issue.Resource = &access.identity
			issue.Action = access.action
			target := access.identity.Kind + " " + access.identity.Name + " (" + access.identity.APIVersion + ")"
			if access.identity.Namespace != "" {
				target += " in namespace " + access.identity.Namespace
			}
			issue.Summary = "Kubernetes denied " + access.action + " access to " + target + "."
		}
	} else if apierrors.IsUnauthorized(err) {
		issue.Source = "cluster"
		issue.Code = "kubernetes.authentication_failed"
		issue.Summary = "Kubernetes rejected the configured credential."
		issue.Remediation = "Update the cluster or namespace credential, then refresh the plan."
	}
	for _, cause := range issue.Causes {
		if cause.Field != "" {
			issue.Summary += " " + cause.Field + ": " + cause.Message
		}
	}
	return issue
}

// OwnershipConflict is returned when a rendered object already exists but has
// never been claimed by this application. It contains only review metadata;
// callers must recheck the object before adopting it.
type OwnershipConflict struct {
	Identity           core.Identity `json:"identity"`
	UID                string        `json:"uid"`
	ResourceVersion    string        `json:"resourceVersion"`
	LiveFingerprint    string        `json:"liveFingerprint,omitempty"`
	Owner              string        `json:"owner,omitempty"`
	OwnerMissing       bool          `json:"ownerMissing,omitempty"`
	DesiredFingerprint string        `json:"desiredFingerprint"`
	ReviewFingerprint  string        `json:"reviewFingerprint,omitempty"`
	HasOwnerReferences bool          `json:"hasOwnerReferences"`
	DesiredManifest    []byte        `json:"-"`
}

func (e *OwnershipConflict) Error() string {
	return fmt.Sprintf("%s %s/%s exists but is not recorded as managed by this application", e.Identity.Kind, e.Identity.Namespace, e.Identity.Name)
}

type OwnershipConflicts struct {
	Items []*OwnershipConflict
}

func (e *OwnershipConflicts) Error() string {
	return fmt.Sprintf("%d rendered resources already exist but are not managed by this application", len(e.Items))
}

// Keep callers that inspect a single conflict compatible with the first item.
func (e *OwnershipConflicts) Unwrap() error {
	if len(e.Items) == 0 {
		return nil
	}
	return e.Items[0]
}

type planInput struct {
	ReadOnlyPreview    bool
	Application        store.Application
	Cluster            store.Cluster
	Bindings           []core.Binding
	NamespaceBindings  map[string]store.NamespaceBinding
	NamespaceClients   map[string]*kube.Clients
	ManagedNamespaces  map[string]bool
	ClusterScopeClient *kube.Clients
	Mapper             *kube.Clients
	IgnoreRules        []store.ApplicationIgnoreRule
	IgnoreSelectors    []core.IgnoreSelector
	Selection          core.PlanSelection
	ReviewFingerprint  string
	// Only namespaces confirmed absent and validated for reviewed creation.
	MissingNamespaces           map[string]bool
	AuthorizeNamespaceBootstrap func(context.Context) error
	// Concurrency bounds simultaneous Kubernetes requests; zero means the default.
	Concurrency int
	// ServerVersion is the Kubernetes API server's version at load time.
	ServerVersion string
	// Live keeps the raw objects read by the latest live snapshot so later
	// steps can reuse them instead of reading each object again.
	Live *liveObjects
}

func (input planInput) concurrency() int {
	if input.Concurrency <= 0 {
		return DefaultConcurrency
	}
	return min(input.Concurrency, MaxConcurrency)
}

// liveObjects is safe for concurrent reads and writes. A nil value stores
// nothing, so callers that build a planInput by hand need not set it.
type liveObjects struct {
	mu      sync.RWMutex
	objects map[string]*unstructured.Unstructured
	absent  map[string]bool
}

func newLiveObjects() *liveObjects {
	return &liveObjects{objects: map[string]*unstructured.Unstructured{}, absent: map[string]bool{}}
}

func (l *liveObjects) set(key string, object *unstructured.Unstructured) {
	if l == nil {
		return
	}
	l.mu.Lock()
	l.objects[key] = object
	delete(l.absent, key)
	l.mu.Unlock()
}

// setAbsent records that the object was read and does not exist.
func (l *liveObjects) setAbsent(key string) {
	if l == nil {
		return
	}
	l.mu.Lock()
	delete(l.objects, key)
	l.absent[key] = true
	l.mu.Unlock()
}

// forget drops what is known about an object, for example before it is
// mutated, so a later lookup cannot return its earlier state.
func (l *liveObjects) forget(key string) {
	if l == nil {
		return
	}
	l.mu.Lock()
	delete(l.objects, key)
	delete(l.absent, key)
	l.mu.Unlock()
}

// lookup reports the last observed object, whether it was observed absent,
// and whether anything is known about it at all.
func (l *liveObjects) lookup(key string) (object *unstructured.Unstructured, absent, known bool) {
	if l == nil {
		return nil, false, false
	}
	l.mu.RLock()
	defer l.mu.RUnlock()
	if object, ok := l.objects[key]; ok {
		return object, false, true
	}
	if l.absent[key] {
		return nil, true, true
	}
	return nil, false, false
}

// get returns the stored object only when it still has the expected
// resourceVersion; anything else is treated as unknown.
func (l *liveObjects) get(key, resourceVersion string) *unstructured.Unstructured {
	if l == nil || resourceVersion == "" {
		return nil
	}
	l.mu.RLock()
	defer l.mu.RUnlock()
	object := l.objects[key]
	if object == nil || object.GetResourceVersion() != resourceVersion {
		return nil
	}
	return object
}

func (s *Service) BuildPlan(ctx context.Context, applicationID, actorID string) (store.PlanRecord, error) {
	app, err := s.Store.ApplicationByID(ctx, applicationID)
	if err != nil {
		return store.PlanRecord{}, err
	}
	return s.BuildPlanWithSelection(ctx, app, actorID, core.PlanSelection{})
}

func (s *Service) BuildPlanWithSelection(ctx context.Context, app store.Application, actorID string, selection core.PlanSelection) (store.PlanRecord, error) {
	ctx, span := otel.Tracer("justcd/planner").Start(ctx, "plan.build")
	defer span.End()
	span.SetAttributes(attribute.String("application.id", app.ID))
	result, err := s.calculatePlan(ctx, app, selection)
	plan, desired := result.plan, result.desired
	if err != nil {
		observability.MarkError(span, err)
		if ctx.Err() == nil {
			var stageErr *planStageError
			issues := []store.ApplicationStatusIssue{statusIssue("check", err, time.Now().UTC())}
			if errors.As(err, &stageErr) {
				issues[0] = statusIssue(stageErr.stage, err, time.Now().UTC())
				if stageErr.stage == "git" {
					// Git failure prevents the normal plan from probing Kubernetes.
					// Check it independently so simultaneous outages remain visible.
					if _, clusterErr := s.loadPlanInput(ctx, app); clusterErr != nil && ctx.Err() == nil {
						issues = append(issues, statusIssue("cluster", clusterErr, time.Now().UTC()))
					}
				}
			}
			_ = s.Store.SetApplicationStatusIssues(ctx, app.ID, issues)
		}
		return store.PlanRecord{}, err
	}
	now := time.Now().UTC()
	record := store.PlanRecord{ID: store.NewID(), Plan: plan, Desired: desired, CreatedBy: actorID, CreatedAt: now, ExpiresAt: now.Add(15 * time.Minute), Status: "current", RecheckBasis: result.basis}
	s.checkpoint("plan.before_save")
	record, _, err = s.Store.SavePlanOrReuse(ctx, record)
	if err != nil {
		observability.MarkError(span, err)
		return store.PlanRecord{}, err
	}
	span.SetAttributes(attribute.String("plan.id", record.ID), attribute.Int("plan.change_count", len(plan.Changes)), attribute.Bool("plan.requires_approval", plan.RequiresApproval))
	s.checkpoint("plan.saved")
	if _, err := s.Store.DB.ExecContext(ctx, `UPDATE applications SET health=$2,status_issues='[]'::jsonb,last_checked_at=NOW(),updated_at=NOW() WHERE id=$1`, app.ID, healthForPlan(plan)); err != nil {
		observability.MarkError(span, err)
		return store.PlanRecord{}, err
	}
	return record, nil
}

func (s *Service) BuildDecommissionPlan(ctx context.Context, app store.Application, actorID string) (store.PlanRecord, error) {
	// Re-read live state before reusing a plan. A current, unexpired deletion
	// plan may still be stale after a partial operation or controller update.
	// SavePlanOrReuse only reuses a snapshot with the same freshly computed digest.
	plans, err := s.Store.ListPlans(ctx, app.ID, 1)
	if err != nil {
		return store.PlanRecord{}, err
	}
	keepNamespaces := len(plans) > 0 && plans[0].Plan.Decommission && plans[0].Plan.Selection.KeepNamespaces
	plan, err := s.calculateDecommissionPlan(ctx, app, keepNamespaces)
	if err != nil {
		return store.PlanRecord{}, err
	}
	now := time.Now().UTC()
	record := store.PlanRecord{ID: store.NewID(), Plan: plan, Desired: []core.Resource{}, CreatedBy: actorID, CreatedAt: now, ExpiresAt: now.Add(15 * time.Minute), Status: "current"}
	latestID := ""
	if len(plans) > 0 {
		latestID = plans[0].ID
	}
	record.ExpectedLatestPlanID = &latestID
	record, _, err = s.Store.SavePlanOrReuse(ctx, record)
	if err != nil {
		return store.PlanRecord{}, err
	}
	return record, nil
}

func (s *Service) CalculateDecommissionPlan(ctx context.Context, app store.Application) (core.Plan, error) {
	return s.calculateDecommissionPlan(ctx, app, false)
}

func (s *Service) calculateDecommissionPlan(ctx context.Context, app store.Application, keepNamespaces bool) (core.Plan, error) {
	input, err := s.loadPlanInput(ctx, app)
	if err != nil {
		return core.Plan{}, err
	}
	live, _, err := s.liveSnapshot(ctx, input, nil)
	if err != nil {
		return core.Plan{}, err
	}
	revision := app.LastSyncedRevision
	if revision == "" {
		revision = "decommission"
	}
	plan, err := core.BuildPlan(app.ID, revision, input.Bindings, nil, live)
	if err != nil {
		return core.Plan{}, err
	}
	plan.Decommission = true
	selectDecommissionNamespaces(&plan, keepNamespaces)
	policy, err := s.Store.EffectiveApprovalPolicy(ctx, app)
	if err != nil {
		return core.Plan{}, err
	}
	setApprovalRule(&plan, "deletion", policy.Deletion, app.OwnerIDs)
	setReviewReasons(&plan, app, false)
	if err := s.evaluateGuardrails(ctx, app, &plan, nil); err != nil {
		return core.Plan{}, err
	}
	if err := core.RefreshDigest(&plan); err != nil {
		return core.Plan{}, err
	}
	return plan, nil
}

func (s *Service) RecheckPlan(ctx context.Context, app store.Application, record store.PlanRecord) (core.Plan, error) {
	plan, _, err := s.recheck(ctx, app, record)
	return plan, err
}

// recheck recalculates a stored plan for comparison with its digest and also
// returns the live objects it observed, when it observed them all. It uses
// the fast recheck when the plan's inputs are provably unchanged.
func (s *Service) recheck(ctx context.Context, app store.Application, record store.PlanRecord) (core.Plan, *liveObjects, error) {
	fastCtx, span := otel.Tracer("justcd/syncer").Start(ctx, "sync."+stageRecheckFast)
	started := time.Now()
	plan, live, err := s.fastRecheck(fastCtx, app, record)
	if err == nil {
		err = preserveReviewSchema(&plan, record.Plan)
	}
	if err == nil {
		span.End()
		s.Metrics.RecordSyncStage(stageRecheckFast, time.Since(started))
		return plan, live, nil
	}
	reason := "error"
	var full errFullRecheck
	if errors.As(err, &full) {
		reason = full.reason
	}
	span.SetAttributes(attribute.String("recheck.full_reason", reason))
	span.End()
	if ctx.Err() != nil {
		return core.Plan{}, nil, ctx.Err()
	}
	plan, live, err = s.recalculatePlanLive(ctx, app, record)
	if err == nil {
		err = preserveReviewSchema(&plan, record.Plan)
	}
	return plan, live, err
}

func preserveReviewSchema(fresh *core.Plan, stored core.Plan) error {
	// Older plans did not record reasons. Their existing security fields remain
	// fully compared; adding explanatory metadata alone must not invalidate them.
	if len(stored.ApprovalReasons) == 0 {
		fresh.ApprovalReasons = nil
	}
	return core.RefreshDigest(fresh)
}

func (s *Service) recalculatePlanLive(ctx context.Context, app store.Application, record store.PlanRecord) (core.Plan, *liveObjects, error) {
	if record.Plan.Rollback != nil {
		plan, _, err := s.CalculateRollbackPlan(ctx, app, *record.Plan.Rollback)
		return plan, nil, err
	}
	if record.Plan.Decommission {
		if !app.Decommissioning {
			return core.Plan{}, nil, errors.New("decommission plan was cancelled")
		}
		plan, err := s.calculateDecommissionPlan(ctx, app, record.Plan.Selection.KeepNamespaces)
		return plan, nil, err
	}
	if app.Decommissioning {
		return core.Plan{}, nil, errors.New("application is being decommissioned; cancel deletion before normal sync")
	}
	result, err := s.calculatePlan(ctx, app, record.Plan.Selection)
	return result.plan, result.live, err
}

func (s *Service) RefreshPlan(ctx context.Context, app store.Application, actorID string, record store.PlanRecord) (store.PlanRecord, error) {
	if record.Plan.Rollback != nil {
		return s.buildRollbackRecord(ctx, app, actorID, *record.Plan.Rollback)
	}
	if record.Plan.Decommission {
		if !app.Decommissioning {
			return store.PlanRecord{}, errors.New("decommission plan was cancelled")
		}
		return s.BuildDecommissionPlan(ctx, app, actorID)
	}
	return s.BuildPlanWithSelection(ctx, app, actorID, record.Plan.Selection)
}

func (s *Service) CalculatePlan(ctx context.Context, app store.Application) (core.Plan, []core.Resource, error) {
	return s.CalculatePlanWithSelection(ctx, app, core.PlanSelection{})
}

func (s *Service) CalculatePlanWithSelection(ctx context.Context, app store.Application, selection core.PlanSelection) (core.Plan, []core.Resource, error) {
	result, err := s.calculatePlan(ctx, app, selection)
	return result.plan, result.desired, err
}

// planResult is a calculated plan with what is needed to recheck it cheaply.
type planResult struct {
	plan    core.Plan
	desired []core.Resource
	// basis digests the plan's Git, render and live-state inputs; empty when
	// they could not all be recorded.
	basis string
	// live holds the objects observed while planning.
	live *liveObjects
}

func (s *Service) calculatePlan(ctx context.Context, app store.Application, selection core.PlanSelection) (planResult, error) {
	plan, desired, input, err := s.calculatePlanInput(ctx, app, selection, false)
	if err != nil {
		return planResult{}, err
	}
	managed, err := s.Store.ManagedResources(ctx, app.ID)
	if err != nil {
		return planResult{}, err
	}
	basis, _ := recheckBasis(input, plan.Revision, managed, desired)
	return planResult{plan: plan, desired: desired, basis: basis, live: input.Live}, nil
}

// PreviewPlan never supersedes a reviewed plan or bootstraps a project.
func (s *Service) PreviewPlan(ctx context.Context, app store.Application) (store.PlanRecord, error) {
	plan, desired, _, err := s.calculatePlanInput(ctx, app, core.PlanSelection{}, true)
	now := time.Now().UTC()
	return store.PlanRecord{ID: store.NewID(), Plan: plan, Desired: desired, Status: "preview", CreatedAt: now, ExpiresAt: now}, err
}

func (s *Service) calculatePlanInput(ctx context.Context, app store.Application, selection core.PlanSelection, preview bool) (core.Plan, []core.Resource, planInput, error) {
	ctx, span := otel.Tracer("justcd/planner").Start(ctx, "plan.calculate")
	defer span.End()
	span.SetAttributes(attribute.String("application.id", app.ID), attribute.String("renderer", app.Renderer))
	if app.ConfigurationMissing {
		return core.Plan{}, nil, planInput{}, &PlanConfigurationError{Source: "git", Code: "application.definition_missing", Summary: "Application definition is missing from Git.", Remediation: "Restore the application's justcd.yaml definition on the tracked branch and run discovery before planning."}
	}
	if app.Decommissioning {
		return core.Plan{}, nil, planInput{}, errors.New("application is being decommissioned; cancel deletion before normal sync")
	}
	rules, err := s.Store.IgnoreRules(ctx, app.ID)
	if err != nil {
		return core.Plan{}, nil, planInput{}, err
	}
	selectors, err := s.Store.IgnoreSelectors(ctx, app.ID)
	if err != nil {
		return core.Plan{}, nil, planInput{}, err
	}
	selection = normalizeSelection(selection)
	source, err := s.Store.GitSourceForWorkspace(ctx, app.SourceID, app.WorkspaceID)
	if err != nil {
		return core.Plan{}, nil, planInput{}, &planStageError{stage: "git", err: errors.New("application Git source is unavailable")}
	}
	fetchCtx, fetchDone := s.beginStage(ctx, stageGitFetch)
	checkout, err := gitops.Fetch(fetchCtx, s.Store, s.EncryptionKey, source, app.Revision)
	fetchDone()
	if err != nil {
		return core.Plan{}, nil, planInput{}, &planStageError{stage: "git", err: err}
	}
	defer checkout.Close()
	input, err := s.loadPlanInput(ctx, app)
	if err != nil {
		return core.Plan{}, nil, planInput{}, &planStageError{stage: "cluster", err: err}
	}
	input.ReadOnlyPreview = preview
	input.IgnoreRules = rules
	input.IgnoreSelectors = selectors
	input.Selection = selection
	renderOptions := planRenderOptions(app, input, rules, selectors)
	renderOptions.RepositoryRoot = checkout.Root
	input.ReviewFingerprint, err = adoptionReviewFingerprint(source, app.Revision, checkout.Commit, renderOptions)
	if err != nil {
		return core.Plan{}, nil, planInput{}, err
	}
	if rendererUsesHelm(app) {
		renderOptions.RegistryCredentials, err = s.registryCredentials(ctx, app.WorkspaceID)
		if err != nil {
			return core.Plan{}, nil, planInput{}, &planStageError{stage: "render", err: err}
		}
	}
	renderCtx, renderDone := s.beginStage(ctx, stageRender)
	desired, err := s.renderPlanResources(renderCtx, renderOptions, input.ReviewFingerprint)
	renderDone()
	if err != nil {
		observability.MarkError(span, err)
		return core.Plan{}, nil, planInput{}, &planStageError{stage: "render", err: err}
	}
	for _, resource := range desired {
		if app.BranchTest != nil && app.BranchTest.Mode == "isolated" && resource.Identity.ClusterScoped {
			return core.Plan{}, nil, planInput{}, errors.New("isolated branch previews cannot manage cluster-scoped resources; remove them from the preview overlay")
		}
		if resource.Identity.ClusterScoped && input.ClusterScopeClient == nil {
			return core.Plan{}, nil, planInput{}, clusterScopeRequired(&resource.Identity)
		}
	}
	// Validate prerequisites before workload reads: a credential may not have
	// workload access until the namespace exists. OpenShift project requests
	// bootstrap requester access; ordinary Kubernetes creation stays dry-run.
	input.AuthorizeNamespaceBootstrap = func(ctx context.Context) error {
		if preview {
			return errors.New("read-only preview cannot bootstrap an OpenShift project; check again after the operation finishes")
		}
		_, _, err := s.Store.ReviewByPreviewApplication(ctx, app.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		// Preserve the owner-controlled PR policy on manual plan refreshes too.
		return s.BootstrapRepositoryPRNamespaces(ctx, app.ID)
	}
	prerequisites := core.Plan{}
	if err := addNamespaceCreations(ctx, input, &prerequisites, desired); err != nil {
		return core.Plan{}, nil, planInput{}, &planStageError{stage: "cluster", err: err}
	}
	input.MissingNamespaces = make(map[string]bool, len(prerequisites.NamespaceCreations))
	for _, namespace := range prerequisites.NamespaceCreations {
		input.MissingNamespaces[namespace.Name] = true
	}
	managed, err := s.Store.ManagedResources(ctx, app.ID)
	if err != nil {
		return core.Plan{}, nil, planInput{}, err
	}
	snapshotCtx, finishSnapshot := s.beginStage(ctx, stageLiveSnapshot)
	live, changedIgnoredFields, err := s.snapshotManagedResources(snapshotCtx, input, desired, managed)
	finishSnapshot()
	if err != nil {
		return core.Plan{}, nil, planInput{}, &planStageError{stage: "cluster", err: err}
	}
	plan, err := core.BuildPlan(app.ID, checkout.Commit, input.Bindings, desired, live)
	if err != nil {
		observability.MarkError(span, err)
		return core.Plan{}, nil, planInput{}, err
	}
	previousByKey := make(map[string][]byte, len(managed))
	for _, resource := range managed {
		previousByKey[resource.Identity.Key()] = resource.Manifest
	}
	for index := range plan.Changes {
		c := &plan.Changes[index]
		if len(ignoredPathsFor(input, c.Identity)) == 0 {
			c.Origin = changeOrigin(*c, previousByKey[c.Identity.Key()])
		}
		if plan.Changes[index].Kind == core.Update {
			plan.Changes[index].Before, plan.Changes[index].After, err = render.ComparisonManifests(plan.Changes[index].Before, plan.Changes[index].After, previousByKey[plan.Changes[index].Identity.Key()])
			if err != nil {
				return core.Plan{}, nil, planInput{}, err
			}
		}
		for _, path := range persistentPathsFor(input, plan.Changes[index].Identity) {
			if len(plan.Changes[index].Before) > 0 {
				plan.Changes[index].Before, err = render.RemoveJSONPointer(plan.Changes[index].Before, path)
				if err != nil {
					return core.Plan{}, nil, planInput{}, err
				}
			}
			if len(plan.Changes[index].After) > 0 {
				plan.Changes[index].After, err = render.RemoveJSONPointer(plan.Changes[index].After, path)
				if err != nil {
					return core.Plan{}, nil, planInput{}, err
				}
			}
		}
		plan.Changes[index].ChangedPaths, err = render.ChangedJSONPointers(plan.Changes[index].Before, plan.Changes[index].After)
		if err != nil {
			return core.Plan{}, nil, planInput{}, err
		}
	}
	plan.Selection = selection
	plan.IgnoreRulesDigest = ignoreRulesDigest(rules, selectors)
	plan.Ignored = append(plan.Ignored, applyResourceExclusions(&plan, rules, selection)...)
	ignoredKeys := make([]string, 0, len(changedIgnoredFields))
	for key := range changedIgnoredFields {
		ignoredKeys = append(ignoredKeys, key)
	}
	sort.Strings(ignoredKeys)
	for _, key := range ignoredKeys {
		paths := changedIgnoredFields[key]
		if len(paths) == 0 {
			continue
		}
		identity := identityForKey(desired, key)
		var changeIndex = -1
		for index := range plan.Changes {
			if plan.Changes[index].Identity.Key() == key {
				changeIndex = index
				break
			}
		}
		if changeIndex >= 0 {
			activeChange := &plan.Changes[changeIndex]
			ignoredBefore := append(json.RawMessage(nil), activeChange.Before...)
			ignoredAfter := append(json.RawMessage(nil), activeChange.After...)
			for _, path := range paths {
				if len(activeChange.Before) > 0 {
					activeChange.Before, err = render.RemoveJSONPointer(activeChange.Before, path)
					if err != nil {
						return core.Plan{}, nil, planInput{}, err
					}
				}
				if len(activeChange.After) > 0 {
					activeChange.After, err = render.RemoveJSONPointer(activeChange.After, path)
					if err != nil {
						return core.Plan{}, nil, planInput{}, err
					}
				}
			}
			activeChange.ChangedPaths, err = render.ChangedJSONPointers(activeChange.Before, activeChange.After)
			if err != nil {
				return core.Plan{}, nil, planInput{}, err
			}
			plan.Ignored = append(plan.Ignored, core.Change{Kind: core.Update, Identity: activeChange.Identity, Before: ignoredBefore, After: ignoredAfter, ChangedPaths: paths, IgnoredPaths: paths, IgnoreReason: "Fields are excluded from this plan's selection"})
			continue
		}
		var after json.RawMessage
		for _, resource := range desired {
			if resource.Identity.Key() == key {
				after = resource.Manifest
				identity = resource.Identity
				break
			}
		}
		var before json.RawMessage
		for _, resource := range live {
			if resource.Identity.Key() == key {
				before = resource.Manifest
				identity = resource.Identity
				break
			}
		}
		for _, path := range persistentPathsFor(input, identity) {
			if len(before) > 0 {
				before, err = render.RemoveJSONPointer(before, path)
				if err != nil {
					return core.Plan{}, nil, planInput{}, err
				}
			}
			if len(after) > 0 {
				after, err = render.RemoveJSONPointer(after, path)
				if err != nil {
					return core.Plan{}, nil, planInput{}, err
				}
			}
		}
		plan.Ignored = append(plan.Ignored, core.Change{Kind: core.Update, Identity: identity, Before: before, After: after, ChangedPaths: paths, IgnoredPaths: paths, IgnoreReason: "Fields are excluded by this plan's selection"})
	}
	for index := range plan.Changes {
		paths := ignoredPathsFor(input, plan.Changes[index].Identity)
		for _, path := range paths {
			for desiredIndex := range desired {
				if desired[desiredIndex].Identity.Key() == plan.Changes[index].Identity.Key() {
					clean, removeErr := render.RemoveJSONPointer(desired[desiredIndex].Manifest, path)
					if removeErr != nil {
						return core.Plan{}, nil, planInput{}, removeErr
					}
					desired[desiredIndex].Manifest = clean
				}
			}
		}
	}
	if err := s.reconcileUpdatePlan(ctx, input, &plan, desired, live); err != nil {
		return core.Plan{}, nil, planInput{}, &planStageError{stage: "cluster", err: err}
	}
	plan.NamespaceCreations = prerequisites.NamespaceCreations
	plan.Changes = append(plan.Changes, prerequisites.Changes...)
	policy, err := s.Store.EffectiveApprovalPolicy(ctx, app)
	if err != nil {
		return core.Plan{}, nil, planInput{}, err
	}
	setSyncApprovalPolicy(&plan, app, policy)
	if err := s.evaluateGuardrails(ctx, app, &plan, desired); err != nil {
		return core.Plan{}, nil, planInput{}, err
	}
	if err := core.RefreshDigest(&plan); err != nil {
		return core.Plan{}, nil, planInput{}, err
	}
	return plan, desired, input, nil
}

// planRenderOptions returns the renderer configuration for an application,
// without the checkout root.
func planRenderOptions(app store.Application, input planInput, rules []store.ApplicationIgnoreRule, selectors []core.IgnoreSelector) render.Options {
	namespaceBindings := make([]core.Binding, 0, len(input.Bindings))
	for _, binding := range input.Bindings {
		if !binding.ClusterScope {
			namespaceBindings = append(namespaceBindings, binding)
		}
	}
	ignoredResources := make([]core.Identity, 0, len(rules))
	for _, rule := range rules {
		if rule.Path == "" {
			ignoredResources = append(ignoredResources, rule.Identity)
		}
	}
	return render.Options{ManifestPath: app.ManifestPath, TargetManifestPath: app.TargetManifestPath, NamespaceManifestPaths: app.NamespaceManifestPaths, Renderer: app.Renderer, KustomizeHelmEnabled: app.KustomizeHelmEnabled, KustomizeNamespaceOverride: app.KustomizeNamespaceOverride, HelmReleaseName: app.HelmReleaseName, HelmChart: app.HelmChart, HelmValuesFiles: app.HelmValuesFiles, HelmValuesYAML: app.HelmValuesYAML, TargetHelmValuesFiles: app.TargetHelmValuesFiles, TargetHelmValuesYAML: app.TargetHelmValuesYAML, NamespaceHelmValues: app.NamespaceHelmValues, ApplicationID: app.ID, ClusterID: app.ClusterID, Namespaces: namespaceBindings, Mapper: input.Mapper.Mapper, IgnoredResources: ignoredResources, IgnoredSelectors: selectors}
}

func setSyncApprovalPolicy(plan *core.Plan, app store.Application, policy store.ApprovalPolicy) {
	kind := "sync"
	rule := policy.Sync
	hasDeletes, hasClusterScoped, hasTakeover, hasRecreation := false, false, false, false
	for _, change := range plan.Changes {
		if change.RecreationRequired {
			hasRecreation = true
		}
		if change.Kind == core.Delete || change.Recreation != nil {
			hasDeletes = true
		}
		if change.Identity.ClusterScoped {
			hasClusterScoped = true
		}
		if change.Takeover {
			hasTakeover = true
		}
	}
	if hasDeletes {
		kind, rule = "deletion", policy.Deletion
	} else if hasClusterScoped && rule.RequiredApprovals == 0 {
		// Cluster-scoped changes keep the existing explicit owner approval
		// safeguard even when ordinary sync approvals are disabled.
		rule = store.ApprovalRule{RequiredApprovals: 1, ApproverRoles: []string{"owner"}, ApproverUserIDs: []string{}, ApplicationOwners: rule.ApplicationOwners, RequiredOwnerApprovals: rule.RequiredOwnerApprovals}
	}
	if hasTakeover {
		count := max(1, rule.RequiredApprovals)
		kind, rule = "takeover", store.ApprovalRule{RequiredApprovals: count, ApproverRoles: []string{"owner"}, ApproverUserIDs: []string{}, ApplicationOwners: rule.ApplicationOwners, RequiredOwnerApprovals: rule.RequiredOwnerApprovals}
	}
	if app.SyncPolicy == "auto" {
		if hasDeletes {
			kind, rule = "deletion", policy.Deletion
			rule.RequiredApprovals = max(1, rule.RequiredApprovals)
			if len(rule.ApproverRoles) == 0 && len(rule.ApproverUserIDs) == 0 {
				rule.ApproverRoles = []string{"owner"}
			}
		} else {
			kind, rule = "sync", store.ApprovalRule{}
		}
	}
	if hasRecreation {
		kind, rule = "recreation", store.ApprovalRule{RequiredApprovals: max(1, rule.RequiredApprovals, policy.Sync.RequiredApprovals, policy.Deletion.RequiredApprovals), ApproverRoles: []string{"owner"}, ApproverUserIDs: []string{},
			ApplicationOwners: policy.Sync.IncludesOwners() || policy.Deletion.IncludesOwners(), RequiredOwnerApprovals: max(policy.Sync.RequiredOwnerApprovals, policy.Deletion.RequiredOwnerApprovals)}
	}
	setApprovalRule(plan, kind, rule, app.OwnerIDs)
	setReviewReasons(plan, app, hasClusterScoped && policy.Sync.RequiredApprovals == 0 && !hasDeletes)
}

func setApprovalRule(plan *core.Plan, kind string, rule store.ApprovalRule, owners []string) {
	plan.ApprovalKind = kind
	plan.RequiredApprovals = 0
	plan.ApproverRoles = append([]string{}, rule.ApproverRoles...)
	plan.ApproverUserIDs = append([]string{}, rule.ApproverUserIDs...)
	plan.OwnerApproval = nil
	if len(plan.Changes) > 0 {
		plan.RequiredApprovals = rule.RequiredApprovals
	}
	plan.RequiresApproval = plan.RequiredApprovals > 0
	if plan.RequiredApprovals > 0 && rule.IncludesOwners() {
		plan.OwnerApproval = ownerApprovalRule(rule, plan.RequiredApprovals, owners)
	}
}

// ownerApprovalRule snapshots the application owners for a plan. When the
// application has too few owners for the rule, workspace owners stand in so
// the plan never becomes impossible to approve; the plan says so.
func ownerApprovalRule(rule store.ApprovalRule, required int, owners []string) *core.OwnerApproval {
	out := &core.OwnerApproval{ApproverIDs: append([]string{}, owners...), Required: min(rule.RequiredOwnerApprovals, required)}
	onlyOwners := len(rule.ApproverRoles) == 0 && len(rule.ApproverUserIDs) == 0
	if len(owners) < out.Required || (onlyOwners && len(owners) < required) {
		out.Fallback = true
	}
	return out
}

func normalizeSelection(selection core.PlanSelection) core.PlanSelection {
	sort.Slice(selection.Recreations, func(i, j int) bool {
		return selection.Recreations[i].Identity.Key() < selection.Recreations[j].Identity.Key()
	})
	sort.Slice(selection.Resources, func(i, j int) bool { return selection.Resources[i].Key() < selection.Resources[j].Key() })
	resources := selection.Resources[:0]
	for _, identity := range selection.Resources {
		if len(resources) == 0 || resources[len(resources)-1].Key() != identity.Key() {
			resources = append(resources, identity)
		}
	}
	selection.Resources = resources
	sort.Slice(selection.Fields, func(i, j int) bool {
		a, b := selection.Fields[i].Identity.Key()+"\x00"+selection.Fields[i].Path, selection.Fields[j].Identity.Key()+"\x00"+selection.Fields[j].Path
		return a < b
	})
	fields := selection.Fields[:0]
	for _, field := range selection.Fields {
		if len(fields) == 0 || fields[len(fields)-1].Identity.Key()+"\x00"+fields[len(fields)-1].Path != field.Identity.Key()+"\x00"+field.Path {
			fields = append(fields, field)
		}
	}
	selection.Fields = fields
	return selection
}

func ignoreRulesDigest(rules []store.ApplicationIgnoreRule, selectors []core.IgnoreSelector) string {
	canonical := make([]core.IgnoreRule, 0, len(rules))
	for _, rule := range rules {
		canonical = append(canonical, rule.IgnoreRule)
	}
	sort.Slice(canonical, func(i, j int) bool {
		a, b := canonical[i].Identity.Key()+"\x00"+canonical[i].Path+"\x00"+canonical[i].ID, canonical[j].Identity.Key()+"\x00"+canonical[j].Path+"\x00"+canonical[j].ID
		return a < b
	})
	encoded, _ := json.Marshal(struct {
		Rules     []core.IgnoreRule     `json:"rules"`
		Selectors []core.IgnoreSelector `json:"selectors"`
	}{canonical, selectors})
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

func applyResourceExclusions(plan *core.Plan, rules []store.ApplicationIgnoreRule, selection core.PlanSelection) []core.Change {
	selected := map[string]bool{}
	for _, identity := range selection.Resources {
		selected[identity.Key()] = true
	}
	ruleByIdentity := map[string]string{}
	for _, rule := range rules {
		if rule.Path == "" {
			ruleByIdentity[rule.Identity.Key()] = rule.Reason
		}
	}
	active := plan.Changes[:0]
	ignored := make([]core.Change, 0)
	for _, change := range plan.Changes {
		reason, ruleIgnored := ruleByIdentity[change.Identity.Key()]
		if ruleIgnored || selected[change.Identity.Key()] {
			if !ruleIgnored {
				reason = "Excluded from this plan's selection"
			}
			change.IgnoreReason = reason
			ignored = append(ignored, change)
			continue
		}
		active = append(active, change)
	}
	plan.Changes = active
	sort.Slice(ignored, func(i, j int) bool { return ignored[i].Identity.Key() < ignored[j].Identity.Key() })
	return ignored
}

func identityForKey(resources []core.Resource, key string) core.Identity {
	for _, resource := range resources {
		if resource.Identity.Key() == key {
			return resource.Identity
		}
	}
	return core.Identity{}
}

func ignoredPathsFor(input planInput, identity core.Identity) []string {
	if resourceExcluded(input, identity) {
		return nil
	}
	seen := map[string]bool{}
	paths := make([]string, 0)
	for _, rule := range input.IgnoreRules {
		if rule.Identity.Key() == identity.Key() && rule.Path != "" && !seen[rule.Path] {
			seen[rule.Path] = true
			paths = append(paths, rule.Path)
		}
	}
	for _, field := range input.Selection.Fields {
		if field.Identity.Key() == identity.Key() && !seen[field.Path] {
			seen[field.Path] = true
			paths = append(paths, field.Path)
		}
	}
	sort.Strings(paths)
	return paths
}

func persistentPathsFor(input planInput, identity core.Identity) []string {
	paths := make([]string, 0)
	for _, rule := range input.IgnoreRules {
		if rule.Identity.Key() == identity.Key() && rule.Path != "" {
			paths = append(paths, rule.Path)
		}
	}
	sort.Strings(paths)
	return paths
}

func selectedPathsFor(input planInput, identity core.Identity) []string {
	paths := make([]string, 0)
	for _, field := range input.Selection.Fields {
		if field.Identity.Key() == identity.Key() {
			paths = append(paths, field.Path)
		}
	}
	sort.Strings(paths)
	return paths
}

func resourceExcluded(input planInput, identity core.Identity) bool {
	if persistentResourceExcluded(input.IgnoreRules, identity) {
		return true
	}
	for _, selected := range input.Selection.Resources {
		if selected.Key() == identity.Key() {
			return true
		}
	}
	return false
}

func persistentResourceExcluded(rules []store.ApplicationIgnoreRule, identity core.Identity) bool {
	for _, rule := range rules {
		if rule.Identity.Key() == identity.Key() && rule.Path == "" {
			return true
		}
	}
	return false
}

func shouldTrackManagedResource(input planInput, resource store.ManagedResource) bool {
	return !persistentResourceExcluded(input.IgnoreRules, resource.Identity) && !selectorMatchesManifest(input.IgnoreSelectors, resource.Identity, resource.Manifest)
}

func selectorMatchesManifest(selectors []core.IgnoreSelector, identity core.Identity, manifest []byte) bool {
	var object struct {
		Metadata struct {
			Labels map[string]string `json:"labels"`
		} `json:"metadata"`
	}
	_ = json.Unmarshal(manifest, &object)
	for _, selector := range selectors {
		if selector.Matches(identity, object.Metadata.Labels) {
			return true
		}
	}
	return false
}

func (s *Service) ValidateIgnoreRule(ctx context.Context, app store.Application, identity core.Identity, path string) error {
	if identity.ClusterID == "" {
		identity.ClusterID = app.ClusterID
	}
	identity.ClusterScoped = identity.Namespace == ""
	if identity.ClusterID != app.ClusterID || identity.APIVersion == "" || identity.Kind == "" || identity.Name == "" {
		return errors.New("ignore rule must identify an exact resource in this application's cluster")
	}
	if identity.ClusterScoped {
		if app.ClusterID == "" {
			return errors.New("application cluster is unavailable")
		}
	} else {
		bound := false
		for _, binding := range app.Namespaces {
			if binding.Namespace == identity.Namespace {
				bound = true
				break
			}
		}
		if !bound {
			return errors.New("ignore rule namespace is not bound to this application")
		}
	}
	if path != "" {
		if _, err := render.ParseJSONPointer(path); err != nil {
			return err
		}
	}
	// Whole-resource exclusions must be installable before a plan exists: the
	// Kubernetes identity may be undiscoverable or unreadable by design.
	if path == "" {
		return nil
	}
	_, desired, err := s.CalculatePlan(ctx, app)
	if err != nil {
		return err
	}
	var desiredManifest []byte
	known := false
	for _, resource := range desired {
		if resource.Identity.Key() == identity.Key() {
			desiredManifest = resource.Manifest
			known = true
			break
		}
	}
	managed, err := s.Store.ManagedResources(ctx, app.ID)
	if err != nil {
		return err
	}
	var tracked *store.ManagedResource
	for index := range managed {
		managed[index].Identity.ClusterScoped = managed[index].Identity.Namespace == ""
		if managed[index].Identity.Key() == identity.Key() {
			tracked = &managed[index]
			known = true
			break
		}
	}
	if !known {
		return errors.New("ignore rule must target a resource rendered by this application or already tracked on the cluster")
	}
	if path == "" {
		return nil
	}
	previous := []byte(nil)
	if tracked != nil {
		previous = tracked.Manifest
	}
	if !render.JSONPointerExists(desiredManifest, path) && !render.JSONPointerExists(previous, path) {
		return errors.New("field path must exist in the desired or previously managed resource")
	}
	if tracked == nil {
		return nil
	}
	input, err := s.loadPlanInput(ctx, app)
	if err != nil {
		return err
	}
	mapping, err := input.Mapper.Mapper.RESTMapping(groupKind(identity), groupVersion(identity))
	if err != nil {
		return err
	}
	client, err := clientFor(input, identity)
	if err != nil {
		return err
	}
	var resourceInterface dynamic.ResourceInterface
	if mapping.Scope.Name() == "namespace" {
		resourceInterface = client.Dynamic.Resource(mapping.Resource).Namespace(identity.Namespace)
	} else {
		resourceInterface = client.Dynamic.Resource(mapping.Resource)
	}
	object, err := resourceInterface.Get(ctx, identity.Name, v1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("cannot verify field ownership: %w", err)
	}
	if object.GetLabels()["justcd.io/application-id"] != app.ID || string(object.GetUID()) != tracked.UID {
		return errors.New("resource ownership changed; refusing to configure an ignore rule")
	}
	if !render.HasOtherManagerFieldOwnership(object, app.ID, path) {
		return fmt.Errorf("cannot ignore %s: the field is owned only by JustCD; transfer ownership to another Kubernetes field manager first", path)
	}
	return nil
}

func healthForPlan(plan core.Plan) string {
	// Resource deletions are sync changes. Application deletion status is set
	// separately when a decommission plan is saved.
	if len(plan.Changes) > 0 {
		return "out_of_sync"
	}
	return "synced"
}

func (s *Service) loadPlanInput(ctx context.Context, app store.Application) (planInput, error) {
	canUseCluster, err := s.Store.WorkspaceCanUseCluster(ctx, app.WorkspaceID, app.ClusterID)
	if err != nil || !canUseCluster {
		return planInput{}, &PlanConfigurationError{Source: "cluster", Code: "kubernetes.cluster_unavailable", Summary: "Application cluster is no longer available to this workspace.", Remediation: "Restore this workspace's access to the target cluster or select an accessible cluster in the application definition."}
	}
	cluster, err := s.Store.ClusterByID(ctx, app.ClusterID)
	if err != nil {
		return planInput{}, errors.New("application cluster is unavailable")
	}
	input := planInput{Application: app, Cluster: cluster, NamespaceBindings: map[string]store.NamespaceBinding{}, NamespaceClients: map[string]*kube.Clients{}, ManagedNamespaces: map[string]bool{}, Concurrency: s.concurrency(), Live: newLiveObjects()}
	if len(app.Namespaces) == 0 {
		return planInput{}, &PlanConfigurationError{Source: "cluster", Code: "kubernetes.namespace_binding_missing", Summary: "Application has no namespace bindings.", Remediation: "Bind the application's destination namespace to this workspace, then build a fresh plan."}
	}
	workspaceCredentialID, err := s.Store.WorkspaceClusterCredential(ctx, app.WorkspaceID, app.ClusterID)
	if err != nil {
		return planInput{}, fmt.Errorf("load workspace cluster credential: %w", err)
	}
	for _, binding := range app.Namespaces {
		stored, err := s.Store.NamespaceBinding(ctx, app.WorkspaceID, app.ClusterID, binding.Namespace)
		if err != nil {
			return planInput{}, &PlanConfigurationError{Source: "cluster", Code: "kubernetes.namespace_binding_missing", Summary: fmt.Sprintf("Namespace %q is no longer bound to this workspace.", binding.Namespace), Remediation: "Restore the workspace namespace binding, then build a fresh plan."}
		}
		credentialID := stored.CredentialID
		if credentialID == nil {
			credentialID = workspaceCredentialID
		}
		if credentialID == nil {
			credentialID = cluster.DefaultCredentialID
		}
		if kube.AgentEnabled(ctx, s.Store, cluster.ID) {
			a, err := s.Store.ClusterAgent(ctx, cluster.ID)
			if err != nil {
				return planInput{}, err
			}
			ref := "agent:" + a.DefaultProfile
			credentialID = &ref
		}
		if credentialID == nil {
			return planInput{}, &PlanConfigurationError{Source: "cluster", Code: "kubernetes.namespace_credential_missing", Summary: fmt.Sprintf("Namespace %q has no Kubernetes credential.", binding.Namespace), Remediation: "Configure a Kubernetes credential on the namespace binding, or a default credential for the workspace and cluster, then build a fresh plan."}
		}
		provisioned, provisionErr := kube.EnsureApplicationNamespace(ctx, s.Store, s.EncryptionKey, app, stored.Namespace)
		if provisionErr != nil {
			return planInput{}, fmt.Errorf("namespace environment %q: %w", stored.Namespace, provisionErr)
		}
		input.ManagedNamespaces[stored.Namespace] = provisioned
		input.Bindings = append(input.Bindings, core.Binding{ClusterID: cluster.ID, Namespace: stored.Namespace, CredentialRef: *credentialID})
		client, err := kube.ForWorkspaceBinding(ctx, s.Store, s.EncryptionKey, cluster, credentialID, false, app.WorkspaceID, stored.Namespace)
		if err != nil {
			return planInput{}, err
		}
		input.NamespaceBindings[stored.Namespace] = stored
		input.NamespaceClients[stored.Namespace] = client
	}
	if kube.AgentEnabled(ctx, s.Store, cluster.ID) && !kube.AgentClusterScope(ctx, s.Store, cluster.ID) {
		cluster.ClusterScopeCredential = nil
	}
	if kube.AgentClusterScope(ctx, s.Store, cluster.ID) {
		a, err := s.Store.ClusterAgent(ctx, cluster.ID)
		if err != nil {
			return planInput{}, err
		}
		ref := "agent:" + a.ClusterProfile
		cluster.ClusterScopeCredential = &ref
	}
	if cluster.ClusterScopeCredential != nil {
		input.Bindings = append(input.Bindings, core.Binding{ClusterID: cluster.ID, CredentialRef: *cluster.ClusterScopeCredential, ClusterScope: true})
		input.ClusterScopeClient, err = kube.ForWorkspaceBinding(ctx, s.Store, s.EncryptionKey, cluster, cluster.ClusterScopeCredential, true, app.WorkspaceID, "")
		if err != nil {
			return planInput{}, err
		}
	}
	input.Mapper = input.ClusterScopeClient
	if input.Mapper == nil {
		for _, client := range input.NamespaceClients {
			input.Mapper = client
			break
		}
	}
	if input.Mapper == nil {
		return planInput{}, errors.New("application has no Kubernetes discovery client")
	}
	version, err := input.Mapper.Discovery.ServerVersion()
	if err != nil {
		return planInput{}, fmt.Errorf("Kubernetes API discovery failed: %w", err)
	}
	if version != nil {
		input.ServerVersion = version.GitVersion
	}
	return input, nil
}

func (s *Service) liveSnapshot(ctx context.Context, input planInput, desired []core.Resource) ([]core.Resource, map[string][]string, error) {
	ctx, done := s.beginStage(ctx, stageLiveSnapshot)
	defer done()
	managed, err := s.Store.ManagedResources(ctx, input.Application.ID)
	if err != nil {
		return nil, nil, err
	}
	return s.snapshotManagedResources(ctx, input, desired, managed)
}

func (s *Service) snapshotManagedResources(ctx context.Context, input planInput, desired []core.Resource, managed []store.ManagedResource) ([]core.Resource, map[string][]string, error) {
	identities := map[string]core.Identity{}
	desiredIndex := map[string]int{}
	managedByKey := map[string]store.ManagedResource{}
	for index, resource := range desired {
		identities[resource.Identity.Key()] = resource.Identity
		desiredIndex[resource.Identity.Key()] = index
	}
	previousManifests := map[string][]byte{}
	for _, resource := range managed {
		identity := resource.Identity
		identity.ClusterScoped = identity.Namespace == ""
		// One-time selections remove changes after the live snapshot. They must
		// not make an already-managed object appear untracked during this scan.
		if !shouldTrackManagedResource(input, resource) {
			continue
		}
		identities[identity.Key()] = identity
		managedByKey[identity.Key()] = resource
		previousManifests[identity.Key()] = resource.Manifest
	}
	keys := make([]string, 0, len(identities))
	for key := range identities {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	kinds := map[string]core.Identity{}
	for _, identity := range identities {
		kinds[kindKey(identity)] = identity
	}
	// One owner-label List per kind and namespace returns every object this
	// application already manages, so steady-state plans need no per-object
	// reads. Objects a List did not return (new, unowned or deleted ones) are
	// still read individually. List failures are reported below, in the same
	// order a sequential scan would have reached them.
	owned := listOwnedObjects(ctx, input, kinds)
	listed := map[string]*unstructured.Unstructured{}
	for _, list := range owned {
		for _, object := range list.items {
			listed[ownedObjectIdentity(input, list.id, object).Key()] = object
		}
	}
	unlisted := make([]string, 0, len(keys))
	for _, key := range keys {
		if _, ok := listed[key]; !ok {
			unlisted = append(unlisted, key)
		}
	}
	prefetched := prefetchLiveObjects(ctx, input, unlisted, identities)
	liveByKey := map[string]core.Resource{}
	changedIgnoredFields := map[string][]string{}
	conflicts := make([]*OwnershipConflict, 0)
	recordAbsent := func(identity core.Identity) error {
		input.Live.setAbsent(identity.Key())
		if _, tracked := managedByKey[identity.Key()]; !tracked {
			return nil
		}
		delete(managedByKey, identity.Key())
		// Absence can be temporary between the DELETE and CREATE of a replacement.
		if input.ReadOnlyPreview {
			return nil
		}
		return s.Store.DeleteManagedResource(ctx, input.Application.ID, identity)
	}
	for _, key := range keys {
		identity := identities[key]
		if identity.Namespace != "" && input.MissingNamespaces[identity.Namespace] {
			// A missing namespace contains no live workloads. Match the normal
			// NotFound bookkeeping without issuing a potentially forbidden read.
			if err := recordAbsent(identity); err != nil {
				return nil, nil, err
			}
			continue
		}
		mapping, err := input.Mapper.Mapper.RESTMapping(groupKind(identity), groupVersion(identity))
		if err != nil {
			return nil, nil, fmt.Errorf("resource kind %s %s is not discoverable: %w", identity.APIVersion, identity.Kind, err)
		}
		if mapping.Scope.Name() == "namespace" && identity.ClusterScoped {
			return nil, nil, errors.New("Kubernetes discovery scope changed for a managed resource")
		}
		if mapping.Scope.Name() != "namespace" && !identity.ClusterScoped {
			return nil, nil, errors.New("Kubernetes discovery scope changed for a managed resource")
		}
		client, err := clientFor(input, identity)
		if err != nil {
			return nil, nil, err
		}
		var resourceInterface dynamic.ResourceInterface
		if mapping.Scope.Name() == "namespace" {
			resourceInterface = client.Dynamic.Resource(mapping.Resource).Namespace(identity.Namespace)
		} else {
			resourceInterface = client.Dynamic.Resource(mapping.Resource)
		}
		var object *unstructured.Unstructured
		if found, ok := listed[key]; ok {
			object = found
		} else if fetched, ok := prefetched[key]; ok {
			object, err = fetched.object, fetched.err
		} else {
			object, err = resourceInterface.Get(ctx, identity.Name, v1.GetOptions{})
		}
		if apierrors.IsNotFound(err) {
			if err := recordAbsent(identity); err != nil {
				return nil, nil, err
			}
			continue
		}
		if err != nil {
			return nil, nil, &resourceAccessError{identity: identity, action: "get", err: err}
		}
		tracked, owned := managedByKey[identity.Key()]
		if !owned {
			owner := object.GetLabels()["justcd.io/application-id"]
			ownerMissing, err := s.adoptionOwnerMissing(ctx, owner, input.Application.ID)
			if err != nil {
				return nil, nil, err
			}
			live, err := render.CanonicalLive(object, identity.ClusterID, input.Application.ID, identity.ClusterScoped)
			if err != nil {
				return nil, nil, err
			}
			conflicts = append(conflicts, &OwnershipConflict{Identity: identity, UID: string(object.GetUID()), ResourceVersion: object.GetResourceVersion(), LiveFingerprint: live.Fingerprint, Owner: owner, OwnerMissing: ownerMissing, DesiredFingerprint: desired[desiredIndex[key]].Fingerprint, ReviewFingerprint: input.ReviewFingerprint, DesiredManifest: desired[desiredIndex[key]].Manifest, HasOwnerReferences: len(object.GetOwnerReferences()) > 0})
			continue
		}
		if object.GetLabels()["justcd.io/application-id"] != input.Application.ID || string(object.GetUID()) != tracked.UID {
			return nil, nil, fmt.Errorf("%s %s/%s ownership changed; refusing to adopt or mutate it", identity.Kind, identity.Namespace, identity.Name)
		}
		resource, err := s.canonicalSnapshotResource(input, identity, object, desired, desiredIndex, previousManifests, changedIgnoredFields)
		if err != nil {
			return nil, nil, err
		}
		input.Live.set(identity.Key(), object)
		liveByKey[identity.Key()] = resource
	}
	if len(conflicts) > 0 {
		return nil, nil, &OwnershipConflicts{Items: conflicts}
	}
	for _, list := range owned {
		if list.err != nil {
			return nil, nil, list.err
		}
		for _, object := range list.items {
			objectIdentity := ownedObjectIdentity(input, list.id, object)
			tracked, owned := managedByKey[objectIdentity.Key()]
			if !owned {
				continue
			}
			if string(object.GetUID()) != tracked.UID {
				return nil, nil, fmt.Errorf("%s %s/%s ownership changed; refusing to adopt or mutate it", objectIdentity.Kind, objectIdentity.Namespace, objectIdentity.Name)
			}
			if _, alreadyFetched := liveByKey[objectIdentity.Key()]; alreadyFetched {
				continue
			}
			resource, err := s.canonicalSnapshotResource(input, objectIdentity, object, desired, desiredIndex, previousManifests, changedIgnoredFields)
			if err != nil {
				return nil, nil, err
			}
			input.Live.set(objectIdentity.Key(), object)
			liveByKey[resource.Identity.Key()] = resource
			if len(liveByKey) > maxSnapshotResources {
				return nil, nil, errors.New("application resource snapshot exceeds 10000 resources")
			}
		}
	}
	result := make([]core.Resource, 0, len(liveByKey))
	for _, resource := range liveByKey {
		result = append(result, resource)
	}
	return result, changedIgnoredFields, nil
}

// canonicalSnapshotResource projects one owned live object for comparison,
// validating field ignores against the desired and previous manifests.
func (s *Service) canonicalSnapshotResource(input planInput, identity core.Identity, object *unstructured.Unstructured, desired []core.Resource, desiredIndex map[string]int, previousManifests map[string][]byte, changedIgnoredFields map[string][]string) (core.Resource, error) {
	index, exists := desiredIndex[identity.Key()]
	if !exists {
		return render.CanonicalLive(object, input.Cluster.ID, input.Application.ID, identity.ClusterScoped)
	}
	paths := ignoredPathsFor(input, identity)
	for _, path := range paths {
		if !render.JSONPointerExists(desired[index].Manifest, path) && !render.JSONPointerExists(previousManifests[identity.Key()], path) {
			return core.Resource{}, fmt.Errorf("ignored field %s is not present in the desired or previously managed manifest", path)
		}
		if !render.HasOtherManagerFieldOwnership(object, input.Application.ID, path) {
			return core.Resource{}, fmt.Errorf("cannot ignore %s: another Kubernetes field manager must own this field before JustCD hands it off", path)
		}
	}
	resource, desiredFingerprint, changed, err := render.CanonicalLiveAgainstIgnoring(object, input.Cluster.ID, input.Application.ID, identity.ClusterScoped, desired[index].Manifest, previousManifests[identity.Key()], paths, selectedPathsFor(input, identity))
	if err != nil {
		return core.Resource{}, err
	}
	desired[index].Fingerprint = desiredFingerprint
	if len(changed) > 0 {
		changedIgnoredFields[identity.Key()] = changed
	}
	return resource, nil
}

func ownedObjectIdentity(input planInput, list core.Identity, object *unstructured.Unstructured) core.Identity {
	return core.Identity{ClusterID: input.Cluster.ID, APIVersion: object.GetAPIVersion(), Kind: object.GetKind(), Namespace: object.GetNamespace(), Name: object.GetName(), ClusterScoped: list.ClusterScoped}
}

// ownedList is one owner-label List of a kind in a namespace. err is the
// error a sequential scan would return on reaching this list, including
// setup failures for its kind.
type ownedList struct {
	id       core.Identity
	resource dynamic.ResourceInterface
	items    []*unstructured.Unstructured
	err      error
}

func listOwnedObjects(ctx context.Context, input planInput, kinds map[string]core.Identity) []ownedList {
	kindKeys := make([]string, 0, len(kinds))
	for key := range kinds {
		kindKeys = append(kindKeys, key)
	}
	sort.Strings(kindKeys)
	lists := make([]ownedList, 0, len(kindKeys))
	for _, key := range kindKeys {
		identity := kinds[key]
		mapping, err := input.Mapper.Mapper.RESTMapping(groupKind(identity), groupVersion(identity))
		if err != nil {
			lists = append(lists, ownedList{err: err})
			break
		}
		namespaces := []string{identity.Namespace}
		if mapping.Scope.Name() == "namespace" {
			namespaces = namespaces[:0]
			for namespace := range input.NamespaceClients {
				namespaces = append(namespaces, namespace)
			}
			sort.Strings(namespaces)
		} else {
			if input.ClusterScopeClient == nil {
				lists = append(lists, ownedList{err: clusterScopeRequired(&identity)})
				break
			}
			namespaces = []string{""}
		}
		stop := false
		for _, namespace := range namespaces {
			if namespace != "" && input.MissingNamespaces[namespace] {
				continue
			}
			id := identity
			id.Namespace = namespace
			id.ClusterScoped = mapping.Scope.Name() != "namespace"
			client, err := clientFor(input, id)
			if err != nil {
				lists = append(lists, ownedList{err: err})
				stop = true
				break
			}
			var resourceInterface dynamic.ResourceInterface
			if mapping.Scope.Name() == "namespace" {
				resourceInterface = client.Dynamic.Resource(mapping.Resource).Namespace(namespace)
			} else {
				resourceInterface = client.Dynamic.Resource(mapping.Resource)
			}
			lists = append(lists, ownedList{id: id, resource: resourceInterface})
		}
		if stop {
			break
		}
	}
	_ = forEachLimit(len(lists), input.concurrency(), func(i int) error {
		if lists[i].resource != nil {
			lists[i].items, lists[i].err = listOwnedKind(ctx, input, lists[i].id, lists[i].resource)
		}
		return nil
	})
	return lists
}

func listOwnedKind(ctx context.Context, input planInput, id core.Identity, resourceInterface dynamic.ResourceInterface) ([]*unstructured.Unstructured, error) {
	var items []*unstructured.Unstructured
	continueToken := ""
	for page := 0; page < 100; page++ {
		list, err := resourceInterface.List(ctx, v1.ListOptions{LabelSelector: "justcd.io/application-id=" + input.Application.ID, Limit: 500, Continue: continueToken})
		if err != nil {
			namespace := id.Namespace
			if apierrors.IsNotFound(err) && input.Application.CreateNamespaces && namespace != "" && !input.ManagedNamespaces[namespace] {
				provisioningClient, clientErr := namespaceProvisioningClient(input, namespace)
				if clientErr == nil {
					_, namespaceErr := provisioningClient.Dynamic.Resource(namespaceResource).Get(ctx, namespace, v1.GetOptions{})
					if apierrors.IsNotFound(namespaceErr) {
						return items, nil
					}
				}
			}
			return items, fmt.Errorf("cannot fully list owned %s resources: %w", id.Kind, err)
		}
		for i := range list.Items {
			items = append(items, &list.Items[i])
		}
		if len(items) > maxSnapshotResources {
			return items, errors.New("application resource snapshot exceeds 10000 resources")
		}
		continueToken = list.GetContinue()
		if continueToken == "" {
			return items, nil
		}
	}
	return items, errors.New("resource listing exceeded page limit")
}

const maxSnapshotResources = 10000

func clientFor(input planInput, identity core.Identity) (*kube.Clients, error) {
	if input.Application.BranchTest != nil && input.Application.BranchTest.Mode == "isolated" {
		app := input.Application
		if identity.ClusterID != app.ClusterID || identity.ClusterScoped || identity.Namespace == "" || len(app.Namespaces) != 1 || identity.Namespace != app.Namespaces[0].Namespace {
			return nil, errors.New("isolated branch previews can only manage resources in their dedicated namespace")
		}
	}
	if identity.ClusterScoped {
		if input.ClusterScopeClient == nil {
			return nil, errors.New("cluster-scoped access is not configured")
		}
		return input.ClusterScopeClient, nil
	}
	client := input.NamespaceClients[identity.Namespace]
	if client == nil {
		return nil, fmt.Errorf("namespace %q is not bound", identity.Namespace)
	}
	return client, nil
}
func groupVersion(identity core.Identity) string {
	gv, _ := schema.ParseGroupVersion(identity.APIVersion)
	return gv.Version
}
func groupKind(identity core.Identity) schema.GroupKind {
	gv, _ := schema.ParseGroupVersion(identity.APIVersion)
	return schema.GroupKind{Group: gv.Group, Kind: identity.Kind}
}
func kindKey(identity core.Identity) string {
	return strings.Join([]string{identity.APIVersion, identity.Kind, fmt.Sprint(identity.ClusterScoped)}, "\x00")
}

type prefetchedObject struct {
	object *unstructured.Unstructured
	err    error
}

// Every Get through a cluster agent is a queued task, so reading a large
// application one object at a time can outlast the request. Fetch the live
// objects concurrently; the caller still processes them in sorted order.
// Anything that cannot be prefetched falls back to the sequential path.
func prefetchLiveObjects(ctx context.Context, input planInput, keys []string, identities map[string]core.Identity) map[string]prefetchedObject {
	workers := input.concurrency()
	results := make(map[string]prefetchedObject, len(keys))
	var mu sync.Mutex
	var wg sync.WaitGroup
	jobs := make(chan string)
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for key := range jobs {
				identity := identities[key]
				if identity.Namespace != "" && input.MissingNamespaces[identity.Namespace] {
					continue
				}
				mapping, err := input.Mapper.Mapper.RESTMapping(groupKind(identity), groupVersion(identity))
				if err != nil || (mapping.Scope.Name() == "namespace") == identity.ClusterScoped {
					continue
				}
				client, err := clientFor(input, identity)
				if err != nil {
					continue
				}
				var resourceInterface dynamic.ResourceInterface
				if mapping.Scope.Name() == "namespace" {
					resourceInterface = client.Dynamic.Resource(mapping.Resource).Namespace(identity.Namespace)
				} else {
					resourceInterface = client.Dynamic.Resource(mapping.Resource)
				}
				object, err := resourceInterface.Get(ctx, identity.Name, v1.GetOptions{})
				mu.Lock()
				results[key] = prefetchedObject{object: object, err: err}
				mu.Unlock()
			}
		}()
	}
	for _, key := range keys {
		jobs <- key
	}
	close(jobs)
	wg.Wait()
	return results
}
