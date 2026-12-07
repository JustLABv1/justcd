// Package notifications formats allowlisted events and delivers them outside reconciliation.
package notifications

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/mail"
	"net/netip"
	"net/smtp"
	"net/textproto"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type Event struct {
	SchemaVersion   int       `json:"schemaVersion"`
	ID              string    `json:"id"`
	Type            string    `json:"type"`
	Severity        string    `json:"severity"`
	WorkspaceID     string    `json:"workspaceId"`
	WorkspaceName   string    `json:"workspaceName,omitempty"`
	ApplicationID   string    `json:"applicationId,omitempty"`
	ApplicationName string    `json:"applicationName,omitempty"`
	ResourceID      string    `json:"resourceId,omitempty"`
	OccurredAt      time.Time `json:"occurredAt"`
	URL             string    `json:"url"`
	Details         *Details  `json:"details,omitempty"`
}

// Details is an allowlist of counters and enum codes captured with the event. Adding a field here
// is a payload contract change: never add manifests, diffs, error text or credentials.
type Details struct {
	ChangeCount       int    `json:"changeCount,omitempty"`
	RequiredApprovals int    `json:"requiredApprovals,omitempty"`
	Revision          string `json:"revision,omitempty"`
	Status            string `json:"status,omitempty"`
	OperationType     string `json:"operationType,omitempty"`
	HealthStatus      string `json:"healthStatus,omitempty"`
	HealthReason      string `json:"healthReason,omitempty"`
	HealthGate        bool   `json:"healthGate,omitempty"`
}

// Summary returns the human headline and one detail line shared by every chat and email format.
func Summary(e Event) (title, detail string) {
	d := Details{}
	if e.Details != nil {
		d = *e.Details
	}
	operation := map[string]string{"sync": "Sync", "rollback": "Rollback", "resource_action": "Resource action"}[d.OperationType]
	if operation == "" {
		operation = "Sync"
	}
	var parts []string
	changes := func() {
		if d.ChangeCount == 1 {
			parts = append(parts, "1 change pending")
		} else if d.ChangeCount > 1 {
			parts = append(parts, fmt.Sprintf("%d changes pending", d.ChangeCount))
		}
	}
	revision := func() {
		if d.Revision != "" {
			parts = append(parts, "revision "+shortRevision(d.Revision))
		}
	}
	switch e.Type {
	case "drift":
		title = "Drift detected"
		changes()
		revision()
	case "approval_requested":
		title = "Drift awaiting approval"
		changes()
		if d.RequiredApprovals == 1 {
			parts = append(parts, "1 approval required")
		} else if d.RequiredApprovals > 1 {
			parts = append(parts, fmt.Sprintf("%d approvals required", d.RequiredApprovals))
		}
		revision()
	case "sync_failed":
		title = operation + " failed"
	case "operation_completed":
		title = operation + " " + map[string]string{"succeeded": "succeeded", "cancelled": "cancelled", "failed": "failed"}[d.Status]
		if d.Status == "" {
			title = operation + " completed"
		}
	case "rollback":
		title = "Rollback " + map[string]string{"succeeded": "succeeded", "cancelled": "cancelled", "failed": "failed"}[d.Status]
		if d.Status == "" {
			title = "Rollback completed"
		}
	case "unhealthy":
		title = "Application unhealthy"
		if d.HealthGate {
			parts = append(parts, "post-deployment health gate failed")
		}
		if d.HealthStatus != "" {
			parts = append(parts, "health "+d.HealthStatus)
		}
		if d.HealthReason != "" {
			parts = append(parts, d.HealthReason)
		}
	case "recovered":
		title = "Application recovered"
		if d.HealthStatus != "" {
			parts = append(parts, "health "+d.HealthStatus)
		}
	case "test":
		title = "Test notification"
		parts = append(parts, "This destination is configured correctly.")
	default:
		title = strings.ReplaceAll(e.Type, "_", " ")
	}
	return strings.TrimSpace(title), strings.Join(parts, " · ")
}

func shortRevision(r string) string {
	if len(r) > 7 {
		return r[:7]
	}
	return r
}

// subject names the application, falling back to the workspace for workspace-wide events.
func subject(e Event) (application, workspace string) {
	application, workspace = e.ApplicationName, e.WorkspaceName
	if application == "" {
		application = e.ApplicationID
	}
	if workspace == "" {
		workspace = e.WorkspaceID
	}
	return application, workspace
}

