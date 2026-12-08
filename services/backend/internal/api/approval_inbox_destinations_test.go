package api

import (
	"reflect"
	"testing"

	"github.com/justlab/justcd/services/backend/internal/core"
)

func TestPlanDestinationsGroupsBindingsByCluster(t *testing.T) {
	names := map[string]string{"c1": "prod", "c2": "edge"}
	got := planDestinations([]core.Binding{
		{ClusterID: "c1", Namespace: "web"},
		{ClusterID: "c2", Namespace: "web"},
		{ClusterID: "c1", Namespace: "api"},
		{ClusterID: "c1", Namespace: "web"},
		{ClusterID: "c2", ClusterScope: true},
	}, func(id string) string { return names[id] })
	want := []approvalDestination{
		{ClusterID: "c1", ClusterName: "prod", Namespaces: []string{"web", "api"}},
		{ClusterID: "c2", ClusterName: "edge", Namespaces: []string{"web"}, ClusterScope: true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("destinations = %+v, want %+v", got, want)
	}
}
