package syncer

import (
	"bytes"
	"github.com/justlab/justcd/services/backend/internal/core"
	"github.com/justlab/justcd/services/backend/internal/render"
)

// Compare both sides with the last managed manifest. This is informational:
// never infer who changed a field, or expose prior Secret values.
func changeOrigin(c core.Change, prior []byte) string {
	switch c.Kind {
	case core.Create:
		if len(prior) > 0 {
			return "missing"
		}
		return "new"
	case core.Delete:
		return "removed"
	}
	if len(prior) == 0 {
		return ""
	}
	live, baseline, err := render.ComparisonManifests(c.Before, prior, prior)
	if err != nil {
		return ""
	}
	old, desired, err := render.ComparisonManifests(prior, c.After, prior)
	if err != nil {
		return ""
	}
	drift, git := !bytes.Equal(live, baseline), !bytes.Equal(old, desired)
	switch {
	case drift && git:
		return "both"
	case git:
		return "git"
	case drift:
		return "drift"
	}
	return ""
}
