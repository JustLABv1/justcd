package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log/slog"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/justlab/justcd/services/backend/internal/apphealth"
	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/scm"
	"github.com/justlab/justcd/services/backend/internal/store"
)

const reviewActorID = "justcd-system"

func (s *Server) RunReviewWorker(ctx context.Context, logger *slog.Logger) {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	pollTicker := time.NewTicker(2 * time.Minute)
	defer pollTicker.Stop()
	var polls sync.WaitGroup
	defer polls.Wait()
	startPoll := func() {
		polls.Add(1)
		go func() {
			defer polls.Done()
			s.pollPullRequests(ctx, logger)
		}()
	}
	// Discover open PRs immediately after startup, then refresh every two minutes.
	startPoll()
	for {
		select {
		case <-ctx.Done():
			return
		case <-pollTicker.C:
			startPoll()
		case <-ticker.C:
			items, err := s.Store.DueReviews(ctx, 10)
			if err != nil {
				logger.Error("could not list due pull request reviews", "error", err)
				continue
			}
			for _, item := range items {
				if ctx.Err() != nil {
					return
				}
				workCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
				if err := s.processReview(workCtx, item); err != nil {
					logger.Warn("pull request review failed", "reviewId", item.ID, "error", err)
				}
				cancel()
				_ = s.Store.ReleaseReviewLease(ctx, item.ID)
			}
		}
	}
}

func (s *Server) pollPullRequests(ctx context.Context, logger *slog.Logger) {
	s.pollRepositoryPRs(ctx, logger)
	connections, err := s.Store.EnabledSourceControlConnections(ctx)
	if err != nil {
		logger.Error("could not list PR reporting connections", "error", err)
		return
	}
	client := scm.Client{}
	for _, connection := range connections {
		if ctx.Err() != nil {
			return
		}
		workCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
		err := s.pollConnection(workCtx, client, connection)
		cancel()
		if err != nil {
			logger.Warn("could not poll pull requests", "connectionId", connection.ID, "error", err)
		}
	}
}

