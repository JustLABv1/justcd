//go:build integration

package store

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/justlab/justcd/services/backend/internal/core"
)

func testApplicationOwners(t *testing.T, ctx context.Context, s *Store) {
	t.Helper()
	const workspaceID, appID, workspaceOwner = "integration-workspace", "integration-app", "integration-owner"
	for _, user := range []struct{ id, role string }{{"owner-alice", "viewer"}, {"owner-bob", "owner"}} {
		if _, err := s.DB.ExecContext(ctx, `INSERT INTO users(id,email,display_name) VALUES($1,$1||'@example.invalid',$1)`, user.id); err != nil {
			t.Fatal(err)
		}
		if _, err := s.DB.ExecContext(ctx, `INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,$3)`, workspaceID, user.id, user.role); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.SetApplicationOwners(ctx, appID, []string{"owner-alice", "owner-alice"}); err != nil {
		t.Fatal(err)
	}
	app, err := s.ApplicationByID(ctx, appID)
	if err != nil || !reflect.DeepEqual(app.OwnerIDs, []string{"owner-alice"}) || app.OwnersSource != "manual" || app.OwnerProposalPending {
		t.Fatalf("owners not loaded with the application: %+v %v", app.OwnerIDs, err)
	}
	apps, err := s.ListApplications(ctx, workspaceID)
	if err != nil || len(apps) == 0 || !reflect.DeepEqual(apps[0].OwnerIDs, []string{"owner-alice"}) {
		t.Fatalf("owners not loaded in lists: %v", err)
	}

	// One of two approvals must come from an application owner.
	plan := core.Plan{ApplicationID: appID, Revision: "owners", Bindings: []core.Binding{}, Changes: []core.Change{}, RequiredApprovals: 2, RequiresApproval: true, ApprovalKind: "sync", ApproverRoles: []string{"owner"}, OwnerApproval: &core.OwnerApproval{ApproverIDs: []string{"owner-alice"}, Required: 1}}
	if err := core.RefreshDigest(&plan); err != nil {
		t.Fatal(err)
	}
	record := PlanRecord{ID: NewID(), Plan: plan, Desired: []core.Resource{}, CreatedBy: workspaceOwner, ExpiresAt: time.Now().Add(time.Hour), Status: "current"}
	if _, _, err := s.SavePlanOrReuse(ctx, record); err != nil {
		t.Fatal(err)
	}
	loaded, err := s.PlanByID(ctx, record.ID)
	if err != nil || !reflect.DeepEqual(loaded.Plan.OwnerApproval, plan.OwnerApproval) {
		t.Fatalf("owner approval lost on load: %+v %v", loaded.Plan.OwnerApproval, err)
	}
	if err := core.RefreshDigest(&loaded.Plan); err != nil || loaded.Plan.Digest != plan.Digest {
		t.Fatalf("owner approval changed the digest on load: %v", err)
	}
	approve := func(actor string) error {
		approval := core.DeletionApproval{ActorID: actor, PlanDigest: plan.Digest, ExpiresAt: time.Now().Add(time.Hour)}
		return s.CreateApproval(ctx, NewID(), record.ID, approval, approval.ExpiresAt, "")
	}
	if err := approve(workspaceOwner); err != nil {
		t.Fatalf("a workspace owner may fill the open slot: %v", err)
	}
	if err := approve("owner-bob"); err == nil || !strings.Contains(err.Error(), "application owners") {
		t.Fatalf("the last slot is reserved for an application owner, got %v", err)
	}
	if err := approve("owner-alice"); err != nil {
		t.Fatalf("an application owner with a viewer role must be able to approve: %v", err)
	}
	if _, err := s.SetApplicationOwners(ctx, appID, []string{"owner-bob"}); err != nil {
		t.Fatal(err)
	}
	if stale, err := s.PlanByID(ctx, record.ID); err != nil || stale.Status != "stale" {
		t.Fatalf("owner changes must invalidate current plans: %v", err)
	}

	// justcd.yaml proposes owners; nothing changes until someone approves.
	reconcile := func(owners *RepositoryOwners, approvals *RepositoryApprovalPolicy) {
		t.Helper()
		tx, err := s.DB.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		if err := reconcileRepositoryOwnership(ctx, tx, Application{ID: appID, RepositoryOwners: owners, RepositoryApprovalPolicy: approvals}, "commit"); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	reconcile(&RepositoryOwners{UserIDs: []string{"owner-alice", "owner-bob"}, Unresolved: []string{"gone@example.invalid"}}, &RepositoryApprovalPolicy{Deletion: RepositoryApprovalRule{RequiredOwnerApprovals: 2}})
	app, err = s.ApplicationByID(ctx, appID)
	if err != nil || !reflect.DeepEqual(app.OwnerIDs, []string{"owner-bob"}) || app.OwnersSource != "repository" || !app.OwnerProposalPending {
		t.Fatalf("a push must only propose owners: %+v %v", app, err)
	}
	if app.RepositoryApprovalPolicy == nil || app.RepositoryApprovalPolicy.Deletion.RequiredOwnerApprovals != 2 {
		t.Fatalf("repository approval rule not stored: %+v", app.RepositoryApprovalPolicy)
	}
	policy, err := s.EffectiveApprovalPolicy(ctx, app)
	if err != nil || policy.Deletion.RequiredApprovals < 2 || policy.Deletion.RequiredOwnerApprovals != 2 || !policy.Deletion.ApplicationOwners {
		t.Fatalf("repository rule must tighten the effective policy: %+v %v", policy.Deletion, err)
	}
	if unresolved, err := s.ApplicationOwnersUnresolved(ctx, appID); err != nil || !reflect.DeepEqual(unresolved, []string{"gone@example.invalid"}) {
		t.Fatalf("unresolved references not kept: %v %v", unresolved, err)
	}
	if _, err := s.SetApplicationOwners(ctx, appID, nil); !errors.Is(err, ErrOwnersManagedByRepository) {
		t.Fatalf("manual edits must be refused for repository owners, got %v", err)
	}
	if _, err := s.ApproveApplicationOwnerProposal(ctx, appID, []string{"owner-alice"}); !errors.Is(err, ErrOwnerProposalChanged) {
		t.Fatalf("approving a different set must fail, got %v", err)
	}
	if owners, err := s.ApproveApplicationOwnerProposal(ctx, appID, []string{"owner-bob", "owner-alice"}); err != nil || !reflect.DeepEqual(owners, []string{"owner-alice", "owner-bob"}) {
		t.Fatalf("approval did not apply the proposal: %v %v", owners, err)
	}
	if _, err := s.ApplicationOwnerProposalFor(ctx, appID); err == nil {
		t.Fatal("an applied proposal must be removed")
	}
	reconcile(&RepositoryOwners{UserIDs: []string{"owner-alice"}}, nil)
	if err := s.RejectApplicationOwnerProposal(ctx, appID, []string{"owner-alice"}, workspaceOwner); err != nil {
		t.Fatal(err)
	}
	reconcile(&RepositoryOwners{UserIDs: []string{"owner-alice"}}, nil)
	if proposal, err := s.ApplicationOwnerProposalFor(ctx, appID); err != nil || proposal.Status != "rejected" || proposal.DecidedBy != workspaceOwner {
		t.Fatalf("a rejection must stand for the same proposal: %+v %v", proposal, err)
	}
	reconcile(nil, nil)
	app, err = s.ApplicationByID(ctx, appID)
	if err != nil || app.OwnersSource != "manual" || app.OwnerProposalPending || app.RepositoryApprovalPolicy != nil {
		t.Fatalf("removing owners from justcd.yaml must hand them back to JustCD: %+v %v", app, err)
	}
	if _, err := s.SetApplicationOwners(ctx, appID, nil); err != nil {
		t.Fatal(err)
	}
}