var icons = map[bool]map[string]string{
	false: {"error": ":red_circle:", "warning": ":warning:", "ok": ":white_check_mark:", "info": ":information_source:"},
	true:  {"error": "🔴", "warning": "⚠️", "ok": "✅", "info": "ℹ️"},
}

func icon(e Event, emoji bool) string {
	key := e.Severity
	if e.Type == "recovered" || (e.Type == "operation_completed" || e.Type == "rollback") && e.Details != nil && e.Details.Status == "succeeded" {
		key = "ok"
	}
	if v, ok := icons[emoji][key]; ok {
		return v
	}
	return icons[emoji]["info"]
}

var markdownSpecial = strings.NewReplacer(`\`, `\\`, "*", `\*`, "_", `\_`, "`", "\\`", "[", `\[`, "]", `\]`, "<", `\<`, ">", `\>`, "#", `\#`, "|", `\|`, "~", `\~`, "\n", " ", "\r", " ")

// Slack mrkdwn has no backslash escapes; only &, < and > are control characters.
var slackSpecial = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\n", " ", "\r", " ")

// chatText renders Mattermost/Slack-style markdown: headline, details, context and link.
func chatText(e Event, bold string, escape *strings.Replacer, link func(label, url string) string) string {
	title, detail := Summary(e)
	app, workspace := subject(e)
	lines := []string{icon(e, false) + " " + bold + escape.Replace(title) + bold}
	if e.Type != "test" || e.ApplicationID != "" {
		lines[0] += " · " + escape.Replace(app)
	}
	if detail != "" {
		lines = append(lines, escape.Replace(detail))
	}
	lines = append(lines, "Workspace "+escape.Replace(workspace)+" · "+link("Open in JustCD", e.URL))
	return strings.Join(lines, "\n")
}

// plainText renders Telegram and email bodies without markup.
func plainText(e Event, emoji bool) string {
	title, detail := Summary(e)
	app, workspace := subject(e)
	head := title
	if emoji {
		head = icon(e, true) + " " + head
	}
	if e.ApplicationID != "" {
		head += ": " + app
	}
	lines := []string{head}
	if detail != "" {
		lines = append(lines, detail)
	}
	return strings.Join(append(lines, "Workspace: "+workspace, e.URL), "\n")
}

var EventTypes = []string{"drift", "approval_requested", "sync_failed", "unhealthy", "operation_completed", "rollback", "test"}

func Severity(s string) int {
	switch s {
	case "info":
		return 1
	case "warning":
		return 2
	case "error":
		return 3
	}
	return 0
}
func Routes(events []string, minimum string, e Event) bool {
	if Severity(e.Severity) < Severity(minimum) {
		return false
	}
	for _, t := range events {
		if t == e.Type {
			return true
		}
	}
	return false
}

// Config is encrypted as a single value. Never return it in destination or delivery responses.
type Config struct {
	BotToken        string            `json:"botToken,omitempty"`
	ChatID          string            `json:"chatId,omitempty"`
	MessageThreadID int               `json:"messageThreadId,omitempty"`
	URL             string            `json:"url,omitempty"`
	Method          string            `json:"method,omitempty"`
	Headers         map[string]string `json:"headers,omitempty"`
	Body            string            `json:"body,omitempty"`
	SigningSecret   string            `json:"signingSecret,omitempty"`
	Channel         string            `json:"channel,omitempty"`
	SenderName      string            `json:"senderName,omitempty"`
	SMTPHost        string            `json:"smtpHost,omitempty"`
	SMTPPort        int               `json:"smtpPort,omitempty"`
	Username        string            `json:"username,omitempty"`
	Password        string            `json:"password,omitempty"`
	From            string            `json:"from,omitempty"`
	To              []string          `json:"to,omitempty"`
}

func (c Config) Validate(provider string) error {
	switch provider {
	case "telegram":
		if !regexp.MustCompile(`^[0-9]+:[A-Za-z0-9_-]{20,200}$`).MatchString(c.BotToken) {
			return errors.New("a valid Telegram bot token is required")
		}
		if len(c.ChatID) > 128 || !regexp.MustCompile(`^(-?[0-9]+|@[A-Za-z0-9_]+)$`).MatchString(c.ChatID) || c.MessageThreadID < 0 {
			return errors.New("a numeric chat ID or @channel name and optional positive topic ID are required")
		}
	case "email":
		if c.SMTPHost == "" || strings.ContainsAny(c.SMTPHost, "\r\n/: ") || c.SMTPPort < 1 || c.SMTPPort > 65535 || len(c.To) == 0 || len(c.To) > 30 {
			return errors.New("SMTP host, port, from and recipients are required")
		}
		for _, a := range append(append([]string{}, c.To...), c.From) {
			if strings.ContainsAny(a, "\r\n") {
				return errors.New("invalid email address")
			}
			if _, err := mail.ParseAddress(a); err != nil {
				return errors.New("invalid email address")
			}
		}
	case "mattermost":
		if err := validHTTPSURL(c.URL); err != nil {
			return err
		}
		if len(c.Channel) > 64 || !regexp.MustCompile(`^(@?[a-z0-9._-]+)?$`).MatchString(c.Channel) {
			return errors.New("channel must be a Mattermost channel name or @username")
		}
		if len(c.SenderName) > 64 || strings.ContainsAny(c.SenderName, "\r\n") {
			return errors.New("sender name must be at most 64 characters on one line")
		}
		// The incoming webhook URL is the credential; a signing secret only helps custom receivers.
		if c.SigningSecret != "" && len(c.SigningSecret) < 32 {
			return errors.New("signing secret must contain at least 32 characters")
		}
	case "webhook", "slack", "teams":
		if err := validHTTPSURL(c.URL); err != nil {
			return err
		}
		method := c.Method
		if method == "" {
			method = "POST"
		}
		if method != "POST" && method != "PUT" && method != "PATCH" {
			return errors.New("method must be POST, PUT or PATCH")
		}
		if len(c.Body) > 65536 || len(c.Headers) > 30 {
			return errors.New("webhook configuration too large")
		}
		for k, v := range c.Headers {
			if !validHeader(k) || strings.ContainsAny(v, "\r\n") {
				return errors.New("invalid header")
			}
			switch strings.ToLower(k) {
			case "host", "content-length", "connection", "transfer-encoding", "idempotency-key", "x-justcd-signature", "x-justcd-event-id", "x-justcd-timestamp":
				return errors.New("reserved header")
			}
		}
		if len(c.SigningSecret) < 32 {
			return errors.New("signing secret must contain at least 32 characters")
		}
	default:
		return errors.New("unsupported provider")
	}
	return nil
}
func validHTTPSURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return errors.New("an HTTPS URL without embedded credentials is required")
	}
	return nil
}
func validHeader(k string) bool {
	if k == "" {
		return false
	}
	for _, b := range []byte(k) {
		if !(b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b >= '0' && b <= '9' || strings.ContainsRune("!#$%&'*+-.^_`|~", rune(b))) {
			return false
		}
	}
	return true
}
func Body(provider string, c Config, e Event) ([]byte, error) {
	title, detail := Summary(e)
	app, workspace := subject(e)
	switch provider {
	case "telegram":
		data := map[string]any{"chat_id": c.ChatID, "text": plainText(e, true), "link_preview_options": map[string]bool{"is_disabled": true}}
		if c.MessageThreadID > 0 {
			data["message_thread_id"] = c.MessageThreadID
		}
		return json.Marshal(data)
	case "slack":
		text := chatText(e, "*", slackSpecial, func(label, u string) string { return "<" + u + "|" + label + ">" })
		return json.Marshal(map[string]any{"text": text, "metadata": map[string]any{"event_type": "justcd_v1", "event_payload": e}})
	case "mattermost":
		data := map[string]any{"text": chatText(e, "**", markdownSpecial, func(label, u string) string { return "[" + label + "](" + u + ")" })}
		if c.Channel != "" {
			data["channel"] = c.Channel
		}
		if c.SenderName != "" {
			data["username"] = c.SenderName
		}
		return json.Marshal(data)
	case "teams":
		facts := []any{}
		for _, fact := range [][2]string{{"Application", app}, {"Workspace", workspace}, {"Details", detail}, {"Severity", e.Severity}, {"Occurred", e.OccurredAt.UTC().Format(time.RFC3339)}, {"Event ID", e.ID}} {
			if fact[1] != "" && (fact[0] != "Application" || e.ApplicationID != "") {
				facts = append(facts, map[string]string{"title": fact[0], "value": fact[1]})
			}
		}
		headline := title
		if e.ApplicationID != "" {
			headline += ": " + app
		}
		return json.Marshal(map[string]any{"type": "message", "attachments": []any{map[string]any{"contentType": "application/vnd.microsoft.card.adaptive", "content": map[string]any{"type": "AdaptiveCard", "version": "1.2", "body": []any{map[string]any{"type": "TextBlock", "text": headline, "weight": "Bolder", "wrap": true}, map[string]any{"type": "FactSet", "facts": facts}}, "actions": []any{map[string]any{"type": "Action.OpenUrl", "title": "Open in JustCD", "url": e.URL}}}}}})
	}
	if c.Body != "" {
		body := renderTemplate(c.Body, e)
		if !json.Valid([]byte(body)) {
			return nil, errors.New("invalid JSON body template")
		}
		return []byte(body), nil
	}
	return json.Marshal(e)
}

