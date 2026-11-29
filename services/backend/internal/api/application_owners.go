package api

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/justlab/justcd/services/backend/internal/store"
)

type applicationOwnerView struct {
	ID          string `json:"id"`
	Email       string `json:"email"`
	DisplayName string `json:"displayName"`
	Role        string `json:"role"`
}

type applicationOwnerProposalView struct {
	Owners              []applicationOwnerView `json:"owners"`
	UserIDs             []string               `json:"userIds"`
	ConfigurationCommit string                 `json:"configurationCommit"`
	Status              string                 `json:"status"`
	CreatedAt           time.Time              `json:"createdAt"`
}

// ownershipAccess loads the application and reports whether the current user
// may change its owners: workspace owners and the application's own owners.
func (s *Server) ownershipAccess(w http.ResponseWriter, r *http.Request) (store.Application, string, bool, bool) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return store.Application{}, "", false, false
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		return store.Application{}, "", false, false
	}
	role, err := s.Store.WorkspaceRole(r.Context(), currentUser(r), app.WorkspaceID)
	if err != nil {
		writeStoreError(w, "could not check workspace access")
		return store.Application{}, "", false, false
	}
	owner, err := s.Store.IsApplicationOwner(r.Context(), app.ID, currentUser(r).ID)
	if err != nil {
		writeStoreError(w, "could not check application ownership")
		return store.Application{}, "", false, false
	}
	return app, role, role == "owner" || owner, true
}

// activeMembers indexes the workspace's members that are not disabled.
func (s *Server) activeMembers(r *http.Request, workspaceID string) (map[string]applicationOwnerView, error) {
	members, err := s.Store.ListWorkspaceMembers(r.Context(), workspaceID)
	if err != nil {
		return nil, err
	}
	out := make(map[string]applicationOwnerView, len(members))
	for _, member := range members {
		if disabled, _ := member["disabled"].(bool); disabled {
			continue
		}
		id, _ := member["id"].(string)
		email, _ := member["email"].(string)
		name, _ := member["displayName"].(string)
		role, _ := member["role"].(string)
		out[id] = applicationOwnerView{ID: id, Email: email, DisplayName: name, Role: role}
	}
	return out, nil
}

func ownerViews(ids []string, members map[string]applicationOwnerView) []applicationOwnerView {
	out := make([]applicationOwnerView, 0, len(ids))
	for _, id := range ids {
		if member, ok := members[id]; ok {
			out = append(out, member)
		} else {
			out = append(out, applicationOwnerView{ID: id, DisplayName: "Former workspace member"})
		}
	}
	return out
}

func requireMembers(ids []string, members map[string]applicationOwnerView) error {
	if len(ids) > store.MaxApplicationOwners {
		return fmt.Errorf("an application can have at most %d owners", store.MaxApplicationOwners)
	}
	for _, id := range ids {
		if _, ok := members[id]; !ok {
			return errors.New("owners must be active workspace members")
		}
	}
	return nil
}

func (s *Server) getApplicationOwners(w http.ResponseWriter, r *http.Request) {
	app, _, canManage, ok := s.ownershipAccess(w, r)
	if !ok {
		return
	}
	members, err := s.activeMembers(r, app.WorkspaceID)
	if err != nil {
		writeStoreError(w, "could not load workspace members")
		return
	}
	unresolved, err := s.Store.ApplicationOwnersUnresolved(r.Context(), app.ID)
	if err != nil {
		writeStoreError(w, "could not load application owners")
		return
	}
	response := map[string]any{
		"source":     app.OwnersSource,
		"owners":     ownerViews(app.OwnerIDs, members),
		"unresolved": unresolved,
		"canManage":  canManage,
		"proposal":   nil,
	}
	proposal, err := s.Store.ApplicationOwnerProposalFor(r.Context(), app.ID)
	switch {
	case err == nil:
		response["proposal"] = applicationOwnerProposalView{Owners: ownerViews(proposal.UserIDs, members), UserIDs: proposal.UserIDs, ConfigurationCommit: proposal.ConfigurationCommit, Status: proposal.Status, CreatedAt: proposal.CreatedAt}
	case !errors.Is(err, sql.ErrNoRows):
		writeStoreError(w, "could not load the owner proposal")
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) updateApplicationOwners(w http.ResponseWriter, r *http.Request) {
	app, _, canManage, ok := s.ownershipAccess(w, r)
	if !ok {
		return
	}
	if !canManage {
		writeError(w, http.StatusForbidden, "only workspace owners and application owners can change owners")
		return
	}
	var input struct {
		UserIDs []string `json:"userIds"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	members, err := s.activeMembers(r, app.WorkspaceID)
	if err != nil {
		writeStoreError(w, "could not load workspace members")
		return
	}
	if err := requireMembers(input.UserIDs, members); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	owners, err := s.Store.SetApplicationOwners(r.Context(), app.ID, input.UserIDs)
	if err != nil {
		if errors.Is(err, store.ErrOwnersManagedByRepository) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeStoreError(w, "could not update application owners")
		return
	}
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "application.owners_updated", "application", app.ID, map[string]any{"previous": app.OwnerIDs, "owners": owners})
	writeJSON(w, http.StatusOK, map[string]any{"owners": ownerViews(owners, members)})
}

func (s *Server) decideApplicationOwnerProposal(approve bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		app, _, canManage, ok := s.ownershipAccess(w, r)
		if !ok {
			return
		}
		if !canManage {
			writeError(w, http.StatusForbidden, "only workspace owners and application owners can decide owner changes")
			return
		}
		// The reviewer confirms the exact set they saw; a newer push wins.
		var input struct {
			UserIDs []string `json:"userIds"`
		}
		if err := decodeJSON(w, r, &input); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if !approve {
			if err := s.Store.RejectApplicationOwnerProposal(r.Context(), app.ID, input.UserIDs, currentUser(r).ID); err != nil {
				writeProposalError(w, err)
				return
			}
			_ = s.Store.Audit(r.Context(), currentUser(r).ID, "application.owner_proposal_rejected", "application", app.ID, map[string]any{"proposed": input.UserIDs})
			writeJSON(w, http.StatusOK, map[string]any{"status": "rejected"})
			return
		}
		members, err := s.activeMembers(r, app.WorkspaceID)
		if err != nil {
			writeStoreError(w, "could not load workspace members")
			return
		}
		if err := requireMembers(input.UserIDs, members); err != nil {
			writeError(w, http.StatusConflict, "a proposed owner is no longer an active workspace member; update justcd.yaml")
			return
		}
		owners, err := s.Store.ApproveApplicationOwnerProposal(r.Context(), app.ID, input.UserIDs)
		if err != nil {
			writeProposalError(w, err)
			return
		}
		_ = s.Store.Audit(r.Context(), currentUser(r).ID, "application.owner_proposal_approved", "application", app.ID, map[string]any{"previous": app.OwnerIDs, "owners": owners})
		writeJSON(w, http.StatusOK, map[string]any{"status": "approved", "owners": ownerViews(owners, members)})
	}
}

func writeProposalError(w http.ResponseWriter, err error) {
	if errors.Is(err, store.ErrOwnerProposalChanged) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeStoreError(w, "could not decide the owner proposal")
}
