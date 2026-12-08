package store

import (
	"testing"
	"time"

	"github.com/justlab/justcd/services/backend/internal/apphealth"
	"github.com/justlab/justcd/services/backend/internal/core"
)

func TestVerifyRollout(t *testing.T) {
	base := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	at := func(d time.Duration) time.Time { return base.Add(d) }
	tr := func(d time.Duration, status apphealth.Status) apphealth.Transition {
		return apphealth.Transition{Status: status, Reason: string(status), ChangedAt: at(d), Resources: []apphealth.ResourceAssessment{{Identity: core.Identity{Kind: "Deployment", Name: "web"}, Status: status}}}
	}
	later := at(2 * time.Hour)
	next := at(5 * time.Minute)
	for _, tc := range []struct {
		name        string
		transitions []apphealth.Transition
		end         *time.Time
		now         time.Time
		gate        *gateVerdict
		want        string
		resources   int
	}{
		{"became healthy", []apphealth.Transition{tr(-time.Hour, apphealth.Healthy), tr(10*time.Second, apphealth.Progressing), tr(40*time.Second, apphealth.Healthy)}, nil, later, nil, "healthy", 1},
		{"stayed healthy", []apphealth.Transition{tr(-time.Hour, apphealth.Healthy)}, nil, later, nil, "healthy", 1},
		{"degraded after rollout", []apphealth.Transition{tr(-time.Hour, apphealth.Healthy), tr(20*time.Second, apphealth.Degraded)}, nil, later, nil, "unhealthy", 1},
		{"never recovered from before", []apphealth.Transition{tr(-time.Hour, apphealth.Degraded)}, nil, later, nil, "unhealthy", 1},
		{"degraded only after the horizon", []apphealth.Transition{tr(-time.Hour, apphealth.Healthy), tr(time.Hour, apphealth.Degraded)}, nil, later, nil, "healthy", 1},
		{"still rolling out", []apphealth.Transition{tr(10*time.Second, apphealth.Progressing)}, nil, at(time.Minute), nil, "verifying", 1},
		{"superseded while progressing", []apphealth.Transition{tr(10*time.Second, apphealth.Progressing)}, &next, later, nil, "progressing", 1},
		{"stale healthy right after apply", []apphealth.Transition{tr(-time.Hour, apphealth.Healthy)}, nil, at(5 * time.Second), nil, "verifying", 1},
		{"no health record", nil, nil, later, nil, "unknown", 0},
		{"gate failed", []apphealth.Transition{tr(time.Minute, apphealth.Degraded)}, nil, later, &gateVerdict{Status: "failed", FinishedAt: ptrTime(at(2 * time.Minute))}, "unhealthy", 1},
		{"gate passed", nil, nil, later, &gateVerdict{Status: "passed"}, "healthy", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := verifyRollout(base, tc.end, tc.now, tc.transitions, tc.gate)
			if got.Status != tc.want || len(got.Resources) != tc.resources {
				t.Fatalf("got %s with %d resources, want %s with %d: %+v", got.Status, len(got.Resources), tc.want, tc.resources, got)
			}
		})
	}
}

func ptrTime(t time.Time) *time.Time { return &t }