// renderTemplate substitutes placeholders by JSON context. Outside a string, {{event}} is raw JSON and
// scalars are complete JSON strings. Inside a string literal, values are escaped without quotes, so
// {"text":"JustCD {{type}}: {{url}}"} works for chat webhooks. Only the template is scanned, never values.
func renderTemplate(template string, e Event) string {
	raw, _ := json.Marshal(e)
	title, summary := Summary(e)
	values := map[string]string{"event": string(raw), "id": e.ID, "type": e.Type, "severity": e.Severity, "url": e.URL, "workspaceId": e.WorkspaceID, "workspaceName": e.WorkspaceName, "applicationId": e.ApplicationID, "applicationName": e.ApplicationName, "resourceId": e.ResourceID, "title": title, "summary": summary}
	var out strings.Builder
	inString, escaped := false, false
	for i := 0; i < len(template); {
		if strings.HasPrefix(template[i:], "{{") && !escaped {
			if end := strings.Index(template[i+2:], "}}"); end >= 0 {
				if v, ok := values[template[i+2:i+2+end]]; ok {
					quoted, _ := json.Marshal(v)
					switch {
					case inString:
						out.Write(quoted[1 : len(quoted)-1])
					case template[i+2:i+2+end] == "event":
						out.WriteString(v)
					default:
						out.Write(quoted)
					}
					i += end + 4
					continue
				}
			}
		}
		ch := template[i]
		switch {
		case escaped:
			escaped = false
		case inString && ch == '\\':
			escaped = true
		case ch == '"':
			inString = !inString
		}
		out.WriteByte(ch)
		i++
	}
	return out.String()
}
func Signature(secret, timestamp string, body []byte) string {
	h := hmac.New(sha256.New, []byte(secret))
	h.Write([]byte(timestamp + "."))
	h.Write(body)
	return "v1=" + hex.EncodeToString(h.Sum(nil))
}

