package store

import (
	"time"

	"github.com/justlab/justcd/services/backend/internal/apphealth"
)

// A just-applied rollout can still look Healthy from the previous pods, and a
// rollout that has not become healthy after rolloutHorizon is judged as it stands.
const (
	rolloutSettle  = 15 * time.Second
	rolloutHorizon = 10 * time.Minute
)

// RolloutVerification says whether a successful run actually landed: whether the
// application became healthy after Kubernetes accepted the changes.
type RolloutVerification struct {
	// Status is healthy, unhealthy, progressing, verifying, superseded or unknown.
	Status string `json:"status"`
	// Source is "gate" for a declared health gate, "observed" for the recorded health history.
	Source  string `json:"source"`
	Reason  string `json:"reason,omitempty"`
	Message string `json:"message,omitempty"`
	// At is when the verdict was reached: healthy, or the unhealthy state observed.
	At *time.Time `json:"at,omitempty"`
	// Resources lists the workloads that were not healthy.
	Resources []apphealth.ResourceAssessment `json:"resources,omitempty"`
}

type gateVerdict struct {
	Status     string
	Message    string
	FinishedAt *time.Time
}

// verifyRollout judges one successful run from its health gate, or else from the
// application's health transitions (oldest first) between the run's end and the
// next operation (end), looking at most rolloutHorizon ahead.
func verifyRollout(finished time.Time, end *time.Time, now time.Time, transitions []apphealth.Transition, gate *gateVerdict) *RolloutVerification {
	statusAt := func(at time.Time) *apphealth.Transition {
		var last *apphealth.Transition
		for i := range transitions {
			if transitions[i].ChangedAt.After(at) {
				break
			}
			last = &transitions[i]
		}
		return last
	}
	unhealthy := func(t *apphealth.Transition) []apphealth.ResourceAssessment {
		if t == nil {
			return nil
		}
		out := make([]apphealth.ResourceAssessment, 0)
		for _, resource := range t.Resources {
			if resource.Status != apphealth.Healthy {
				out = append(out, resource)
			}
		}
		return out
	}
	if gate != nil {
		v := &RolloutVerification{Source: "gate", Message: gate.Message, At: gate.FinishedAt}
		switch gate.Status {
		case "passed":
			v.Status = "healthy"
		case "failed":
			v.Status = "unhealthy"
			if gate.FinishedAt != nil {
				v.Resources = unhealthy(statusAt(*gate.FinishedAt))
			}
		case "pending":
			v.Status = "verifying"
		default:
			v.Status = "superseded"
		}
		return v
	}

	horizon := finished.Add(rolloutHorizon)
	open := end == nil
	evalAt := horizon
	if end != nil && end.Before(evalAt) {
		evalAt = *end
	}
	if now.Before(evalAt) {
		evalAt = now
	}
	still := open && now.Before(horizon)
	last := statusAt(evalAt)
	if last == nil {
		if still {
			return &RolloutVerification{Status: "verifying", Source: "observed"}
		}
		return &RolloutVerification{Status: "unknown", Source: "observed", Message: "No health was recorded for this rollout."}
	}
	v := &RolloutVerification{Source: "observed", Reason: last.Reason, Message: last.Message}
	changedAfter := last.ChangedAt.After(finished)
	if changedAfter {
		at := last.ChangedAt
		v.At = &at
	}
	switch last.Status {
	case apphealth.Healthy:
		// Healthy only from before the run may still be the previous pods.
		if !changedAfter && still && now.Before(finished.Add(rolloutSettle)) {
			v.Status = "verifying"
		} else {
			v.Status = "healthy"
			v.Reason, v.Message = "", ""
		}
	case apphealth.Degraded, apphealth.Missing:
		v.Resources = unhealthy(last)
		if still {
			v.Status = "verifying"
		} else {
			v.Status = "unhealthy"
		}
	case apphealth.Progressing:
		v.Resources = unhealthy(last)
		if still {
			v.Status = "verifying"
		} else {
			v.Status = "progressing"
		}
	default:
		v.Status = "unknown"
	}
	return v
}
