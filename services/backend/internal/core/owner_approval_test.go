package core

import (
	"strings"
	"testing"
	"time"
)

func ownerPlan(required, owners int, fallback bool) Plan {
	return Plan{RequiresApproval: true, RequiredApprovals: required, ApproverRoles: []string{"deployer"}, OwnerApproval: &OwnerApproval{ApproverIDs: []string{"alice", "bob"}, Required: owners, Fallback: fallback}, Digest: "d"}
}

func TestOwnerApprovalQuota(t *testing.T) {
	plan := ownerPlan(2, 2, false)
	var tally ApprovalTally
	if !ApprovalWouldCount(plan, tally, "owner", "alice") {
		t.Fatal("an application owner must be able to approve")
	}
	if ApprovalWouldCount(plan, tally, "deployer", "carol") {
		t.Fatal("a non-owner must not take a slot reserved for owners")
	}
	tally.Add(plan, "viewer", "alice")
	if ApprovalsComplete(plan, tally) {
		t.Fatal("one owner approval cannot satisfy two")
	}
	tally.Add(plan, "viewer", "bob")
	if !ApprovalsComplete(plan, tally) || tally.Owners != 2 {
		t.Fatalf("two owner approvals must complete the plan, got %+v", tally)
	}
}

func TestOwnerApprovalMixedQuota(t *testing.T) {
	plan := ownerPlan(2, 1, false)
	var tally ApprovalTally
	if !ApprovalWouldCount(plan, tally, "deployer", "carol") {
		t.Fatal("a non-owner may fill the slot that does not need an owner")
	}
	tally.Add(plan, "deployer", "carol")
	if ApprovalWouldCount(plan, tally, "deployer", "dave") {
		t.Fatal("the last slot is reserved for an application owner")
	}
	if !ApprovalWouldCount(plan, tally, "viewer", "alice") {
		t.Fatal("an owner must be able to fill the reserved slot")
	}
}

func TestOwnersCanApproveRegardlessOfRole(t *testing.T) {
	plan := ownerPlan(1, 1, false)
	plan.ApproverRoles = nil
	if !ApprovalRoleAllows(plan, "viewer", "alice") {
		t.Fatal("an application owner with a viewer role must be eligible")
	}
	if ApprovalRoleAllows(plan, "owner", "carol") {
		t.Fatal("with only owners as approvers a workspace owner who is not an application owner is not eligible")
	}
	plan.OwnerApproval.Fallback = true
	if !ApprovalRoleAllows(plan, "owner", "carol") || !IsOwnerApprover(plan, "owner", "carol") {
		t.Fatal("the fallback lets workspace owners stand in for missing application owners")
	}
}

func TestAuthorizeApplyEnforcesOwnerQuota(t *testing.T) {
	plan := ownerPlan(2, 1, false)
	expires := time.Now().Add(time.Minute)
	approvals := []DeletionApproval{{ActorID: "carol", PlanDigest: "d", ExpiresAt: expires}, {ActorID: "dave", PlanDigest: "d", ExpiresAt: expires}}
	if err := AuthorizeApplyMany(plan, approvals, time.Now()); err == nil || !strings.Contains(err.Error(), "owner") {
		t.Fatalf("apply without an owner approval must fail, got %v", err)
	}
	approvals[1] = DeletionApproval{ActorID: "alice", PlanDigest: "d", ExpiresAt: expires, OwnerApproval: true}
	if err := AuthorizeApplyMany(plan, approvals, time.Now()); err != nil {
		t.Fatalf("apply with an owner approval must pass: %v", err)
	}
}

func TestPlansWithoutOwnerRuleKeepLegacyBehavior(t *testing.T) {
	plan := Plan{RequiresApproval: true, RequiredApprovals: 1}
	if !ApprovalRoleAllows(plan, "owner", "x") || ApprovalRoleAllows(plan, "deployer", "x") {
		t.Fatal("legacy plans without approvers keep the workspace-owner default")
	}
	if RequiredOwnerApprovalCount(plan) != 0 {
		t.Fatal("legacy plans need no owner approvals")
	}
}
