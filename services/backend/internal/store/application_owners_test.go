package store

import "testing"

func TestRepositoryApprovalRuleOnlyTightens(t *testing.T) {
	base := ApprovalRule{RequiredApprovals: 2, ApproverRoles: []string{"owner"}, ApproverUserIDs: []string{"u1"}}
	got := RepositoryApprovalRule{RequiredApprovals: 1}.Tighten(base)
	if got.RequiredApprovals != 2 || len(got.ApproverRoles) != 1 || len(got.ApproverUserIDs) != 1 {
		t.Fatalf("a lower repository count must not weaken the rule: %+v", got)
	}
	got = RepositoryApprovalRule{RequiredOwnerApprovals: 3}.Tighten(base)
	if got.RequiredApprovals != 3 || got.RequiredOwnerApprovals != 3 || !got.ApplicationOwners {
		t.Fatalf("owner approvals raise the total and enable owners: %+v", got)
	}
	got = RepositoryApprovalRule{OwnersOnly: true}.Tighten(base)
	if got.RequiredOwnerApprovals != 2 || !got.ApplicationOwners {
		t.Fatalf("ownersOnly requires every approval from an owner: %+v", got)
	}
	base.RequiredOwnerApprovals = 2
	base.ApplicationOwners = true
	if got = (RepositoryApprovalRule{}).Tighten(base); got.RequiredOwnerApprovals != 2 || !got.ApplicationOwners {
		t.Fatalf("an empty repository rule keeps the configured owner rule: %+v", got)
	}
}

func TestRepositoryApprovalRuleValidation(t *testing.T) {
	if (RepositoryApprovalRule{RequiredApprovals: 1, RequiredOwnerApprovals: 2}).Validate() == nil {
		t.Fatal("owner approvals cannot exceed required approvals")
	}
	if (RepositoryApprovalRule{RequiredOwnerApprovals: 2}).Validate() != nil {
		t.Fatal("owner approvals alone imply the total")
	}
	if (RepositoryApprovalRule{RequiredApprovals: 6}).Validate() == nil {
		t.Fatal("counts are bounded")
	}
}
