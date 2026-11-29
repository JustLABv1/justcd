package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"
)

// MaxApplicationOwners bounds owner lists from the UI and from justcd.yaml.
const MaxApplicationOwners = 20

// applicationOwnerColumns extends applicationColumns. The subqueries use the
// unqualified outer id: neither owner table has an id column of its own.
const applicationOwnerColumns = `COALESCE((SELECT jsonb_agg(o.user_id ORDER BY o.user_id) FROM application_owners o WHERE o.application_id=id AND EXISTS(SELECT 1 FROM users u WHERE u.id=o.user_id AND NOT u.disabled AND u.deleted_at IS NULL)),'[]'::jsonb),owners_source,EXISTS(SELECT 1 FROM application_owner_proposals p WHERE p.application_id=id AND p.status='pending'),repository_approval_policy`

// ErrOwnersManagedByRepository rejects manual owner edits for applications
// whose justcd.yaml defines the owners.
var ErrOwnersManagedByRepository = errors.New("owners are defined in justcd.yaml; change them there")

// ErrOwnerProposalChanged rejects a decision on an owner proposal that changed
// after the reviewer loaded it.
var ErrOwnerProposalChanged = errors.New("the owner proposal changed; review it again")

// RepositoryOwners are the owners a justcd.yaml definition asks for.
type RepositoryOwners struct {
	// UserIDs are the references that matched active workspace members.
	UserIDs []string
	// Unresolved are references that matched nobody in the workspace.
	Unresolved []string
}

// RepositoryApprovalRule is the approval part of justcd.yaml. It can only
// tighten the workspace or application rule it is applied to.
type RepositoryApprovalRule struct {
	RequiredApprovals      int  `json:"requiredApprovals,omitempty"`
	RequiredOwnerApprovals int  `json:"requiredOwnerApprovals,omitempty"`
	OwnersOnly             bool `json:"ownersOnly,omitempty"`
}

// RepositoryApprovalPolicy holds the justcd.yaml approval rules.
type RepositoryApprovalPolicy struct {
	Sync     RepositoryApprovalRule `json:"sync"`
	Deletion RepositoryApprovalRule `json:"deletion"`
}

// Validate bounds the repository rule like the editable rules.
func (r RepositoryApprovalRule) Validate() error {
	if r.RequiredApprovals < 0 || r.RequiredApprovals > 5 || r.RequiredOwnerApprovals < 0 || r.RequiredOwnerApprovals > 5 {
		return errors.New("approval counts must be between 0 and 5")
	}
	if r.RequiredApprovals > 0 && r.RequiredOwnerApprovals > r.RequiredApprovals {
		return errors.New("requiredOwnerApprovals cannot exceed requiredApprovals")
	}
	return nil
}

// Tighten applies the repository rule on top of base. It never lowers a count
// and never removes an approver requirement, so a Git push cannot weaken the
// rules a workspace owner configured.
func (r RepositoryApprovalRule) Tighten(base ApprovalRule) ApprovalRule {
	out := ApprovalRule{
		RequiredApprovals:      max(base.RequiredApprovals, r.RequiredApprovals, r.RequiredOwnerApprovals),
		ApproverRoles:          append([]string{}, base.ApproverRoles...),
		ApproverUserIDs:        append([]string{}, base.ApproverUserIDs...),
		ApplicationOwners:      base.ApplicationOwners,
		RequiredOwnerApprovals: max(base.RequiredOwnerApprovals, r.RequiredOwnerApprovals),
	}
	if r.OwnersOnly {
		out.RequiredOwnerApprovals = out.RequiredApprovals
	}
	if out.RequiredOwnerApprovals > 0 {
		out.ApplicationOwners = true
	}
	return out
}

// ApplicationOwnerProposal is an owner change from justcd.yaml waiting for a
// decision. Rejected proposals stay until the definition proposes another set.
type ApplicationOwnerProposal struct {
	UserIDs             []string  `json:"userIds"`
	ConfigurationCommit string    `json:"configurationCommit"`
	Status              string    `json:"status"`
	DecidedBy           string    `json:"decidedBy,omitempty"`
	CreatedAt           time.Time `json:"createdAt"`
}

func normalizeOwnerIDs(ids []string) []string {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	slices.Sort(out)
	return out
}