// ParseAllowedNetworks reads a comma-separated list of CIDR prefixes or single IP addresses.
func ParseAllowedNetworks(raw string) ([]netip.Prefix, error) {
	var prefixes []netip.Prefix
	for _, item := range strings.Split(raw, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		if !strings.Contains(item, "/") {
			addr, err := netip.ParseAddr(item)
			if err != nil {
				return nil, fmt.Errorf("invalid network %q", item)
			}
			prefixes = append(prefixes, netip.PrefixFrom(addr.Unmap(), addr.Unmap().BitLen()))
			continue
		}
		p, err := netip.ParsePrefix(item)
		if err != nil {
			return nil, fmt.Errorf("invalid network %q", item)
		}
		prefixes = append(prefixes, p.Masked())
	}
	return prefixes, nil
}

func destinationAllowed(ip net.IP, allowed []netip.Prefix) bool {
	if addr, ok := netip.AddrFromSlice(ip); ok {
		addr = addr.Unmap()
		for _, p := range allowed {
			if p.Contains(addr) {
				return true
			}
		}
	}
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !ip.IsLoopback() && !ip.IsLinkLocalUnicast()
}

// PublicClient prevents redirects, DNS rebinding and access to private/link-local services.
// allowed explicitly opts operator-chosen networks (for example a self-hosted chat server) back in.
func PublicClient(allowed ...netip.Prefix) *http.Client {
	return &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }, Transport: &http.Transport{TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12}, DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return nil, err
		}
		if len(ips) == 0 {
			return nil, errors.New("no address")
		}
		for _, ip := range ips {
			if !destinationAllowed(ip.IP, allowed) {
				return nil, errors.New("non-public destination")
			}
		}
		return (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ips[0].IP.String(), port))
	}}}
}

// Result contains only safe diagnostics. Remote response bodies and errors may contain credentials.
type Result struct {
	StatusCode int
	Retry      bool
	Code       string
}

