package api

import (
	"errors"
	"net/http"

	"github.com/justlab/justcd/services/backend/internal/store"
)

// clusterForPause loads the cluster and checks that the caller may manage it:
// an owner of the owning workspace, or an instance administrator for a legacy cluster.
func (s *Server) clusterForPause(w http.ResponseWriter, r *http.Request) (store.Cluster, bool) {
	cluster, err := s.Store.ClusterByID(r.Context(), r.PathValue("clusterID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "cluster not found")
		return store.Cluster{}, false
	}
	if cluster.WorkspaceID == nil {
		if !currentUser(r).IsAdmin {
			writeError(w, http.StatusForbidden, "instance administrator role required to pause a legacy cluster")
			return store.Cluster{}, false
		}
	} else if !s.requireWorkspaceRole(w, r, *cluster.WorkspaceID, "owner") {
		return store.Cluster{}, false
	}
	return cluster, true
}

func (s *Server) pauseCluster(w http.ResponseWriter, r *http.Request) {
	cluster, ok := s.clusterForPause(w, r)
	if !ok {
		return
	}
	var input struct {
		Reason string `json:"reason"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.Store.PauseCluster(r.Context(), cluster.ID, currentUser(r).ID, input.Reason); err != nil {
		if errors.Is(err, store.ErrClusterAlreadyPaused) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.writeCluster(w, r, cluster.ID)
}

func (s *Server) resumeCluster(w http.ResponseWriter, r *http.Request) {
	cluster, ok := s.clusterForPause(w, r)
	if !ok {
		return
	}
	if err := s.Store.ResumeCluster(r.Context(), cluster.ID, currentUser(r).ID); err != nil {
		if errors.Is(err, store.ErrClusterNotPaused) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeStoreError(w, "could not resume cluster")
		return
	}
	s.writeCluster(w, r, cluster.ID)
}

func (s *Server) writeCluster(w http.ResponseWriter, r *http.Request, id string) {
	cluster, err := s.Store.ClusterByID(r.Context(), id)
	if err != nil {
		writeStoreError(w, "could not load cluster")
		return
	}
	writeJSON(w, http.StatusOK, cluster)
}

// setApplicationPauseState starts or ends a deliberate pause of one application.
func (s *Server) setApplicationPauseState(w http.ResponseWriter, r *http.Request) {
	app, err := s.Store.ApplicationByID(r.Context(), r.PathValue("applicationID"))
	if err != nil {
		writeError(w, http.StatusNotFound, "application not found")
		return
	}
	if !s.requireWorkspaceRole(w, r, app.WorkspaceID, "owner") {
		return
	}
	var input struct {
		Paused bool   `json:"paused"`
		Reason string `json:"reason"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	actor := currentUser(r).ID
	if input.Paused {
		err = s.Store.StartApplicationPause(r.Context(), app.ID, actor, input.Reason)
	} else {
		err = s.Store.EndApplicationPause(r.Context(), app.ID, actor)
	}
	if err != nil {
		if errors.Is(err, store.ErrApplicationAlreadyPaused) || errors.Is(err, store.ErrApplicationNotPaused) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	updated, err := s.Store.ApplicationByID(r.Context(), app.ID)
	if err != nil {
		writeStoreError(w, "could not load application")
		return
	}
	writeJSON(w, http.StatusOK, updated)
}