func currentOwnerIDs(ctx context.Context, q interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, applicationID string) ([]string, error) {
	rows, err := q.QueryContext(ctx, `SELECT user_id FROM application_owners WHERE application_id=$1 ORDER BY user_id`, applicationID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

func replaceOwners(ctx context.Context, tx *sql.Tx, applicationID string, userIDs []string) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM application_owners WHERE application_id=$1`, applicationID); err != nil {
		return err
	}
	for _, id := range userIDs {
		if _, err := tx.ExecContext(ctx, `INSERT INTO application_owners(application_id,user_id) VALUES($1,$2)`, applicationID, id); err != nil {
			return err
		}
	}
	// Plans snapshot their owner approvers; a new owner set needs a fresh review.
	_, err := tx.ExecContext(ctx, `UPDATE plans SET status='stale' WHERE application_id=$1 AND status='current'`, applicationID)
	return err
}

// SetApplicationOwners replaces the owners of an application whose owners are
// managed in JustCD. Callers validate that every user is a workspace member.
func (s *Store) SetApplicationOwners(ctx context.Context, applicationID string, userIDs []string) ([]string, error) {
	userIDs = normalizeOwnerIDs(userIDs)
	if len(userIDs) > MaxApplicationOwners {
		return nil, fmt.Errorf("an application can have at most %d owners", MaxApplicationOwners)
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var source string
	if err := tx.QueryRowContext(ctx, `SELECT owners_source FROM applications WHERE id=$1 FOR UPDATE`, applicationID).Scan(&source); err != nil {
		return nil, err
	}
	if source == "repository" {
		return nil, ErrOwnersManagedByRepository
	}
	current, err := currentOwnerIDs(ctx, tx, applicationID)
	if err != nil {
		return nil, err
	}
	if slices.Equal(current, userIDs) {
		return userIDs, tx.Commit()
	}
	if err := replaceOwners(ctx, tx, applicationID, userIDs); err != nil {
		return nil, err
	}
	return userIDs, tx.Commit()
}

// IsApplicationOwner reports whether the user currently owns the application.
func (s *Store) IsApplicationOwner(ctx context.Context, applicationID, userID string) (bool, error) {
	var owner bool
	err := s.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM application_owners WHERE application_id=$1 AND user_id=$2)`, applicationID, userID).Scan(&owner)
	return owner, err
}

// ApplicationIDsOwnedBy lists the applications in a workspace the user owns.
func (s *Store) ApplicationIDsOwnedBy(ctx context.Context, workspaceID, userID string) (map[string]bool, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT o.application_id FROM application_owners o JOIN applications a ON a.id=o.application_id WHERE a.workspace_id=$1 AND o.user_id=$2`, workspaceID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// ApplicationOwnerProposalFor returns the owner proposal of an application, or
// sql.ErrNoRows when there is none.
func (s *Store) ApplicationOwnerProposalFor(ctx context.Context, applicationID string) (ApplicationOwnerProposal, error) {
	var out ApplicationOwnerProposal
	var userIDs []byte
	var decidedBy sql.NullString
	err := s.DB.QueryRowContext(ctx, `SELECT user_ids,configuration_commit,status,decided_by,created_at FROM application_owner_proposals WHERE application_id=$1`, applicationID).Scan(&userIDs, &out.ConfigurationCommit, &out.Status, &decidedBy, &out.CreatedAt)
	if err != nil {
		return ApplicationOwnerProposal{}, err
	}
	out.DecidedBy = decidedBy.String
	if err := json.Unmarshal(userIDs, &out.UserIDs); err != nil {
		return ApplicationOwnerProposal{}, err
	}
	return out, nil
}

// lockPendingProposal locks the application and its pending proposal and
// checks that the reviewer decides on exactly the set they saw.
func lockPendingProposal(ctx context.Context, tx *sql.Tx, applicationID string, expected []string) ([]string, error) {
	var locked string
	if err := tx.QueryRowContext(ctx, `SELECT id FROM applications WHERE id=$1 FOR UPDATE`, applicationID).Scan(&locked); err != nil {
		return nil, err
	}
	var raw []byte
	var status string
	if err := tx.QueryRowContext(ctx, `SELECT user_ids,status FROM application_owner_proposals WHERE application_id=$1 FOR UPDATE`, applicationID).Scan(&raw, &status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrOwnerProposalChanged
		}
		return nil, err
	}
	var proposed []string
	if err := json.Unmarshal(raw, &proposed); err != nil {
		return nil, err
	}
	if status != "pending" || !slices.Equal(normalizeOwnerIDs(proposed), normalizeOwnerIDs(expected)) {
		return nil, ErrOwnerProposalChanged
	}
	return normalizeOwnerIDs(proposed), nil
}

// ApproveApplicationOwnerProposal applies the proposed owners. Callers check
// that the reviewer may decide and that every proposed user is a member.
func (s *Store) ApproveApplicationOwnerProposal(ctx context.Context, applicationID string, expected []string) ([]string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	proposed, err := lockPendingProposal(ctx, tx, applicationID, expected)
	if err != nil {
		return nil, err
	}
	if err := replaceOwners(ctx, tx, applicationID, proposed); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM application_owner_proposals WHERE application_id=$1`, applicationID); err != nil {
		return nil, err
	}
	return proposed, tx.Commit()
}