func Deliver(ctx context.Context, client *http.Client, provider string, c Config, e Event, id string) Result {
	if provider == "email" {
		return deliverEmail(ctx, c, e, id)
	}
	body, err := Body(provider, c, e)
	if err != nil {
		return Result{Code: "invalid_template"}
	}
	method := c.Method
	if method == "" || provider != "webhook" {
		method = "POST"
	}
	endpoint := c.URL
	signingKey := c.SigningSecret
	if provider == "telegram" {
		endpoint = "https://api.telegram.org/bot" + c.BotToken + "/sendMessage"
		signingKey = c.BotToken
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, bytes.NewReader(body))
	if err != nil {
		return Result{Code: "invalid_destination"}
	}
	for k, v := range c.Headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", id)
	req.Header.Set("X-JustCD-Event-ID", e.ID)
	timestamp := strconv.FormatInt(time.Now().Unix(), 10)
	req.Header.Set("X-JustCD-Timestamp", timestamp)
	if signingKey != "" {
		req.Header.Set("X-JustCD-Signature", Signature(signingKey, timestamp, body))
	}
	res, err := client.Do(req)
	if err != nil {
		return Result{Retry: true, Code: "transport_failed"}
	}
	defer res.Body.Close()
	if provider == "telegram" && res.StatusCode >= 200 && res.StatusCode < 300 {
		var response struct {
			OK        bool `json:"ok"`
			ErrorCode int  `json:"error_code"`
		}
		if json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&response) != nil {
			return Result{StatusCode: res.StatusCode, Code: "telegram_invalid_response", Retry: true}
		}
		if !response.OK {
			return Result{StatusCode: response.ErrorCode, Code: "telegram_rejected", Retry: response.ErrorCode == 429 || response.ErrorCode >= 500}
		}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
	if res.StatusCode >= 200 && res.StatusCode < 300 {
		return Result{StatusCode: res.StatusCode, Code: "delivered"}
	}
	return Result{StatusCode: res.StatusCode, Retry: res.StatusCode == 408 || res.StatusCode == 429 || res.StatusCode >= 500, Code: "provider_rejected"}
}
func Backoff(attempt int) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	if attempt > 5 {
		attempt = 5
	}
	return time.Duration(1<<uint(attempt-1)) * 30 * time.Second
}
func deliverEmail(ctx context.Context, c Config, e Event, id string) Result {
	conn, err := (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(c.SMTPHost, strconv.Itoa(c.SMTPPort)))
	if err != nil {
		return Result{Code: "smtp_transport_failed", Retry: true}
	}
	defer conn.Close()
	deadline := time.Now().Add(15 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	_ = conn.SetDeadline(deadline)
	client, err := smtp.NewClient(conn, c.SMTPHost)
	if err != nil {
		return smtpFailure(err)
	}
	defer client.Close()
	if err = client.StartTLS(&tls.Config{ServerName: c.SMTPHost, MinVersion: tls.VersionTLS12}); err != nil {
		return Result{Code: "smtp_tls_failed"}
	}
	if c.Username != "" {
		if err = client.Auth(smtp.PlainAuth("", c.Username, c.Password, c.SMTPHost)); err != nil {
			return smtpFailure(err)
		}
	}
	from, _ := mail.ParseAddress(c.From)
	if err = client.Mail(from.Address); err != nil {
		return smtpFailure(err)
	}
	for _, to := range c.To {
		a, _ := mail.ParseAddress(to)
		if err = client.Rcpt(a.Address); err != nil {
			return smtpFailure(err)
		}
	}
	out, err := client.Data()
	if err != nil {
		return smtpFailure(err)
	}
	title, _ := Summary(e)
	if app, _ := subject(e); e.ApplicationID != "" {
		title += ": " + app
	}
	// Names are member-controlled; a subject must stay on one header line.
	title = strings.NewReplacer("\r", " ", "\n", " ").Replace(title)
	body := strings.ReplaceAll(plainText(e, false), "\n", "\r\n")
	_, err = fmt.Fprintf(out, "From: %s\r\nTo: %s\r\nSubject: [JustCD] %s\r\nMessage-ID: <%s@justcd>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n%s\r\n\r\nSeverity: %s\r\nOccurred at: %s\r\nEvent ID: %s (schema v%d)\r\n", c.From, strings.Join(c.To, ", "), mime.QEncoding.Encode("utf-8", title), id, body, e.Severity, e.OccurredAt.UTC().Format(time.RFC3339), e.ID, e.SchemaVersion)
	if err != nil {
		return smtpFailure(err)
	}
	if err = out.Close(); err != nil {
		return smtpFailure(err)
	}
	_ = client.Quit()
	return Result{Code: "delivered"}
}
func smtpFailure(err error) Result { // SMTP 4xx and network errors are transient; 5xx failures are terminal.
	retry := true
	var e *textproto.Error
	if errors.As(err, &e) && e.Code >= 500 {
		retry = false
	}
	return Result{Code: "smtp_failed", Retry: retry}
}
