package syncer

import (
	"context"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/justlab/justcd/services/backend/internal/apphealth"
	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/kube"
	"github.com/justlab/justcd/services/backend/internal/store"
	"github.com/justlab/justcd/services/backend/internal/topology"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// ObserveTopology caches namespaced managed resources and their controller-created
// descendants. Reading requires read access, never write access.
func (s *Service) ObserveTopology(ctx context.Context, app store.Application, managed []store.ManagedResource) error {
	if len(managed) == 0 {
		return s.Store.ReplaceObservedResources(ctx, app.ID, nil)
	}
	cluster, err := s.Store.ClusterByID(ctx, app.ClusterID)
	if err != nil {
		return err
	}
	if parsed, err := url.Parse(cluster.APIServer); err == nil && strings.HasSuffix(parsed.Hostname(), ".invalid") {
		return errors.New("demo cluster is intentionally unreachable; showing sample observations")
	}
	known := map[string]bool{}
	managedUIDs := map[string]bool{}
	for _, item := range managed {
		if item.UID != "" {
			known[item.UID] = true
			managedUIDs[item.UID] = true
		}
	}
	if len(known) == 0 {
		return s.Store.ReplaceObservedResources(ctx, app.ID, nil)
	}
	all := []store.ObservedResource{}
	warnings := []string{}
	workspaceCredentialID, err := s.Store.WorkspaceClusterCredential(ctx, app.WorkspaceID, app.ClusterID)
	if err != nil {
		return err
	}
	for _, binding := range app.Namespaces {
		stored, err := s.Store.NamespaceBinding(ctx, app.WorkspaceID, app.ClusterID, binding.Namespace)
		if err != nil {
			return err
		}
		credentialID := stored.CredentialID
		if credentialID == nil {
			credentialID = workspaceCredentialID
		}
		client, err := kube.ForWorkspaceBinding(ctx, s.Store, s.EncryptionKey, cluster, credentialID, false, app.WorkspaceID, stored.Namespace)
		if err != nil {
			return err
		}
		// Workloads are listed below to discover descendants. Read the other
		// managed kinds individually, including operator readiness conditions.
		for _, tracked := range managed {
			identity := tracked.Identity
			if identity.Namespace != binding.Namespace || apphealth.SupportedKind(identity.Kind) || identity.Kind == "ReplicaSet" {
				continue
			}
			readCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
			mapping, readErr := client.Mapper.RESTMapping(groupKind(identity), groupVersion(identity))
			if readErr == nil {
				object, getErr := client.Dynamic.Resource(mapping.Resource).Namespace(identity.Namespace).Get(readCtx, identity.Name, metav1.GetOptions{})
				readErr = getErr
				if getErr == nil {
					object.SetAPIVersion(identity.APIVersion)
					object.SetKind(identity.Kind)
					all = append(all, observedObject(app.ClusterID, *object))
				}
			}
			cancel()
			if readErr != nil && !apierrors.IsNotFound(readErr) {
				warnings = append(warnings, fmt.Sprintf("cannot observe %s %s/%s", identity.Kind, identity.Namespace, identity.Name))
			}
		}
		for _, target := range []struct {
			gvr  schema.GroupVersionResource
			kind string
		}{
			{schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}, "Deployment"},
			{schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "statefulsets"}, "StatefulSet"},
			{schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "daemonsets"}, "DaemonSet"},
			{schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "replicasets"}, "ReplicaSet"},
			{schema.GroupVersionResource{Group: "batch", Version: "v1", Resource: "jobs"}, "Job"},
			{schema.GroupVersionResource{Version: "v1", Resource: "pods"}, "Pod"},
			{schema.GroupVersionResource{Version: "v1", Resource: "services"}, "Service"},
			{schema.GroupVersionResource{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"}, "Ingress"},
			{schema.GroupVersionResource{Group: "route.openshift.io", Version: "v1", Resource: "routes"}, "Route"},
		} {
			if target.kind == "Route" {
				_, mappingErr := client.Mapper.RESTMapping(schema.GroupKind{Group: "route.openshift.io", Kind: "Route"}, "v1")
				if meta.IsNoMatchError(mappingErr) {
					continue
				}
				if mappingErr != nil {
					warnings = append(warnings, fmt.Sprintf("cannot discover Route in %s", binding.Namespace))
					continue
				}
			}
			listCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
			result, listErr := client.Dynamic.Resource(target.gvr).Namespace(binding.Namespace).List(listCtx, metav1.ListOptions{Limit: 500})
			cancel()
			if listErr != nil {
				if target.kind == "Route" && apierrors.IsNotFound(listErr) {
					continue
				}
				warnings = append(warnings, fmt.Sprintf("cannot observe %s in %s", target.kind, binding.Namespace))
				continue
			}
			if result.GetContinue() != "" {
				warnings = append(warnings, fmt.Sprintf("more than 500 %s in %s; topology is partial", target.kind, binding.Namespace))
			}
			for _, object := range result.Items {
				object.SetAPIVersion(target.gvr.GroupVersion().String())
				object.SetKind(target.kind)
				all = append(all, observedObject(app.ClusterID, object))
			}
		}
	}
	selected := selectTopologyObservations(managed, all, managedUIDs)
	if err := s.Store.ReplaceObservedResources(ctx, app.ID, selected); err != nil {
		return err
	}
	if len(warnings) > 0 {
		return errors.New(strings.Join(warnings, "; "))
	}
	return nil
}

