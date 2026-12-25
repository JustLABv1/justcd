package core

// PartialExclusions proposes a review draft only. Use the same references as
// rollout ordering, including indirect Secret producers. Unknown controllers,
// deletes, takeovers and replacements always need individual review.
func PartialExclusions(plan Plan) []Identity {
	if plan.Decommission || plan.Rollback != nil || len(plan.NamespaceCreations) > 0 || len(plan.Changes) < 2 || plan.ValidateChanges() == nil {
		return nil
	}
	held := map[string]bool{}
	// Guardrails evaluate the full rendered source, including exclusions.
	if plan.PolicyEvaluation.Authorize() != nil {
		return nil
	}
	var apply []Change
	for _, c := range plan.Changes {
		if c.Kind == Delete || c.RecreationRequired || c.Recreation != nil || c.ValidationBlocked != "" || c.Takeover || c.Identity.ClusterScoped || !partialKind(c.Identity) {
			held[c.Identity.Key()] = true
		}
		if c.Kind != Delete {
			apply = append(apply, c)
		}
	}
	for _, id := range plan.Selection.Resources {
		held[id.Key()] = true
	}
	// Include already excluded resources so references to them are visible.
	for _, c := range plan.Ignored {
		if held[c.Identity.Key()] && c.Kind != Delete {
			apply = append(apply, c)
		}
	}
	ordered, deps, err := orderChangePhase(apply, false)
	if err != nil {
		return nil
	}
	for _, c := range ordered {
		key := c.Identity.Key()
		for dep := range deps[key] {
			if held[dep] {
				held[key] = true
				break
			}
		}
	}
	var out []Identity
	for _, c := range plan.Changes {
		if held[c.Identity.Key()] {
			out = append(out, c.Identity)
		}
	}
	if len(out) == len(plan.Changes) {
		return nil
	}
	return out
}

func partialKind(id Identity) bool {
	switch id.APIVersion + "/" + id.Kind {
	case "v1/ConfigMap", "v1/Secret", "v1/ServiceAccount", "v1/Service", "apps/v1/Deployment", "apps/v1/StatefulSet", "apps/v1/DaemonSet", "batch/v1/CronJob", "batch/v1/Job":
		return true
	}
	return false
}
