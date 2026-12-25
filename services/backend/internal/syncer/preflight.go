package syncer

import (
	"context"
	"errors"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/render"
	"github.com/justlab/justcd/services/backend/internal/store"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
)

type PreflightFinding struct {
	Identity core.Identity `json:"identity"`
	Reason   string        `json:"reason"`
}

// Preflight re-renders the exact selection without namespace bootstrap or
// inventory writes. Planning already exercises updates and replacements.
func (s *Service) Preflight(ctx context.Context, app store.Application, record store.PlanRecord) ([]PreflightFinding, error) {
	plan, desired, input, err := s.calculatePlanInput(ctx, app, record.Plan.Selection, true)
	if err != nil {
		return nil, err
	}
	if plan.Digest != record.Plan.Digest {
		return nil, store.ErrPlanNotCurrent
	}
	if _, err := core.OrderChanges(plan.Changes); err != nil {
		return nil, err
	}
	byKey := map[string]core.Resource{}
	for _, r := range desired {
		byKey[r.Identity.Key()] = r
	}
	results := make([]PreflightFinding, len(plan.Changes))
	err = forEachLimit(len(plan.Changes), input.concurrency(), func(i int) error {
		c := plan.Changes[i]
		// Namespace prerequisites already used the provisioning credential
		// during planning and have no corresponding desired resource.
		if c.Kind == core.Update || (c.Identity.Kind == "Namespace" && c.Identity.APIVersion == "v1" && input.MissingNamespaces[c.Identity.Name]) {
			return nil
		}
		if input.MissingNamespaces[c.Identity.Namespace] {
			results[i] = PreflightFinding{c.Identity, "Deferred until the namespace exists"}
			return nil
		}
		if err := dryRunBoundary(ctx, input, c, byKey[c.Identity.Key()]); err != nil {
			// Admission webhook messages can contain submitted values.
			reason := string(apierrors.ReasonForError(err))
			if reasons := kubernetesFailureCauses(err); len(reasons) > 0 && reasons[0].Field != "" {
				reason += " · " + reasons[0].Field
			}
			if reason == "" || reason == "Unknown" {
				reason = "Check API discovery, access and admission requirements"
			}
			results[i] = PreflightFinding{c.Identity, reason}
		}
		return ctx.Err()
	})
	if err != nil {
		return nil, err
	}
	findings := []PreflightFinding{}
	for _, r := range results {
		if r.Reason != "" {
			findings = append(findings, r)
		}
	}
	return findings, nil
}

func dryRunBoundary(ctx context.Context, input planInput, c core.Change, resource core.Resource) error {
	id := c.Identity
	mapping, err := input.Mapper.Mapper.RESTMapping(groupKind(id), groupVersion(id))
	if err != nil {
		return err
	}
	client, err := clientFor(input, id)
	if err != nil {
		return err
	}
	var rc dynamic.ResourceInterface = client.Dynamic.Resource(mapping.Resource)
	if mapping.Scope.Name() == "namespace" {
		rc = client.Dynamic.Resource(mapping.Resource).Namespace(id.Namespace)
	}
	dry := []string{metav1.DryRunAll}
	switch c.Kind {
	case core.Create:
		obj, err := render.NormalizedObject(resource)
		if err != nil {
			return err
		}
		obj.SetLabels(mergeOwnerLabel(obj.GetLabels(), input.Application.ID))
		_, err = rc.Create(ctx, obj, metav1.CreateOptions{DryRun: dry, FieldManager: "justcd/" + input.Application.ID})
		return err
	case core.Delete:
		uid, rv := types.UID(c.LiveUID), c.LiveResourceVersion
		if uid == "" || rv == "" {
			return errors.New("delete preconditions missing")
		}
		return rc.Delete(ctx, id.Name, metav1.DeleteOptions{DryRun: dry, Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &rv}})
	}
	return errors.New("unknown action")
}