// Include networking resources connected to this app, not every namespace route.
// Reverse traversal is limited to traffic entry points; ownership stays directed.
func selectTopologyObservations(managed []store.ManagedResource, all []store.ObservedResource, managedUIDs map[string]bool) []store.ObservedResource {
	graph := topology.Build(nil, managed, all)
	selected := map[string]bool{}
	nodes := map[string]topology.Node{}
	for _, node := range graph.Nodes {
		nodes[node.ID] = node
	}
	for _, item := range all {
		if item.UID != "" && managedUIDs[item.UID] {
			selected[topology.ID(item.Identity)] = true
		}
	}
	for {
		added := false
		include := func(id string) {
			if !selected[id] {
				selected[id] = true
				added = true
			}
		}
		for _, edge := range graph.Edges {
			if selected[edge.From] && (edge.Relation == "owns" || edge.Relation == "routes to" || edge.Relation == "selects" && nodes[edge.To].Identity.Kind == "Pod") {
				include(edge.To)
			}
			if selected[edge.To] && (edge.Relation == "selects" || edge.Relation == "routes to" || edge.Relation == "owns" && nodes[edge.From].Identity.Kind == "Ingress") {
				include(edge.From)
			}
		}
		if !added {
			break
		}
	}
	result := []store.ObservedResource{}
	seen := map[string]bool{}
	for _, item := range all {
		id := topology.ID(item.Identity)
		if selected[id] && !seen[id] {
			result = append(result, item)
			seen[id] = true
		}
	}
	return result
}

