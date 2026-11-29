package syncer

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/gitops"
	"github.com/justlab/justcd/services/backend/internal/repoconfig"
	"github.com/justlab/justcd/services/backend/internal/store"
)

// RunRepositoryPoller runs independently so Git discovery cannot delay drift checks.
func (s *Service) RunRepositoryPoller(ctx context.Context, logger *slog.Logger) {
	if logger == nil {
		logger = slog.Default()
	}
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		s.reconcileRepositories(ctx, logger)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) reconcileRepositories(ctx context.Context, logger *slog.Logger) {
	repositories, err := s.Store.ListRepositoryConfigurations(ctx, "", true)
	if err != nil {
		logger.ErrorContext(ctx, "could not list repository configurations", "error", err)
		return
	}
	for _, repository := range repositories {
		if ctx.Err() != nil {
			return
		}
		if err := s.ReconcileRepository(ctx, repository.ID); err != nil {
			logger.WarnContext(ctx, "repository configuration reconciliation failed", "repositoryId", repository.ID, "error", err)
		}
	}
}

func (s *Service) ReconcileRepository(parent context.Context, id string) (resultErr error) {
	ctx, cancel := context.WithTimeout(parent, 2*time.Minute)
	defer cancel()
	// A session lock spans fetching and applying, including across backend replicas.
	conn, err := s.Store.DB.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	var locked bool
	if err := conn.QueryRowContext(ctx, `SELECT pg_try_advisory_lock(7412,hashtext($1))`, id).Scan(&locked); err != nil {
		return err
	}
	if !locked {
		return errors.New("repository discovery is already running")
	}
	defer func() {
		unlockCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := conn.ExecContext(unlockCtx, `SELECT pg_advisory_unlock(7412,hashtext($1))`, id); err != nil {
			// Do not return a session with an unreleased advisory lock to the pool.
			_ = conn.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()
	repository, err := s.Store.RepositoryConfigurationByID(ctx, id)
	if err != nil {
		return err
	}
	if !repository.Enabled {
		return errors.New("repository discovery is paused")
	}
	defer func() {
		if resultErr != nil {
			recordCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = s.Store.RecordRepositoryConfigurationError(recordCtx, id, resultErr.Error())
		}
	}()
	source, err := s.Store.GitSourceForWorkspace(ctx, repository.SourceID, repository.WorkspaceID)
	if err != nil {
		return errors.New("repository Git source is unavailable to this workspace")
	}
	checkout, err := gitops.Fetch(ctx, s.Store, s.EncryptionKey, source, repository.Revision)
	if err != nil {
		return err
	}
	defer checkout.Close()
	definitions, err := repoconfig.Discover(checkout.Root)
	if err != nil {
		return err
	}
	apps := make([]store.Application, 0, len(definitions))
	for _, definition := range definitions {
		app, err := s.ResolveRepositoryDefinition(ctx, repository, definition)
		if err != nil {
			return err
		}
		apps = append(apps, app)
	}
	if err := s.Store.ApplyRepositoryApplications(ctx, repository, checkout.Commit, apps); err != nil {
		return err
	}
	// Removed definitions use the same immutable, owner-reviewed deletion flow
	// as an explicit decommission. Discovery only plans; it never queues deletes.
	stored, err := s.Store.ListApplications(ctx, repository.WorkspaceID)
	if err != nil {
		return err
	}
	var planningErrors []error
	for _, app := range stored {
		if app.RepositoryConfigurationID != repository.ID || !app.ConfigurationMissing || app.BranchTest != nil || app.Health == "decommissioned" {
			continue
		}
		if _, err := s.BuildDecommissionPlan(ctx, app, systemActorID); err != nil {
			_ = s.Store.SetApplicationStatusIssues(ctx, app.ID, []store.ApplicationStatusIssue{statusIssue("plan", err, time.Now().UTC())})
			planningErrors = append(planningErrors, fmt.Errorf("application %q deletion plan: %w", app.Name, err))
		} else if _, err := s.Store.DB.ExecContext(ctx, `UPDATE applications SET status_issues='[]'::jsonb WHERE id=$1 AND configuration_missing AND decommissioning`, app.ID); err != nil {
			planningErrors = append(planningErrors, err)
		}
	}
	if err := errors.Join(planningErrors...); err != nil {
		return err
	}
	if repository.LastCommit != checkout.Commit || repository.LastError != "" {
		_ = s.Store.Audit(ctx, "", "repository.configuration.reconciled", "repository_configuration", id, map[string]any{"commit": checkout.Commit, "applications": len(apps), "workspaceId": repository.WorkspaceID, "actor": systemActorID})
	}
	return nil
}

// ResolveRepositoryDefinition resolves only workspace-accessible destinations.
func (s *Service) ResolveRepositoryDefinition(ctx context.Context, repository store.RepositoryConfiguration, definition repoconfig.Definition) (store.Application, error) {
	clusters, err := s.Store.ListClusters(ctx, repository.WorkspaceID)
	if err != nil {
		return store.Application{}, err
	}
	clusterID := ""
	for _, cluster := range clusters {
		if cluster.ID == definition.Spec.Destination.Cluster || cluster.Name == definition.Spec.Destination.Cluster {
			if clusterID != "" && clusterID != cluster.ID {
				return store.Application{}, fmt.Errorf("%s: cluster reference is ambiguous; use its ID", definition.File)
			}
			clusterID = cluster.ID
		}
	}
	if clusterID == "" {
		return store.Application{}, fmt.Errorf("%s: cluster %q is unavailable to this workspace", definition.File, definition.Spec.Destination.Cluster)
	}
	binding, err := s.Store.NamespaceBinding(ctx, repository.WorkspaceID, clusterID, definition.Spec.Destination.Namespace)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			return store.Application{}, fmt.Errorf("%s: load namespace binding: %w", definition.File, err)
		}
		if !definition.Spec.Destination.CreateNamespaces {
			return store.Application{}, fmt.Errorf("%s: namespace %q requires an existing workspace binding or spec.destination.createNamespaces: true", definition.File, definition.Spec.Destination.Namespace)
		}
		// Persist this binding with the complete application snapshot, after
		// verifying the cluster's default credential in the transaction.
		binding = store.NamespaceBinding{Namespace: definition.Spec.Destination.Namespace}
	}
	app := store.Application{
		Labels: definition.Metadata.Labels, WorkspaceID: repository.WorkspaceID, Name: definition.Metadata.Name, SourceID: repository.SourceID, Revision: repository.Revision,
		ManifestPath: definition.Spec.Source.Path, Renderer: definition.Spec.Source.Renderer, HelmChart: definition.Spec.Source.Chart,
		HelmReleaseName: definition.Spec.Source.ReleaseName, HelmValuesFiles: definition.Spec.Source.ValuesFiles, HelmValuesYAML: definition.Spec.Source.ValuesYAML,
		KustomizeHelmEnabled: definition.Spec.Source.KustomizeHelmEnabled, KustomizeNamespaceOverride: definition.Spec.Source.KustomizeNamespaceOverride,
		CreateNamespaces: definition.Spec.Destination.CreateNamespaces, ClusterID: clusterID, Namespaces: []store.NamespaceBinding{binding}, SyncPolicy: definition.Spec.SyncPolicy, PollSeconds: definition.Spec.PollSeconds, RetryPolicy: store.DefaultRetryPolicy(),
		RepositoryDeploymentSchedule: definition.Spec.DeploymentSchedule, RepositoryEnvironment: environmentOverride(definition.Spec.Environment), RepositoryHealthGate: definition.Spec.HealthGate, RepositoryPullRequests: definition.Spec.PullRequests, RepositoryConfigurationID: repository.ID, ConfigurationPath: definition.File, ConfigurationHash: definition.Hash,
	}
	app.RepositoryApprovalPolicy = definition.Spec.Approvals
	if definition.Spec.Owners != nil {
		owners, err := s.resolveRepositoryOwners(ctx, repository.WorkspaceID, *definition.Spec.Owners)
		if err != nil {
			return store.Application{}, fmt.Errorf("%s: owners: %w", definition.File, err)
		}
		app.RepositoryOwners = &owners
	}
	if n := definition.Spec.Notifications; n != nil {
		policy := store.ApplicationNotificationPolicy{Mode: n.Mode, DestinationIDs: []string{}, Events: n.Events, MinimumSeverity: n.MinimumSeverity}
		if n.Mode == "custom" {
			destinations, err := s.Store.NotificationDestinations(ctx, repository.WorkspaceID)
			if err != nil {
				return store.Application{}, err
			}
			for index, ref := range n.Destinations {
				matched := ""
				for _, d := range destinations {
					if d.ID == ref || d.Name == ref {
						if matched != "" && matched != d.ID {
							return store.Application{}, fmt.Errorf("%s: notifications: destination reference %d is ambiguous; use its ID", definition.File, index+1)
						}
						matched = d.ID
					}
				}
				if matched == "" {
					return store.Application{}, fmt.Errorf("%s: notifications: destination reference %d is not available in this workspace", definition.File, index+1)
				}
				policy.DestinationIDs = append(policy.DestinationIDs, matched)
			}
		}
		if err := policy.Validate(); err != nil {
			return store.Application{}, fmt.Errorf("%s: notifications: %w", definition.File, err)
		}
		app.RepositoryNotifications = &policy
	}
	for _, ignore := range definition.Spec.IgnoreResources {
		if ignore.Name != "" {
			app.RepositoryIgnoreRules = append(app.RepositoryIgnoreRules, core.IgnoreRule{Identity: core.Identity{ClusterID: clusterID, APIVersion: ignore.APIVersion, Kind: ignore.Kind, Namespace: ignore.Namespace, Name: ignore.Name, ClusterScoped: ignore.ClusterScoped}, Reason: ignore.Reason, ManagedByGit: true})
		} else {
			app.RepositoryIgnoreSelectors = append(app.RepositoryIgnoreSelectors, core.IgnoreSelector{APIVersion: ignore.APIVersion, Kind: ignore.Kind, LabelKey: ignore.LabelKey, LabelValue: ignore.LabelValue, Reason: ignore.Reason, ManagedByGit: true})
		}
	}
	return app, nil
}