func (s *Server) pollConnection(ctx context.Context, client scm.Client, connection store.SourceControlConnection) error {
	token, err := s.sourceControlToken(ctx, connection)
	if err != nil {
		return err
	}
	open, err := client.ListOpen(ctx, connection.Provider, connection.APIURL, connection.Repository, string(token))
	if err != nil {
		return err
	}
	known, err := s.Store.ListOpenReviews(ctx, connection.ID)
	if err != nil {
		return err
	}
	previous := make(map[int]store.PullRequestReview, len(known))
	for _, review := range known {
		previous[review.Number] = review
	}
	seen := make(map[int]bool, len(open))
	for _, item := range open {
		seen[item.Number] = true
		if old, ok := previous[item.Number]; ok && old.HeadSHA == item.HeadSHA && old.Fork == item.Fork && old.HeadBranch == item.HeadBranch && old.Draft == item.Draft {
			continue
		}
		if err := s.recordPolledReview(ctx, connection.ID, item); err != nil {
			return err
		}
	}
	// Recheck missing reviews individually. This avoids interpreting a transient
	// list omission as closure and gives the provider's final SHA and timestamp.
	for _, old := range known {
		if seen[old.Number] {
			continue
		}
		current, err := client.Current(ctx, connection.Provider, connection.APIURL, connection.Repository, string(token), old.Number)
		if err != nil {
			return err
		}
		if current.Closed || current.HeadSHA != old.HeadSHA || current.Fork != old.Fork || current.Draft != old.Draft {
			if err := s.recordPolledReview(ctx, connection.ID, current); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Server) recordPolledReview(ctx context.Context, connectionID string, item scm.Event) error {
	// The stable ID deduplicates concurrent workers; changed provider timestamps
	// allow a reopened PR at the same SHA to be recorded again.
	id := "poll:" + strconv.Itoa(item.Number) + ":" + item.HeadSHA + ":" + strconv.FormatBool(item.Closed) + ":" + strconv.FormatBool(item.Draft) + ":" + strconv.FormatInt(item.EventAt.UnixNano(), 10)
	review := store.PullRequestReview{ID: store.NewID(), ConnectionID: connectionID, Number: item.Number, HeadSHA: item.HeadSHA, SourceURL: item.URL, Draft: item.Draft, Fork: item.Fork, Closed: item.Closed, HeadBranch: item.HeadBranch, EventAt: item.EventAt}
	_, err := s.Store.RecordReviewEvent(ctx, connectionID, id, review)
	return err
}

func (s *Server) processReview(ctx context.Context, review store.PullRequestReview) error {
	connection, err := s.Store.SourceControlConnectionByID(ctx, review.ConnectionID)
	if err != nil {
		return err
	}
	if connection.RepositoryPRID != nil {
		return s.processRepositoryPRReview(ctx, connection, review)
	}
	if !connection.Enabled {
		return nil
	}
	token, err := s.sourceControlToken(ctx, connection)
	if err != nil {
		return err
	}
	expired := review.ExpiresAt != nil && !review.ExpiresAt.After(time.Now())
	if !expired {
		client := scm.Client{}
		current, err := client.Current(ctx, connection.Provider, connection.APIURL, connection.Repository, string(token), review.Number)
		if err != nil {
			_ = s.Store.SetReviewWorkerError(ctx, review.ID, "could not read current pull request state: "+err.Error())
			return err
		}
		if current.HeadSHA != review.HeadSHA || current.Closed != review.Closed || current.Fork != review.Fork || current.HeadBranch != review.HeadBranch || current.Draft != review.Draft {
			// The provider is authoritative; webhook deliveries may be delayed or reordered.
			fresh := store.PullRequestReview{ID: store.NewID(), ConnectionID: review.ConnectionID, Number: review.Number, HeadSHA: current.HeadSHA, SourceURL: current.URL, Draft: current.Draft, Fork: current.Fork, Closed: current.Closed, HeadBranch: current.HeadBranch, EventAt: time.Now().UTC()}
			_, err = s.Store.RecordReviewEvent(ctx, review.ConnectionID, "provider-refresh:"+review.ID+":"+current.HeadSHA+":"+strconv.FormatBool(current.Closed)+":"+strconv.FormatBool(current.Draft)+":"+strconv.FormatInt(current.EventAt.UnixNano(), 10), fresh)
			return err
		}
	}
	if review.Phase == "removed" {
		if review.ReportedPhase != review.Phase {
			return s.reportReview(ctx, connection, review, string(token))
		}
		return nil
	}
	app, err := s.Store.ApplicationByID(ctx, connection.ApplicationID)
	if err != nil {
		return err
	}
	source, sourceErr := s.Store.GitSourceForWorkspace(ctx, app.SourceID, app.WorkspaceID)
	apiURL, parseErr := url.Parse(connection.APIURL)
	if sourceErr != nil || parseErr != nil || !sourceMatchesConnection(source.RepositoryURL, connection.Provider, apiURL, connection.Repository) {
		_ = s.Store.SetReviewWorkerError(ctx, review.ID, "application Git source no longer matches source control connection")
		return errors.New("application Git source no longer matches source control connection")
	}
	if review.PreviewApplicationID == nil {
		review.ScopeNote = ""
		watched := reviewPaths(app, connection.PreviewProfile)
		if app.Renderer == "kustomize" {
			var reason string
			watched, reason = s.kustomizeReviewPaths(ctx, source, app, connection, review)
			review.ScopeNote = ""
			if reason != "" {
				review.ScopeNote = "Checking all PR changes because dependency filtering is incomplete: " + reason
			}
		}
		if watched != nil {
			changedPaths, filesErr := (scm.Client{}).ChangedPaths(ctx, connection.Provider, connection.APIURL, connection.Repository, string(token), review.Number)
			if filesErr != nil {
				apiErr := filesErr
				changedPaths, filesErr = s.gitPRChangedPaths(ctx, source, connection, review, string(token))
				if filesErr != nil {
					review.ScopeNote = "PR path filtering unavailable: " + scm.ChangedFilesDiagnostic(apiErr) + " Git fallback: " + filesErr.Error() + ". This PR remains in scope."
				}
			}
			// Incomplete provider data must not hide a potentially relevant PR.
			if filesErr == nil && !pathsAffectApplication(changedPaths, watched) {
				ignored := review
				ignored.Phase = "ignored"
				ignored.Error = ""
				ignored.Plan = nil
				ignored.ProcessedSHA = review.HeadSHA
				changed, err := s.Store.UpdateReviewResult(ctx, ignored, review.HeadSHA, review.Closed)
				if err == nil && changed && reviewCommentsEnabled(connection, ignored) {
					return s.Store.UpdatePRComment(ctx, scm.Client{}, connection, review.Number, string(token), "application:"+connection.ApplicationID, "", false)
				}
				return err
			}
		}
	}
	if err := s.Store.SetReviewScopeNote(ctx, review, review.ScopeNote); err != nil {
		return err
	}
	if review.Phase == "planned" && cachedReviewValid(review) && review.ProcessedSHA == review.HeadSHA && (review.ExpiresAt == nil || review.ExpiresAt.After(time.Now())) {
		if review.ReportedPhase != review.Phase {
			return s.reportReview(ctx, connection, review, string(token))
		}
		return nil
	}
	result := review
	result.Error = ""
	result.ProcessedSHA = review.HeadSHA
	if review.Closed || (review.ExpiresAt != nil && !review.ExpiresAt.After(time.Now())) {
		s.handleClosedReview(ctx, connection, &result)
	} else if review.Fork && !connection.PreviewProfile.AllowForks {
		result.Phase = "blocked"
		result.Error = "fork pull requests require an explicit owner opt-in"
	} else if connection.PreviewProfile.Enabled {
		if !result.BranchPreviewDeclined && result.PreviewApplicationID == nil && connection.PreviewProfile.DeploymentMode != "existing" {
			candidates, candidateErr := s.Store.MatchingBranchPreviews(ctx, app, result)
			if candidateErr != nil {
				return candidateErr
			}
			if len(candidates) > 0 {
				result.Phase = "adoption_available"
				changed, updateErr := s.Store.UpdateReviewResult(ctx, result, review.HeadSHA, review.Closed)
				if updateErr != nil || !changed {
					return updateErr
				}
				return s.reportReview(ctx, connection, result, string(token))
			}
		}

		if review.ProcessedSHA == review.HeadSHA && !s.reviewPlanNeedsRefresh(ctx, review) && (review.Phase == "syncing" || review.Phase == "approval_required" || review.Phase == "ready" || review.Phase == "degraded") {
			s.refreshPreviewReview(ctx, &result)
		} else {
			s.buildPreviewReview(ctx, app, connection, &result)
		}
	} else {
		candidate := app
		candidate.Revision = pullRequestRef(connection.Provider, review.Number)
		// CalculatePlan never saves an applyable plan. The result is stored only in
		// pull_request_reviews and cannot be passed to the normal apply endpoint.
		plan, _, planErr := s.Syncer.CalculatePlanWithSelection(ctx, candidate, core.PlanSelection{})
		if planErr == nil && plan.Revision != review.HeadSHA {
			planErr = errors.New("pull request head changed while planning")
		}
		if planErr != nil {
			result.Phase = "failed"
			result.Error = "could not calculate PR plan: " + planErr.Error()
		} else {
			view := toPlanView(store.PlanRecord{ID: review.ID, Plan: plan, Status: "review-only", CreatedAt: time.Now().UTC()})
			result.Plan, _ = json.Marshal(view)
			setReviewPlanPhase(&result, plan)
		}
	}
	if err := s.applyPRCommentApprovals(ctx, connection, &result, string(token)); err != nil {
		result.Error = "PR comment approval check failed: " + err.Error()
	}
	changed, err := s.Store.UpdateReviewResult(ctx, result, review.HeadSHA, review.Closed)
	if err != nil {
		return err
	}
	if !changed {
		return nil
	}
	_ = s.Store.Audit(ctx, reviewActorID, "pull_request.reviewed", "application", app.ID, map[string]any{"reviewId": review.ID, "number": review.Number, "revision": review.HeadSHA, "phase": result.Phase})
	return s.reportReview(ctx, connection, result, string(token))
}

// Re-evaluate historical successes written before resource-level validation.
func cachedReviewValid(review store.PullRequestReview) bool {
	var view planView
	return json.Unmarshal(review.Plan, &view) == nil && view.Plan.Revision == review.HeadSHA && view.Plan.ValidateChanges() == nil
}

func setReviewPlanPhase(result *store.PullRequestReview, plan core.Plan) {
	result.Phase = "planned"
	result.Error = ""
	if err := plan.ValidateChanges(); err != nil {
		result.Phase = "blocked"
		result.Error = "Pre-sync validation failed. Review the blocked changes and policy findings in JustCD."
	}
}

func (s *Server) buildPreviewReview(ctx context.Context, production store.Application, connection store.SourceControlConnection, result *store.PullRequestReview) {
	preview, namespace, err := s.previewApplication(ctx, production, connection, *result)
	if err != nil {
		result.Phase = "failed"
		result.Error = err.Error()
		return
	}
	result.PreviewApplicationID = &preview.ID
	result.SharedEnvironment = connection.PreviewProfile.DeploymentMode == "existing"
	if result.ExpiresAt == nil && !result.SharedEnvironment {
		expiry := time.Now().Add(time.Duration(connection.PreviewProfile.MaxLifetimeHours) * time.Hour)
		result.ExpiresAt = &expiry
	}
	// The first calculation is a validation gate. An untrusted preview cannot
	// create secrets, use production hosts, or create cluster-scoped resources.
	calculated, desired, err := s.Syncer.CalculatePlanWithSelection(ctx, preview, core.PlanSelection{})
	if err == nil && calculated.Revision != result.HeadSHA {
		err = errors.New("pull request head changed while planning")
	}
	if err != nil {
		result.Phase = "failed"
		result.Error = "preview plan failed: " + err.Error()
		return
	}
	if connection.RepositoryPRID != nil {
		if err = validateRepositoryPRResourceScope(desired, namespace); err != nil {
			result.Phase = "failed"
			result.Error = err.Error()
			return
		}
	}
	if !result.SharedEnvironment {
		if err = validatePreviewResources(desired, connection.PreviewProfile, namespace, result.Fork); err != nil {
			result.Phase = "failed"
			result.Error = err.Error()
			return
		}
	}
	if !result.SharedEnvironment && !result.AdoptedBranchPreview {
		if err = s.ensurePreviewNamespace(ctx, connection, *result, namespace); err != nil {
			result.Phase = "failed"
			result.Error = "preview namespace setup failed: " + err.Error()
			return
		}
	}
	plan, err := s.Syncer.BuildPlan(ctx, preview.ID, reviewActorID)
	if err != nil {
		result.Phase = "failed"
		result.Error = "preview plan failed: " + err.Error()
		return
	}
	if plan.Plan.Revision != result.HeadSHA {
		result.Phase = "failed"
		result.Error = "pull request head changed while planning"
		return
	}
	result.Plan, _ = json.Marshal(toPlanView(plan))
	setReviewPlanPhase(result, plan.Plan)
	if result.Phase == "blocked" {
		return
	}
	if plan.Plan.RequiresApproval || result.Fork || planContainsDeletion(plan.Plan) {
		result.Phase = "approval_required"
		return
	}
	if len(plan.Plan.Changes) == 0 {
		_ = s.Store.SetPlanStatus(ctx, plan.ID, "applied")
		_ = s.Store.MarkApplicationSynced(ctx, preview.ID, plan.Plan.Revision, "synced")
		result.Phase = "syncing"
		return
	}
	if err = s.validatePRDeployment(ctx, connection, *result, preview, plan); err != nil {
		result.Phase = "failed"
		result.Error = err.Error()
		return
	}
	if _, err = s.Syncer.Apply(ctx, plan.ID, reviewActorID, ""); err != nil {
		result.Phase = "failed"
		result.Error = "could not queue preview sync: " + err.Error()
		return
	}
	result.Phase = "syncing"
}

func planContainsDeletion(plan core.Plan) bool {
	for _, change := range plan.Changes {
		if change.Kind == core.Delete {
			return true
		}
	}
	return false
}

func (s *Server) refreshPreviewReview(ctx context.Context, result *store.PullRequestReview) {
	if result.Phase == "approval_required" {
		var view planView
		if json.Unmarshal(result.Plan, &view) == nil {
			if record, err := s.Store.PlanByID(ctx, view.ID); err == nil && record.Status == "current" {
				return
			}
		}
	}
	if result.PreviewApplicationID == nil {
		result.Phase = "failed"
		result.Error = "preview application is missing"
		return
	}
	app, err := s.Store.ApplicationByID(ctx, *result.PreviewApplicationID)
	if err != nil {
		result.Phase = "failed"
		result.Error = "preview application is missing"
		return
	}
	if app.LastSyncedRevision != result.HeadSHA {
		return
	}
	if err := s.Syncer.RefreshApplicationHealth(ctx, app); err != nil {
		return
	}
	app, err = s.Store.ApplicationByID(ctx, app.ID)
	if err != nil {
		return
	}
	switch app.HealthCondition.Status {
	case apphealth.Healthy:
		result.Phase = "ready"
	case apphealth.Degraded, apphealth.Missing:
		result.Phase = "degraded"
	default:
		result.Phase = "syncing"
	}
}

func (s *Server) handleClosedReview(ctx context.Context, connection store.SourceControlConnection, result *store.PullRequestReview) {
	result.Phase = "closed"
	if result.PreviewApplicationID == nil {
		id, _ := previewIdentity(connection.ID, result.Number, connection.PreviewProfile.NamespacePrefix)
		if _, err := s.Store.ApplicationByID(ctx, id); err == nil {
			result.PreviewApplicationID = &id
		} else {
			if errors.Is(err, sql.ErrNoRows) {
				_ = s.Store.ReleasePreviewSlot(ctx, connection.ID, result.Number)
			}
			return
		}
	}
	preview, err := s.Store.ApplicationByID(ctx, *result.PreviewApplicationID)
	if errors.Is(err, sql.ErrNoRows) {
		result.Phase = "failed"
		result.Error = "preview application was removed outside cleanup flow"
		return
	}
	if err != nil {
		result.Phase = "failed"
		result.Error = "could not load preview for cleanup"
		return
	}
	if result.SharedEnvironment {
		active, err := s.Store.ApplicationHasActiveOperation(ctx, preview.ID)
		if err != nil || active {
			result.Phase = "cleanup_pending"
			result.Error = "waiting for the shared-environment operation to finish"
			return
		}
		if err = s.Store.ResumeBranchTest(ctx, preview.ID); err != nil {
			result.Phase = "cleanup_pending"
			result.Error = err.Error()
			return
		}
		if preview.RepositoryConfigurationID != "" {
			if err = s.Syncer.ReconcileRepository(ctx, preview.RepositoryConfigurationID); err != nil {
				result.Phase = "failed"
				result.Error = "tracked source restored; discovery failed and reconciliation remains paused"
				result.PreviewApplicationID = nil
				return
			}
		}
		plan, err := s.Syncer.BuildPlan(ctx, preview.ID, reviewActorID)
		result.PreviewApplicationID = nil
		result.Phase = "closed"
		result.Error = "Tracked source restored. Review and deploy the return plan before resuming reconciliation; data changes are not undone."
		if err == nil {
			result.Plan, _ = json.Marshal(toPlanView(plan))
		}
		return
	}
	managed, managedErr := s.Store.ManagedResources(ctx, preview.ID)
	active, activeErr := s.Store.ApplicationHasActiveOperation(ctx, preview.ID)
	if managedErr != nil || activeErr != nil {
		result.Phase = "cleanup_pending"
		result.Error = "could not verify preview cleanup state"
		return
	}
	if active {
		result.Phase = "cleanup_pending"
		result.Error = "preview operation is still running"
		return
	}
	if len(managed) == 0 && (preview.Health == "decommissioned" || (preview.LastSyncedRevision == "" && !preview.Decommissioning)) {
		if err := s.cleanupManagedApplicationNamespaces(ctx, preview); err != nil {
			result.Phase = "cleanup_pending"
			result.Error = "namespace cleanup is waiting: " + err.Error()
			return
		}
		if len(preview.Namespaces) != 1 {
			result.Phase = "failed"
			result.Error = "preview namespace binding is missing"
			return
		}
		namespace := preview.Namespaces[0].Namespace
		if !result.AdoptedBranchPreview {
			if err := s.removePreviewNamespace(ctx, connection, *result, namespace); err != nil {
				result.Phase = "cleanup_pending"
				result.Error = "namespace deletion is waiting or needs review"
				return
			}
		}
		if _, err := s.Store.DeleteApplicationKeepingResources(ctx, preview.ID, true); err != nil {
			result.Phase = "cleanup_pending"
			result.Error = "application cleanup is waiting"
			return
		}
		if !result.AdoptedBranchPreview {
			_ = s.Store.DeletePreviewNamespaceBinding(ctx, preview.WorkspaceID, preview.ClusterID, namespace)
		}
		_ = s.Store.ReleasePreviewSlot(ctx, connection.ID, result.Number)
		result.PreviewApplicationID = nil
		result.Phase = "removed"
		return
	}
	plan, err := s.Syncer.BuildDecommissionPlan(ctx, preview, reviewActorID)
	if err != nil {
		result.Phase = "failed"
		result.Error = "could not prepare preview cleanup"
		return
	}
	result.Phase = "cleanup_pending"
	result.Plan, _ = json.Marshal(toPlanView(plan))
}

func (s *Server) reportReview(ctx context.Context, connection store.SourceControlConnection, review store.PullRequestReview, token string) error {
	state, description := "pending", "JustCD is preparing a PR plan"
	switch review.Phase {
	case "adoption_available":
		state, description = "pending", "JustCD found a branch preview; choose whether to reuse it"
	case "planned":
		state, description = "success", "JustCD PR plan is ready for review"
	case "ready":
		state, description = "success", "JustCD preview is healthy"
	case "approval_required":
		state, description = "pending", "JustCD preview plan needs approval"
	case "syncing":
		state, description = "running", "JustCD preview is deploying"
	case "cleanup_pending":
		state, description = "pending", "JustCD preview cleanup needs review"
	case "closed":
		state, description = "success", "JustCD preview is closed"
	case "removed":
		state, description = "success", "JustCD preview has been removed"
	case "blocked":
		state, description = "failed", "JustCD blocked this pull request"
	case "failed", "degraded":
		state, description = "failed", "JustCD could not prepare a healthy preview"
	}
	target := s.Config.FrontendURL + "/applications/" + connection.ApplicationID + "/pull-requests#review-" + strconv.Itoa(review.Number)
	if err := reportReviewCommitStatus(ctx, scm.Client{}, connection, review, token, state, description, target); err != nil {
		_ = s.Store.SetReviewReportError(ctx, review.ID, "could not update provider commit status: "+err.Error())
		return err
	}
	if reviewCommentsEnabled(connection, review) {
		app, err := s.Store.ApplicationByID(ctx, connection.ApplicationID)
		if err != nil {
			return err
		}
		if err := s.reportReviewSummary(ctx, connection, review, token, description, app.Name); err != nil {
			_ = s.Store.SetReviewReportError(ctx, review.ID, "could not update PR summary: "+err.Error())
			return err
		}
	}

	return s.Store.MarkReviewReported(ctx, review.ID, review.Phase)
}

// Summary reporting also runs before repository PR applications are removed or
// promoted, since deleting their connections cascades the review history.
func (s *Server) reportReviewSummary(ctx context.Context, connection store.SourceControlConnection, review store.PullRequestReview, token, description, appName string) error {
	if !reviewCommentsEnabled(connection, review) {
		return nil
	}
	target := s.Config.FrontendURL + "/applications/" + connection.ApplicationID + "/pull-requests#review-" + strconv.Itoa(review.Number)
	if review.Phase == "removed" {
		target = ""
	}
	if review.Phase == "promoted" {
		target = s.Config.FrontendURL + "/applications/" + connection.ApplicationID
	}
	_, body, err := reviewComment(review, description, target)
	if err != nil {
		return err
	}
	body = "### " + html.EscapeString(appName) + "\n\n" + body
	return s.Store.UpdatePRComment(ctx, scm.Client{}, connection, review.Number, token, "application:"+connection.ApplicationID, body, connection.CommentMode != "action-required" || reviewNeedsAction(review.Phase))
}

// Commit statuses affect CI pipelines and merge gates, so require explicit consent.
func reportReviewCommitStatus(ctx context.Context, client scm.Client, connection store.SourceControlConnection, review store.PullRequestReview, token, state, description, target string) error {
	if !connection.PipelineStatusReporting {
		return nil
	}
	return client.Report(ctx, connection.Provider, connection.APIURL, connection.Repository, token, review.HeadSHA, state, description, target, connection.ApplicationID)
}

func reviewCommentsEnabled(c store.SourceControlConnection, review store.PullRequestReview) bool {
	return c.CommentMode != "off" && (!review.Draft || c.CommentOnDrafts)
}

func reviewNeedsAction(phase string) bool {
	switch phase {
	case "adoption_available", "approval_required", "cleanup_pending", "blocked", "failed", "degraded":
		return true
	}
	return false
}

func reviewComment(review store.PullRequestReview, description, target string) (string, string, error) {
	sha := review.HeadSHA
	if len(sha) > 8 {
		sha = sha[:8]
	}
	body := "**" + description + "** · `" + sha + "`\n"
	if target != "" {
		body += "\n[Open review in JustCD](" + target + ")\n"
	}
	if review.Draft {
		body += "\nDraft pull request.\n"
	}
	if review.Error != "" {
		body += "\n<details>\n<summary>Error details</summary>\n\n<pre>" + html.EscapeString(review.Error) + "</pre>\n\n</details>\n"
	}
	if len(review.Plan) > 0 {
		var view planView
		if err := json.Unmarshal(review.Plan, &view); err != nil {
			return "", "", err
		}
		body += "\n" + prPlanComment(review, view, target)
	}
	key := sha256.Sum256([]byte(body))
	return fmt.Sprintf("%x", key), body, nil
}
