package api

import (
	"errors"
	"net/http"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/syncer"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

// applicationResourceEvents returns the live Kubernetes events of one resource
// of the application and of what it created, so a failure can be read without
// connecting to the cluster.
func (s *Server) applicationResourceEvents(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "viewer") {
		return
	}
	query := r.URL.Query()
	identity := core.Identity{APIVersion: query.Get("apiVersion"), Kind: query.Get("kind"), Namespace: query.Get("namespace"), Name: query.Get("name")}
	if identity.Kind == "" || identity.Name == "" || identity.Namespace == "" {
		writeError(w, http.StatusBadRequest, "kind, namespace and name are required")
		return
	}
	events, err := s.Syncer.ResourceEvents(r.Context(), app, identity)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, events)
	case errors.Is(err, syncer.ErrResourceNotInApplication):
		writeError(w, http.StatusBadRequest, err.Error())
	case apierrors.IsForbidden(err):
		writeError(w, http.StatusForbidden, "The credential for namespace "+identity.Namespace+" may not list events. Grant it list on events to see them here.")
	default:
		s.Logger.WarnContext(r.Context(), "could not read resource events", "applicationId", app.ID, "error", err)
		writeError(w, http.StatusBadGateway, "Events could not be read from the cluster. Check the connection and try again.")
	}
}
