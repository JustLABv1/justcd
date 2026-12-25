package core

import (
	"encoding/json"
	"testing"
)

func TestPartialExclusionsKeepReferencesTogether(t *testing.T) {
	id := func(api, kind, name string) Identity {
		return Identity{ClusterID: "c", APIVersion: api, Kind: kind, Namespace: "team", Name: name}
	}
	config := Change{Identity: id("v1", "ConfigMap", "config"), Kind: Update, ValidationBlocked: "invalid"}
	workload := Change{Identity: id("apps/v1", "Deployment", "api"), Kind: Update, After: json.RawMessage(`{"spec":{"template":{"spec":{"volumes":[{"configMap":{"name":"config"}}]}}}}`)}
	other := Change{Identity: id("v1", "ConfigMap", "other"), Kind: Create}
	plan := Plan{Changes: []Change{workload, config, other}}
	held := PartialExclusions(plan)
	if len(held) != 2 || held[0] != workload.Identity || held[1] != config.Identity {
		t.Fatal(held)
	}
	plan.Changes = plan.Changes[:2]
	if len(PartialExclusions(plan)) != 0 {
		t.Fatal("empty partial plan offered")
	}
}