// resolveRepositoryOwners matches justcd.yaml owner references against active
// workspace members. A reference that matches nobody is reported, not fatal:
// a person leaving must not stop deployments of the whole repository.
func (s *Service) resolveRepositoryOwners(ctx context.Context, workspaceID string, references []string) (store.RepositoryOwners, error) {
	members, err := s.Store.ListWorkspaceMembers(ctx, workspaceID)
	if err != nil {
		return store.RepositoryOwners{}, err
	}
	out := store.RepositoryOwners{UserIDs: []string{}, Unresolved: []string{}}
	for _, reference := range references {
		key := strings.ToLower(strings.TrimSpace(reference))
		matched := ""
		for _, member := range members {
			id, _ := member["id"].(string)
			email, _ := member["email"].(string)
			disabled, _ := member["disabled"].(bool)
			if !disabled && (strings.ToLower(id) == key || strings.ToLower(email) == key) {
				matched = id
				break
			}
		}
		if matched == "" {
			out.Unresolved = append(out.Unresolved, strings.TrimSpace(reference))
		} else if !slices.Contains(out.UserIDs, matched) {
			out.UserIDs = append(out.UserIDs, matched)
		}
	}
	return out, nil
}

func environmentOverride(e *store.ApplicationEnvironment) store.ApplicationEnvironment {
	if e == nil {
		return store.ApplicationEnvironment{}
	}
	return *e
}
