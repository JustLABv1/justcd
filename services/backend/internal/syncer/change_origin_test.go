package syncer

import (
	"github.com/justlab/justcd/services/backend/internal/core"
	"testing"
)

func TestManagedChangeOrigin(t *testing.T) {
	old := []byte(`{"data":{"key":"old"}}`)
	next := []byte(`{"data":{"key":"new"}}`)
	for _, tc := range []struct {
		live, desired []byte
		want          string
	}{{old, next, "git"}, {next, old, "drift"}, {next, []byte(`{"data":{"key":"third"}}`), "both"}} {
		if got := changeOrigin(core.Change{Kind: core.Update, Before: tc.live, After: tc.desired}, old); got != tc.want {
			t.Fatal(got, tc.want)
		}
	}
}
