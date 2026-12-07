package notifications

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestMattermostFormattingAndValidation(t *testing.T) {
	e := Event{SchemaVersion: 1, ID: "event-1", Type: "sync_failed", Severity: "error", WorkspaceID: "w", ApplicationID: "a", URL: "https://justcd.example/applications/a", OccurredAt: time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)}
	body, err := Body("mattermost", Config{Channel: "deployments", SenderName: "JustCD"}, e)
	if err != nil {
		t.Fatal(err)
	}
	var msg map[string]string
	if err := json.Unmarshal(body, &msg); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(msg["text"], "Sync failed") || !strings.Contains(msg["text"], "[Open in JustCD]("+e.URL+")") || msg["channel"] != "deployments" || msg["username"] != "JustCD" {
		t.Fatalf("%s", body)
	}
	if body, _ := Body("mattermost", Config{}, e); strings.Contains(string(body), "channel") || strings.Contains(string(body), "username") {
		t.Fatalf("empty overrides sent: %s", body)
	}
	if (Config{URL: "https://chat.example/hooks/abc"}).Validate("mattermost") != nil {
		t.Fatal("signing secret should be optional for Mattermost")
	}
	for _, c := range []Config{{URL: "http://chat.example/hooks/abc"}, {URL: "https://chat.example/hooks/abc", SigningSecret: "short"}, {URL: "https://chat.example/hooks/abc", Channel: "Bad Channel"}, {URL: "https://chat.example/hooks/abc", SenderName: "a\nb"}} {
		if c.Validate("mattermost") == nil {
			t.Fatalf("accepted %+v", c)
		}
	}
}

func TestTemplatePlaceholdersInsideStrings(t *testing.T) {
	e := Event{SchemaVersion: 1, ID: "event-1", Type: "drift", Severity: "warning", URL: `https://justcd.example/a?"x"`}
	body, err := Body("webhook", Config{Body: `{"text":"JustCD {{type}} ({{severity}}): {{url}}","title":{{type}},"raw":"{{event}}","event":{{event}},"literal":"\"{{unknown}}\""}`}, e)
	if err != nil {
		t.Fatalf("%s %v", body, err)
	}
	var out map[string]any
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	if out["text"] != `JustCD drift (warning): https://justcd.example/a?"x"` || out["title"] != "drift" || out["literal"] != `"{{unknown}}"` {
		t.Fatalf("%s", body)
	}
	if raw, ok := out["raw"].(string); !ok || !strings.Contains(raw, `"id":"event-1"`) {
		t.Fatalf("embedded event: %s", body)
	}
	if event, ok := out["event"].(map[string]any); !ok || event["id"] != "event-1" {
		t.Fatalf("raw event: %s", body)
	}
}

func TestAllowedNetworksReachPrivateMattermost(t *testing.T) {
	if _, err := ParseAllowedNetworks("10.0.0.0/8, nope"); err == nil {
		t.Fatal("accepted invalid network")
	}
	allowed, err := ParseAllowedNetworks(" 127.0.0.1 , 10.0.0.0/8,")
	if err != nil || len(allowed) != 2 {
		t.Fatal(allowed, err)
	}
	var got map[string]string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &got)
		if r.Header.Get("X-JustCD-Signature") != "" {
			t.Error("signature sent without a signing secret")
		}
		w.WriteHeader(200)
	}))
	defer server.Close()
	client := PublicClient(allowed...)
	defer client.CloseIdleConnections()
	client.Transport.(*http.Transport).TLSClientConfig.RootCAs = server.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	result := Deliver(context.Background(), client, "mattermost", Config{URL: server.URL + "/hooks/abc"}, Event{ID: "event-1", Type: "test", Severity: "info", URL: "https://justcd.example"}, "delivery-1")
	if result.Code != "delivered" || !strings.Contains(got["text"], "Test notification") {
		t.Fatalf("%+v %v", result, got)
	}
	blocked := PublicClient()
	defer blocked.CloseIdleConnections()
	if r := Deliver(context.Background(), blocked, "mattermost", Config{URL: server.URL + "/hooks/abc"}, Event{}, "id"); r.Code != "transport_failed" {
		t.Fatalf("private network not blocked by default: %+v", r)
	}
}

func TestReadableChatMessages(t *testing.T) {
	base := Event{SchemaVersion: 1, ID: "drift:p1", Severity: "warning", WorkspaceID: "69e8", WorkspaceName: "Production", ApplicationID: "705d", ApplicationName: "shop_*api*", URL: "https://justcd.example/applications/705d"}
	cases := []struct {
		typ     string
		details *Details
		want    []string
	}{
		{"drift", &Details{ChangeCount: 3, Revision: "abcdef1234567"}, []string{":warning: **Drift detected** · shop\\_\\*api\\*", "3 changes pending · revision abcdef1", "Workspace Production · [Open in JustCD](https://justcd.example/applications/705d)"}},
		{"approval_requested", &Details{ChangeCount: 1, RequiredApprovals: 2}, []string{"Drift awaiting approval", "1 change pending · 2 approvals required"}},
		{"unhealthy", &Details{HealthStatus: "Degraded", HealthReason: "CrashLoopBackOff"}, []string{"Application unhealthy", "health Degraded · CrashLoopBackOff"}},
		{"recovered", &Details{HealthStatus: "Healthy"}, []string{":white_check_mark: **Application recovered**"}},
		{"operation_completed", &Details{Status: "succeeded", OperationType: "sync"}, []string{":white_check_mark: **Sync succeeded**"}},
		{"rollback", &Details{Status: "failed", OperationType: "rollback"}, []string{"Rollback failed"}},
	}
	for _, tc := range cases {
		e := base
		e.Type, e.Details = tc.typ, tc.details
		body, err := Body("mattermost", Config{}, e)
		if err != nil {
			t.Fatal(err)
		}
		var msg map[string]string
		_ = json.Unmarshal(body, &msg)
		for _, want := range tc.want {
			if !strings.Contains(msg["text"], want) {
				t.Errorf("%s: missing %q in %q", tc.typ, want, msg["text"])
			}
		}
		for _, noise := range []string{"69e8", "705d`", "schema", e.ID} {
			if strings.Contains(msg["text"], noise) {
				t.Errorf("%s: chat text contains identifier noise %q: %q", tc.typ, noise, msg["text"])
			}
		}
	}
	// Without names (for example a deleted application) identifiers remain as a fallback.
	e := base
	e.Type, e.ApplicationName, e.WorkspaceName = "drift", "", ""
	if title, _ := Summary(e); title != "Drift detected" {
		t.Fatal(title)
	}
	body, _ := Body("telegram", Config{ChatID: "1"}, e)
	if !strings.Contains(string(body), "Drift detected: 705d") || !strings.Contains(string(body), "Workspace: 69e8") {
		t.Fatalf("%s", body)
	}
	// Names cannot break out of a Mattermost link or inject markup.
	e.ApplicationName = "x](https://evil.example)"
	body, _ = Body("mattermost", Config{}, e)
	if strings.Contains(string(body), "x](https://evil") {
		t.Fatalf("unescaped name: %s", body)
	}
}
