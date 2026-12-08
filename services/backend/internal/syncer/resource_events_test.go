package syncer

import (
	"testing"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/store"
)

func TestResourceEventsIncludeWhatTheResourceCreated(t *testing.T) {
	deployment := core.Identity{APIVersion: "apps/v1", Kind: "Deployment", Namespace: "ns", Name: "web"}
	observed := []store.ObservedResource{
		{Identity: deployment, UID: "d"},
		{Identity: core.Identity{Kind: "ReplicaSet", Namespace: "ns", Name: "web-1"}, UID: "rs", OwnerUIDs: []string{"d"}},
		{Identity: core.Identity{Kind: "Pod", Namespace: "ns", Name: "web-1-a"}, UID: "pod", OwnerUIDs: []string{"rs"}},
		{Identity: core.Identity{Kind: "Pod", Namespace: "ns", Name: "other"}, UID: "other"},
	}
	uids := descendantUIDs(observed, deployment)
	if len(uids) != 3 || uids["other"] {
		t.Fatalf("descendants = %v", uids)
	}
	event := func(uid, kind, name string) map[string]any {
		return map[string]any{"type": "Warning", "reason": "FailedCreate", "message": " quota ", "count": int64(3), "lastTimestamp": "2026-12-08T10:00:00Z",
			"source": map[string]any{"component": "replicaset-controller"}, "involvedObject": map[string]any{"uid": uid, "kind": kind, "name": name, "namespace": "ns"}}
	}
	got, ok := parseEvent(event("rs", "ReplicaSet", "web-1"), deployment, uids)
	if !ok || got.Reason != "FailedCreate" || got.Message != "quota" || got.Count != 3 || got.LastSeen == nil || got.Object.Kind != "ReplicaSet" || got.Source != "replicaset-controller" {
		t.Fatalf("event = %+v, ok %v", got, ok)
	}
	if _, ok := parseEvent(event("other", "Pod", "other"), deployment, uids); ok {
		t.Fatal("an unrelated pod's event was included")
	}
	// A resource that was never observed is matched by kind and name.
	if _, ok := parseEvent(event("x", "Deployment", "web"), deployment, map[string]bool{}); !ok {
		t.Fatal("event of an unobserved resource was dropped")
	}
}
