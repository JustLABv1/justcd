package store

import (
	"encoding/json"
	"time"

	"github.com/justlab/justcd/services/backend/internal/core"
)

type ResourceProgress struct {
	PropagationPolicy string        `json:"propagationPolicy,omitempty"`
	Identity          core.Identity `json:"identity"`
	Action            string        `json:"action"`
	Status            string        `json:"status"`
	Stage             string        `json:"stage,omitempty"`
	AttemptCount      int           `json:"attemptCount"`
	StartedAt         *time.Time    `json:"startedAt,omitempty"`
	FinishedAt        *time.Time    `json:"finishedAt,omitempty"`
	MutationApplied   bool          `json:"mutationApplied,omitempty"`
	ReasonCode        string        `json:"reasonCode,omitempty"`
	ChangedPaths      []string      `json:"changedPaths,omitempty"`
	Message           string        `json:"message,omitempty"`
	// FailureDetail is the Kubernetes API's own reason for rejecting this resource, reduced to
	// text that cannot echo user-supplied values (see syncer.kubernetesFailureDetail).
	FailureDetail string `json:"failureDetail,omitempty"`
}

func NewOperationProgress(plan core.Plan) (OperationProgress, error) {
	changes, err := core.OrderChanges(plan.Changes)
	if err != nil {
		return OperationProgress{}, err
	}
	p := OperationProgress{Phase: "queued", Completed: []core.Identity{}, Resources: []ResourceProgress{}}
	seen := map[string]bool{}
	for _, identity := range plan.NamespaceCreations {
		seen[identity.Key()] = true
		p.Resources = append(p.Resources, ResourceProgress{Identity: identity, Action: "create_namespace", Status: "queued"})
	}
	for _, change := range changes {
		if !seen[change.Identity.Key()] {
			action := string(change.Kind)
			if change.Recreation != nil {
				action = "recreate"
			}
			entry := ResourceProgress{Identity: change.Identity, Action: action, Status: "queued"}
			if change.Recreation != nil {
				entry.PropagationPolicy = change.Recreation.PropagationPolicy
			}
			p.Resources = append(p.Resources, entry)
			seen[change.Identity.Key()] = true
		}
	}
	p.Total = len(p.Resources)
	return p, nil
}

func (p *OperationProgress) BeginResource(identity core.Identity, attempt int) {
	now := time.Now().UTC()
	p.Current = &identity
	for i := range p.Resources {
		r := &p.Resources[i]
		if r.Identity.Key() == identity.Key() {
			r.Status, r.Stage, r.AttemptCount, r.StartedAt = "running", p.Phase, attempt, &now
			if attempt > 1 {
				r.Status = "retrying"
			}
		}
	}
}

func (p *OperationProgress) CompleteResource(identity core.Identity) {
	now := time.Now().UTC()
	p.Completed = append(p.Completed, identity)
	p.Current = nil
	for i := range p.Resources {
		r := &p.Resources[i]
		if r.Identity.Key() == identity.Key() {
			r.Status, r.Stage, r.MutationApplied, r.FinishedAt = "succeeded", "complete", true, &now
		}
	}
}

// Stop preserves confirmed mutations. An in-flight step may have changed the
// cluster even when the client never received its response; never call it skipped.
// SetFailureDetail records why the resource that was running when the operation stopped failed.
// Call it after Stop.
func (p *OperationProgress) SetFailureDetail(detail string) {
	if detail == "" {
		return
	}
	for i := range p.Resources {
		if p.Resources[i].Status == "failed" && p.Resources[i].FailureDetail == "" {
			p.Resources[i].FailureDetail = detail
		}
	}
}

func (p *OperationProgress) Stop(message string) {
	now := time.Now().UTC()
	for i := range p.Resources {
		r := &p.Resources[i]
		switch r.Status {
		case "queued":
			r.Status, r.Message, r.ReasonCode = "skipped", "Not attempted because the operation stopped before this resource.", "operation_stopped"
		case "running", "retrying":
			r.Status, r.Message = "failed", message
		default:
			continue
		}
		r.FinishedAt = &now
	}
	p.Current = nil
}

// Historical operations can contain {} or completed:null. Always return arrays.
func (p OperationProgress) MarshalJSON() ([]byte, error) {
	type progress OperationProgress
	if p.Completed == nil {
		p.Completed = []core.Identity{}
	}
	if p.Resources == nil {
		p.Resources = []ResourceProgress{}
	}
	return json.Marshal(progress(p))
}

// Normalize terminal results from older executors and crash recovery on reads.
func (o *Operation) NormalizeProgress() {
	if o.Status == "failed" || o.Status == "cancelled" {
		// A lost worker cannot record recreationFailure. Reconstruct the
		// uncertainty from the last durable step, including older throttled runs.
		if o.Status == "failed" && o.ErrorCode == "operation.interrupted" {
			for i := range o.Progress.Resources {
				r := &o.Progress.Resources[i]
				if r.Identity.Kind == "StatefulSet" && r.Action == "recreate" && (r.Status == "running" || r.Status == "retrying") {
					r.ReasonCode = "statefulset_recreation_incomplete"
				}
			}
		}
		o.Progress.Stop(o.Message)
		for i := range o.Progress.Resources {
			if o.Progress.Resources[i].Status == "skipped" || o.Progress.Resources[i].Status == "failed" {
				o.Progress.Resources[i].FinishedAt = o.FinishedAt
			}
		}
	}
}