// RejectApplicationOwnerProposal keeps the current owners. The rejection stays
// on record so the same definition does not ask again on every discovery run.
func (s *Store) RejectApplicationOwnerProposal(ctx context.Context, applicationID string, expected []string, actorID string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := lockPendingProposal(ctx, tx, applicationID, expected); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE application_owner_proposals SET status='rejected',decided_by=$2 WHERE application_id=$1`, applicationID, actorID); err != nil {
		return err
	}
	return tx.Commit()
}

// reconcileRepositoryOwnership records what justcd.yaml says about owners and
// approval rules. Owner changes never apply directly: they become a proposal.
func reconcileRepositoryOwnership(ctx context.Context, tx *sql.Tx, app Application, commit string) error {
	var approvals any
	if app.RepositoryApprovalPolicy != nil {
		encoded, err := json.Marshal(app.RepositoryApprovalPolicy)
		if err != nil {
			return err
		}
		approvals = encoded
	}
	var previous []byte
	if err := tx.QueryRowContext(ctx, `SELECT repository_approval_policy FROM applications WHERE id=$1`, app.ID).Scan(&previous); err != nil {
		return err
	}
	if !jsonEqual(previous, approvals) {
		if _, err := tx.ExecContext(ctx, `UPDATE applications SET repository_approval_policy=$2 WHERE id=$1`, app.ID, approvals); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE plans SET status='stale' WHERE application_id=$1 AND status='current'`, app.ID); err != nil {
			return err
		}
	}
	if app.RepositoryOwners == nil {
		if _, err := tx.ExecContext(ctx, `UPDATE applications SET owners_source='manual',owners_unresolved='[]'::jsonb WHERE id=$1 AND owners_source='repository'`, app.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM application_owner_proposals WHERE application_id=$1`, app.ID)
		return err
	}
	unresolved, err := json.Marshal(append([]string{}, app.RepositoryOwners.Unresolved...))
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE applications SET owners_source='repository',owners_unresolved=$2 WHERE id=$1`, app.ID, unresolved); err != nil {
		return err
	}
	desired := normalizeOwnerIDs(app.RepositoryOwners.UserIDs)
	current, err := currentOwnerIDs(ctx, tx, app.ID)
	if err != nil {
		return err
	}
	if slices.Equal(current, desired) {
		_, err := tx.ExecContext(ctx, `DELETE FROM application_owner_proposals WHERE application_id=$1`, app.ID)
		return err
	}
	existing, existingErr := proposalUserIDs(ctx, tx, app.ID)
	if existingErr != nil && !errors.Is(existingErr, sql.ErrNoRows) {
		return existingErr
	}
	if existingErr == nil && slices.Equal(existing, desired) {
		// Same proposal: a pending one keeps waiting and a rejection stands.
		return nil
	}
	desiredJSON, err := json.Marshal(desired)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO application_owner_proposals(application_id,user_ids,configuration_commit,status) VALUES($1,$2,$3,'pending')
		ON CONFLICT(application_id) DO UPDATE SET user_ids=EXCLUDED.user_ids,configuration_commit=EXCLUDED.configuration_commit,status='pending',decided_by=NULL,created_at=NOW()`, app.ID, desiredJSON, commit)
	return err
}

// ApplicationOwnersUnresolved returns the justcd.yaml owner references that
// matched no workspace member at the last discovery.
func (s *Store) ApplicationOwnersUnresolved(ctx context.Context, applicationID string) ([]string, error) {
	var raw []byte
	if err := s.DB.QueryRowContext(ctx, `SELECT owners_unresolved FROM applications WHERE id=$1`, applicationID).Scan(&raw); err != nil {
		return nil, err
	}
	out := []string{}
	return out, json.Unmarshal(raw, &out)
}

func proposalUserIDs(ctx context.Context, tx *sql.Tx, applicationID string) ([]string, error) {
	var raw []byte
	if err := tx.QueryRowContext(ctx, `SELECT user_ids FROM application_owner_proposals WHERE application_id=$1`, applicationID).Scan(&raw); err != nil {
		return nil, err
	}
	var out []string
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return normalizeOwnerIDs(out), nil
}

func jsonEqual(stored []byte, value any) bool {
	encoded, _ := value.([]byte)
	if len(stored) == 0 || string(stored) == "null" {
		return len(encoded) == 0
	}
	if len(encoded) == 0 {
		return false
	}
	var a, b any
	if json.Unmarshal(stored, &a) != nil || json.Unmarshal(encoded, &b) != nil {
		return false
	}
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return string(left) == string(right)
}
