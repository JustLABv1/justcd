package syncer

import (
	"context"
	"errors"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/kube"
	"github.com/justlab/justcd/services/backend/internal/store"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// ResourceEvent is one Kubernetes event about a resource or something it created.
type ResourceEvent struct {
	// Type is Normal or Warning.
	Type    string `json:"type"`
	Reason  string `json:"reason"`
	Message string `json:"message"`
	// Count is how often Kubernetes saw it; repeated events are folded into one.
	Count     int64      `json:"count"`
	FirstSeen *time.Time `json:"firstSeen,omitempty"`
	LastSeen  *time.Time `json:"lastSeen,omitempty"`
	// Source is the component that reported it, and the node when there is one.
	Source string `json:"source,omitempty"`
	// Object is what the event is about: the resource itself, or a ReplicaSet or Pod it owns.
	Object core.Identity `json:"object"`
}

// ResourceEvents reports why an event read did not return everything.
type ResourceEvents struct {
	Events []ResourceEvent `json:"events"`
	// Truncated is set when the namespace had more events than were read.
	Truncated bool `json:"truncated,omitempty"`
}

var ErrResourceNotInApplication = errors.New("the resource is not in a namespace of this application")

const resourceEventLimit = 1000

// ResourceEvents reads the events of one resource and of everything it created
// (a Deployment's ReplicaSets and Pods), newest first. Kubernetes keeps events
// for about an hour, so this is what is happening, not a history.
func (s *Service) ResourceEvents(ctx context.Context, app store.Application, identity core.Identity) (ResourceEvents, error) {
	bound := false
	for _, binding := range app.Namespaces {
		if binding.Namespace == identity.Namespace {
			bound = true
		}
	}
	if !bound || identity.Namespace == "" {
		return ResourceEvents{}, ErrResourceNotInApplication
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	cluster, err := s.Store.ClusterByID(ctx, app.ClusterID)
	if err != nil {
		return ResourceEvents{}, err
	}
	if parsed, err := url.Parse(cluster.APIServer); err == nil && strings.HasSuffix(parsed.Hostname(), ".invalid") {
		return ResourceEvents{Events: []ResourceEvent{}}, nil
	}
	observed, err := s.Store.ObservedResources(ctx, app.ID)
	if err != nil {
		return ResourceEvents{}, err
	}
	uids := descendantUIDs(observed, identity)
	stored, err := s.Store.NamespaceBinding(ctx, app.WorkspaceID, app.ClusterID, identity.Namespace)
	if err != nil {
		return ResourceEvents{}, err
	}
	credential := stored.CredentialID
	if credential == nil {
		if credential, err = s.Store.WorkspaceClusterCredential(ctx, app.WorkspaceID, app.ClusterID); err != nil {
			return ResourceEvents{}, err
		}
	}
	client, err := kube.ForWorkspaceBinding(ctx, s.Store, s.EncryptionKey, cluster, credential, false, app.WorkspaceID, identity.Namespace)
	if err != nil {
		return ResourceEvents{}, err
	}
	list, err := client.Dynamic.Resource(schema.GroupVersionResource{Version: "v1", Resource: "events"}).Namespace(identity.Namespace).List(ctx, metav1.ListOptions{Limit: resourceEventLimit})
	if err != nil {
		return ResourceEvents{}, err
	}
	out := ResourceEvents{Events: []ResourceEvent{}, Truncated: list.GetContinue() != ""}
	for _, item := range list.Items {
		if event, ok := parseEvent(item.Object, identity, uids); ok {
			out.Events = append(out.Events, event)
		}
	}
	sort.SliceStable(out.Events, func(i, j int) bool {
		a, b := out.Events[i].LastSeen, out.Events[j].LastSeen
		if a == nil || b == nil {
			return b == nil && a != nil
		}
		return a.After(*b)
	})
	if len(out.Events) > 100 {
		out.Events, out.Truncated = out.Events[:100], true
	}
	return out, nil
}

// descendantUIDs is the resource's UID and those of everything it owns, transitively.
func descendantUIDs(observed []store.ObservedResource, identity core.Identity) map[string]bool {
	uids := map[string]bool{}
	for _, item := range observed {
		if item.UID != "" && item.Identity.Kind == identity.Kind && item.Identity.Namespace == identity.Namespace && item.Identity.Name == identity.Name {
			uids[item.UID] = true
		}
	}
	for grew := len(uids) > 0; grew; {
		grew = false
		for _, item := range observed {
			if item.UID == "" || uids[item.UID] {
				continue
			}
			for _, owner := range item.OwnerUIDs {
				if uids[owner] {
					uids[item.UID], grew = true, true
					break
				}
			}
		}
	}
	return uids
}

// parseEvent reads a core/v1 Event when it is about the resource (by UID, or by
// kind and name when the resource was not observed) or one of its descendants.
func parseEvent(object map[string]any, identity core.Identity, uids map[string]bool) (ResourceEvent, bool) {
	str := func(fields ...string) string {
		value, _, _ := unstructured.NestedString(object, fields...)
		return value
	}
	involved := core.Identity{APIVersion: str("involvedObject", "apiVersion"), Kind: str("involvedObject", "kind"), Namespace: str("involvedObject", "namespace"), Name: str("involvedObject", "name")}
	uid := str("involvedObject", "uid")
	self := involved.Kind == identity.Kind && involved.Name == identity.Name
	if !uids[uid] && !(len(uids) == 0 && self) {
		return ResourceEvent{}, false
	}
	at := func(fields ...string) *time.Time {
		value := str(fields...)
		if value == "" {
			return nil
		}
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
			if parsed, err := time.Parse(layout, value); err == nil {
				return &parsed
			}
		}
		return nil
	}
	count, _, _ := unstructured.NestedInt64(object, "count")
	if series, ok, _ := unstructured.NestedInt64(object, "series", "count"); ok && series > count {
		count = series
	}
	if count == 0 {
		count = 1
	}
	first := at("firstTimestamp")
	last := at("series", "lastObservedTime")
	if last == nil {
		last = at("lastTimestamp")
	}
	if last == nil {
		last = at("eventTime")
	}
	if first == nil {
		first = at("eventTime")
	}
	component := str("source", "component")
	if component == "" {
		component = str("reportingComponent")
	}
	host := str("source", "host")
	if host == "" {
		host = str("reportingInstance")
	}
	source := component
	if host != "" && host != component {
		source = strings.TrimSpace(component + " on " + host)
	}
	return ResourceEvent{Type: str("type"), Reason: str("reason"), Message: strings.TrimSpace(str("message")), Count: count, FirstSeen: first, LastSeen: last, Source: source, Object: involved}, true
}