// RefreshApplicationHealth stores a deterministic application-level condition
// from the latest managed-resource and descendant observations. Read failures
// are persisted as partial/unknown health instead of leaving a stale Healthy
// result in place.
func (s *Service) RefreshApplicationHealth(ctx context.Context, app store.Application) error {
	// Serialize all observation paths across API requests and backend replicas.
	conn, err := s.Store.DB.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	var locked bool
	if err := conn.QueryRowContext(ctx, `SELECT pg_try_advisory_lock(7417,hashtext($1))`, app.ID).Scan(&locked); err != nil {
		return err
	}
	if !locked {
		return nil // Another observer is publishing a fresh snapshot.
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := conn.ExecContext(cleanup, `SELECT pg_advisory_unlock(7417,hashtext($1))`, app.ID); err != nil {
			_ = conn.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()
	// Multiple viewers share an observation rather than each listing the cluster.
	app, err = s.Store.ApplicationByID(ctx, app.ID)
	if err != nil {
		return err
	}
	if app.HealthCondition.ObservedAt != nil && time.Since(*app.HealthCondition.ObservedAt) < 10*time.Second {
		return nil
	}
	managed, err := s.Store.ManagedResources(ctx, app.ID)
	if err != nil {
		return err
	}
	observeErr := s.ObserveTopology(ctx, app, managed)
	// An observation deadline must not also prevent publishing its failure.
	// Persist the partial/unknown condition with a short, separate DB-only budget.
	publicationCtx := ctx
	if ctx.Err() != nil {
		var cancel context.CancelFunc
		publicationCtx, cancel = context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		observeErr = errors.Join(observeErr, ctx.Err())
	}
	observed, err := s.Store.ObservedResources(publicationCtx, app.ID)
	if err != nil {
		return err
	}
	identities := make([]core.Identity, 0, len(managed))
	for _, item := range managed {
		identities = append(identities, item.Identity)
	}
	resources := make([]apphealth.Observation, 0, len(observed))
	for _, item := range observed {
		resources = append(resources, apphealth.Observation{
			Identity:  item.Identity,
			Source:    item.Source,
			Phase:     item.Phase,
			Readiness: item.Readiness,
			Details:   item.HealthSummary,
		})
	}
	warnings := []string{}
	if observeErr != nil && !strings.Contains(observeErr.Error(), "demo cluster is intentionally unreachable") {
		warnings = append(warnings, "Some Kubernetes resources could not be read; health may be partial.")
	}
	condition := apphealth.Evaluate(identities, resources, warnings, app.AutoSyncPaused || app.ClusterSyncPaused || app.PausedAt != nil || app.Decommissioning, time.Now().UTC())
	if err := s.Store.RecordApplicationHealthCondition(publicationCtx, app.ID, condition); err != nil {
		return err
	}
	return observeErr
}

func observedObject(clusterID string, object unstructured.Unstructured) store.ObservedResource {
	owners := make([]string, 0, len(object.GetOwnerReferences()))
	for _, owner := range object.GetOwnerReferences() {
		owners = append(owners, string(owner.UID))
	}
	phase, _, _ := unstructured.NestedString(object.Object, "status", "phase")
	details := observedHealthSummary(object)
	readiness := ""
	if object.GetKind() == "Pod" {
		for _, condition := range details.Conditions {
			if condition.Type != "Ready" {
				continue
			}
			switch condition.Status {
			case "True":
				readiness = "Ready"
			case "False":
				readiness = "Not ready"
			case "Unknown":
				readiness = "Unknown"
			}
			break
		}
	}
	topologySpec, _ := json.Marshal(topology.ObservationSpec(object.GetKind(), object.Object))
	return store.ObservedResource{
		Identity: coreIdentity(clusterID, object), UID: string(object.GetUID()), ResourceVersion: object.GetResourceVersion(),
		Labels: object.GetLabels(), OwnerUIDs: owners, Phase: phase, Readiness: readiness, HealthSummary: details, Source: "kubernetes", ObservedAt: time.Now().UTC(),
		TopologySpec: topologySpec,
	}
}

func observedHealthSummary(object unstructured.Unstructured) apphealth.ResourceDetails {
	details := apphealth.ResourceDetails{Generation: object.GetGeneration(), Conditions: []apphealth.KubernetesCondition{}}
	_, details.StatusObserved, _ = unstructured.NestedMap(object.Object, "status")
	conditions, _, _ := unstructured.NestedSlice(object.Object, "status", "conditions")
	for _, raw := range conditions {
		if len(details.Conditions) >= 32 {
			break
		}
		condition, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		typ, _ := condition["type"].(string)
		status, _ := condition["status"].(string)
		if typ == "" || status == "" {
			continue
		}
		item := apphealth.KubernetesCondition{Type: boundedStatusText(typ, 128), Status: boundedStatusText(status, 32)}
		if reason, ok := condition["reason"].(string); ok {
			item.Reason = boundedStatusText(reason, 256)
		}
		if message, ok := condition["message"].(string); ok {
			item.Message = boundedStatusText(message, 2048)
		}
		if rawTime, ok := condition["lastTransitionTime"].(string); ok {
			if parsed, err := time.Parse(time.RFC3339Nano, rawTime); err == nil {
				parsed = parsed.UTC()
				item.LastTransitionTime = &parsed
			}
		}
		if generation, ok := condition["observedGeneration"].(int64); ok {
			item.ObservedGeneration = &generation
		}
		details.Conditions = append(details.Conditions, item)
	}

	switch object.GetKind() {
	case "VaultStaticSecret":
		if strings.HasPrefix(object.GetAPIVersion(), "secrets.hashicorp.com/") {
			details.LastReconciledGeneration = nestedInt64(object.Object, "status", "lastGeneration")
		}
	case "SGCluster":
		if strings.HasPrefix(object.GetAPIVersion(), "stackgres.io/") {
			details.DesiredInstances = nestedInt64(object.Object, "spec", "instances")
			details.CurrentInstances = nestedInt64(object.Object, "status", "instances")
		}
	case "Deployment", "StatefulSet":
		details.Containers = templateContainers(object.Object, "spec", "template", "spec")
		details.DesiredReplicas = nestedInt64(object.Object, "spec", "replicas")
		details.ReadyReplicas = nestedInt64(object.Object, "status", "readyReplicas")
		details.UpdatedReplicas = nestedInt64(object.Object, "status", "updatedReplicas")
		details.AvailableReplicas = nestedInt64(object.Object, "status", "availableReplicas")
	case "DaemonSet":
		details.Containers = templateContainers(object.Object, "spec", "template", "spec")
		details.DesiredScheduled = nestedInt64(object.Object, "status", "desiredNumberScheduled")
		details.NumberScheduled = nestedInt64(object.Object, "status", "currentNumberScheduled")
		details.UpdatedScheduled = nestedInt64(object.Object, "status", "updatedNumberScheduled")
		details.NumberReady = nestedInt64(object.Object, "status", "numberReady")
		details.NumberAvailable = nestedInt64(object.Object, "status", "numberAvailable")
		details.NumberMisscheduled = nestedInt64(object.Object, "status", "numberMisscheduled")
	case "ReplicaSet":
		details.Containers = templateContainers(object.Object, "spec", "template", "spec")
	case "CronJob":
		details.Containers = templateContainers(object.Object, "spec", "jobTemplate", "spec", "template", "spec")
	case "Job":
		details.Containers = templateContainers(object.Object, "spec", "template", "spec")
		details.Completions = nestedInt64(object.Object, "spec", "completions")
		details.Active = nestedInt64(object.Object, "status", "active")
		details.Succeeded = nestedInt64(object.Object, "status", "succeeded")
		details.Failed = nestedInt64(object.Object, "status", "failed")
		details.Suspended, _, _ = unstructured.NestedBool(object.Object, "spec", "suspend")
	case "Pod":
		details.FailureReason, details.FailureMessage = podContainerFailure(object.Object)
		details.Terminating = object.GetDeletionTimestamp() != nil
		containers, _, _ := unstructured.NestedSlice(object.Object, "spec", "containers")
		details.TotalContainers = len(containers)
		details.Containers = podContainers(object.Object)
		for _, field := range []string{"initContainerStatuses", "containerStatuses"} {
			statuses, _, _ := unstructured.NestedSlice(object.Object, "status", field)
			for _, raw := range statuses {
				status, ok := raw.(map[string]any)
				if !ok {
					continue
				}
				restarts, _, _ := unstructured.NestedInt64(status, "restartCount")
				details.RestartCount += restarts
				ready, _, _ := unstructured.NestedBool(status, "ready")
				if field == "containerStatuses" && ready {
					details.ReadyContainers++
				}
				if reason, found, _ := unstructured.NestedString(status, "state", "waiting", "reason"); found && details.WaitingReason == "" {
					details.WaitingReason = boundedStatusText(reason, 256)
				}
			}
		}
	}
	return details
}

const maxContainers = 32

// templateContainers lists the images a workload's pod template asks for.
func templateContainers(object map[string]any, podSpecPath ...string) []apphealth.ContainerDetails {
	var result []apphealth.ContainerDetails
	for _, field := range []string{"initContainers", "containers"} {
		items, _, _ := unstructured.NestedSlice(object, append(append([]string{}, podSpecPath...), field)...)
		for _, raw := range items {
			spec, ok := raw.(map[string]any)
			if !ok || len(result) >= maxContainers {
				continue
			}
			name, _ := spec["name"].(string)
			image, _ := spec["image"].(string)
			result = append(result, apphealth.ContainerDetails{Name: boundedStatusText(name, 128), Image: boundedStatusText(image, 512), Init: field == "initContainers"})
		}
	}
	return result
}

// podContainers joins each container's declared image with its observed status.
func podContainers(object map[string]any) []apphealth.ContainerDetails {
	result := templateContainers(object, "spec")
	for _, field := range []string{"initContainerStatuses", "containerStatuses"} {
		statuses, _, _ := unstructured.NestedSlice(object, "status", field)
		for _, raw := range statuses {
			status, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			name, _ := status["name"].(string)
			for i := range result {
				if result[i].Name != boundedStatusText(name, 128) || result[i].Init != (field == "initContainerStatuses") {
					continue
				}
				result[i].Ready, _, _ = unstructured.NestedBool(status, "ready")
				result[i].RestartCount, _, _ = unstructured.NestedInt64(status, "restartCount")
				for _, state := range []string{"running", "waiting", "terminated"} {
					if _, found, _ := unstructured.NestedMap(status, "state", state); found {
						result[i].State = state
						reason, _, _ := unstructured.NestedString(status, "state", state, "reason")
						result[i].Reason = boundedStatusText(reason, 256)
					}
				}
			}
		}
	}
	return result
}

func nestedInt64(object map[string]any, fields ...string) *int64 {
	value, found, err := unstructured.NestedInt64(object, fields...)
	if err != nil || !found {
		return nil
	}
	return &value
}

func podContainerFailure(object map[string]any) (string, string) {
	for _, field := range []string{"initContainerStatuses", "containerStatuses"} {
		statuses, _, _ := unstructured.NestedSlice(object, "status", field)
		for _, raw := range statuses {
			status, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			if reason, found, _ := unstructured.NestedString(status, "state", "waiting", "reason"); found && isContainerFailure(reason) {
				message, _, _ := unstructured.NestedString(status, "state", "waiting", "message")
				return boundedStatusText(reason, 256), boundedStatusText(message, 2048)
			}
			if exitCode, found, _ := unstructured.NestedInt64(status, "state", "terminated", "exitCode"); found && exitCode != 0 {
				reason, _, _ := unstructured.NestedString(status, "state", "terminated", "reason")
				message, _, _ := unstructured.NestedString(status, "state", "terminated", "message")
				if reason == "" {
					reason = "ContainerTerminated"
				}
				return boundedStatusText(reason, 256), boundedStatusText(message, 2048)
			}
		}
	}
	return "", ""
}

func isContainerFailure(reason string) bool {
	switch reason {
	case "CrashLoopBackOff", "ImagePullBackOff", "ErrImagePull", "CreateContainerConfigError", "RunContainerError", "InvalidImageName", "CreateContainerError":
		return true
	default:
		return false
	}
}

func boundedStatusText(value string, limit int) string {
	value = strings.TrimSpace(value)
	runes := []rune(value)
	if len(runes) > limit {
		return string(runes[:limit]) + "…"
	}
	return value
}

func coreIdentity(clusterID string, object unstructured.Unstructured) core.Identity {
	return core.Identity{ClusterID: clusterID, APIVersion: object.GetAPIVersion(), Kind: object.GetKind(), Namespace: object.GetNamespace(), Name: object.GetName(), ClusterScoped: object.GetNamespace() == ""}
}
