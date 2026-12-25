package syncer

import (
	"context"
	"reflect"
	"testing"

	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/kube"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	ktesting "k8s.io/client-go/testing"
)

func TestPreflightNeverWrites(t *testing.T) {
	live, _, c := recreationFixture(t)
	client := recreationClient(live)
	mapper := meta.NewDefaultRESTMapper([]schema.GroupVersion{{Group: "apps", Version: "v1"}})
	mapper.Add(live.GroupVersionKind(), meta.RESTScopeNamespace)
	clients := &kube.Clients{Dynamic: client, Mapper: mapper}
	input := planInput{Mapper: clients, NamespaceClients: map[string]*kube.Clients{"team": clients}}
	client.PrependReactor("create", "statefulsets", func(a ktesting.Action) (bool, runtime.Object, error) {
		opts := a.(interface{ GetCreateOptions() metav1.CreateOptions }).GetCreateOptions()
		if !reflect.DeepEqual(opts.DryRun, []string{metav1.DryRunAll}) {
			t.Fatal(opts)
		}
		return true, live, nil
	})
	client.PrependReactor("delete", "statefulsets", func(a ktesting.Action) (bool, runtime.Object, error) {
		opts := a.(ktesting.DeleteAction).GetDeleteOptions()
		if !reflect.DeepEqual(opts.DryRun, []string{metav1.DryRunAll}) || opts.Preconditions == nil || *opts.Preconditions.UID != "sts-old" || *opts.Preconditions.ResourceVersion != "10" {
			t.Fatal(opts)
		}
		return true, nil, nil
	})
	for _, kind := range []core.ChangeKind{core.Create, core.Delete} {
		c.Kind = kind
		if err := dryRunBoundary(context.Background(), input, c, core.Resource{Identity: c.Identity, Manifest: c.After}); err != nil {
			t.Fatal(err)
		}
	}
	if len(client.Actions()) != 2 {
		t.Fatal(client.Actions())
	}
}
