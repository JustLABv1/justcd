---
title: "Notification integrations"
---

Workspace owners configure destinations under **Workspace → Settings → Notifications**. Projects were renamed to workspaces; routing remains project scoped. Owners can create/edit routing and connection configuration, select events and minimum severity, queue a test, enable/disable a destination, inspect the last 100 deliveries and every attempt, and delete a destination. Viewers and deployers cannot access configuration or activity. Mutations require the existing session CSRF token and commit an audit event with the change. Configuration is encrypted with purpose-bound AES-GCM and never returned, including webhook URLs, headers, bodies, signing keys and SMTP passwords. Editing routing preserves saved configuration unless replacement is selected.

Supported events:

| Type | Severity | Trigger | Also delivered to subscribers of |
| --- | --- | --- | --- |
| `drift` | warning | New plan with changes that differs from the application's previous plan | |
| `approval_requested` | warning | Same as `drift`, when the plan requires approvals | `drift` |
| `sync_failed` | error | A sync or resource action fails | `operation_completed` |
| `unhealthy` | error | Application health enters Degraded or Missing from a healthy state, or a post-deployment health gate fails | |
| `recovered` | info | An application that raised `unhealthy` becomes Healthy again | `unhealthy` (at any minimum severity) |
| `operation_completed` | info | A sync or resource action succeeds or is cancelled | |
| `rollback` | warning (error on failure) | Rollback operation completes | `operation_completed`; `sync_failed` on failure |
| `test` | info | Owner requests test delivery, bypassing event/severity filters | |

Every occurrence produces exactly one message. A plan that needs approval is reported once as `approval_requested` rather than as both drift and approval, and a failed operation is reported once as `sync_failed` (or `rollback`) rather than also as a completion. The last column lists the subscriptions that still receive the event, so merging never hides it.

Plans expire after 15 minutes and are recreated while drift persists. A new plan only notifies when its digest differs from the application's previous plan, so unchanged drift is reported once and reported again only after the application was in sync in between or the drift changed. Health alerts follow a per-application state: `unhealthy` fires when health enters Degraded or Missing from a non-alerting state, and intermediate states (Unknown, Progressing, Partial, Suspended) neither alert nor clear it. `recovered` fires when health returns to Healthy. A relapse within 30 minutes of the previous alert is suppressed together with its recovery, which absorbs Degraded/Healthy flapping. Events are captured transactionally into a database outbox. Capture failures emit a safe PostgreSQL warning with SQLSTATE and do not fail the deployment transaction. The separate worker performs network I/O, never the reconciler. Monitor PostgreSQL logs for capture failures and the activity endpoint for delivery failures. Failed delivery does not change application/operation state.

## Payload contract

Generic webhooks receive JSON with `schemaVersion: 1`, immutable `id`, `type`, `severity`, `workspaceId`, optional `workspaceName`, `applicationId`, `applicationName` and `resourceId`, UTC `occurredAt`, an absolute `url` back to JustCD, and optional `details`. `details` is a fixed allowlist: `changeCount`, `requiredApprovals` and short commit `revision` for plans; `status` and `operationType` for operations; `healthStatus`, `healthReason` (a reason code such as `CrashLoopBackOff`) and `healthGate` for health events. Names are read when the message is sent, so a renamed application shows its current name. `JUSTCD_FRONTEND_URL` must point to the browser-facing URL. There are no arbitrary data fields: manifests, diffs, Secret values, credentials, free-text errors, and resource content are excluded by construction.

Chat and email destinations receive a readable summary instead of identifiers: a headline with the application name (for example "⚠️ Drift awaiting approval: shop-api"), a detail line ("3 changes pending · 1 approval required · revision abc1234"), the workspace name and a link. Mattermost and Slack use markdown with escaped names; Telegram and email use plain text; Teams uses an Adaptive Card with the same facts. Event IDs and the schema version stay in the webhook payload, headers, Slack metadata, Teams facts and email footer.

The worker claims rows with PostgreSQL locks and `SKIP LOCKED`, so replicas cannot simultaneously deliver the same row. Delivery is **at least once**: a crash after the provider accepted a request but before commit can resend it. Deduplicate using `Idempotency-Key` (the immutable delivery ID) or the email `Message-ID`; the event ID is also supplied. Integrations that do not honor these identifiers can display duplicates.

HTTPS providers use a 15-second timeout, certificate verification, no redirects, and DNS address checks that deny private, loopback, and link-local networks. To reach a self-hosted endpoint such as an internal Mattermost server, set `JUSTCD_NOTIFICATION_ALLOWED_NETWORKS` to a comma-separated list of IP addresses or CIDR prefixes (for example `10.20.0.0/16,192.168.1.15`). Only those networks are opened in addition to public addresses; HTTPS and certificate verification still apply, so add an internal CA to the system trust store (or `SSL_CERT_FILE`) when needed. SMTP requires STARTTLS with certificate verification (normally port 587), supports username/password authentication and multiple recipients, and has a 15-second connection deadline. Use a reachable trusted SMTP relay. Notification endpoints are owner-selected outbound destinations; restrict network egress at deployment level as well.

HTTP 408, 429, 5xx and transport errors retry; other non-2xx responses are terminal. SMTP 4xx/network errors retry; 5xx and TLS setup failures are terminal. Five attempts maximum, with 30s, 60s, 120s and 240s delays before subsequent attempts. Status, attempt number/time, HTTP status and a safe result code are stored and audited. Provider response bodies and error text are never stored or logged. Disabling cancels queued deliveries; re-enabling applies to new events. Deleting removes the destination and its delivery history; audit events remain.

## Configurable webhooks and signatures

Generic webhooks support POST, PUT or PATCH, a JSON header map and an optional JSON body template. Managed signature/idempotency/transport headers cannot be overridden. Secrets in headers (for example GitLab `PRIVATE-TOKEN`) are encrypted with the rest of the configuration.

Templates use `{{event}}` for raw versioned JSON and `{{id}}`, `{{type}}`, `{{severity}}`, `{{url}}`, `{{workspaceId}}`, `{{workspaceName}}`, `{{applicationId}}`, `{{applicationName}}`, `{{resourceId}}`, `{{title}}` (headline such as "Drift detected") and `{{summary}}` (detail line) for scalar values. Outside a JSON string a placeholder becomes a complete JSON value; inside a string it is inserted escaped, so text can be composed, for example `{"text": "JustCD {{type}} ({{severity}}): {{url}}"}`. Example GitLab issue body:

```json
{"title": {{type}}, "description": {{url}}, "labels": "justcd"}
```

Set the URL to the GitLab project issues endpoint and add a scoped access token in `PRIVATE-TOKEN`. Use a signing secret of at least 32 characters on Slack, Teams and generic HTTPS webhook destinations. Native Telegram requests use the encrypted bot token for provider authentication; no separate signing secret is required. Requests include `X-JustCD-Event-ID`, `X-JustCD-Timestamp` (Unix seconds), `Idempotency-Key`, and `X-JustCD-Signature`:

```text
v1=<hex HMAC-SHA256(signingSecret, timestamp + "." + exact_request_body)>
```

Custom receivers should verify the HMAC in constant time, reject old timestamps (for example outside five minutes), and persist the idempotency key before creating an external record. Slack/Teams may ignore these additional headers.

API routes live under `/api/v1/workspaces/{workspaceID}/notifications`: GET/POST collection, PUT/DELETE `/{destinationID}`, POST `/{destinationID}/test`, GET `/activity`. The test endpoint returns 202 with its event ID; refresh activity for the result. Destinations accept name/provider/enabled/events/minimumSeverity and a write-only `config` object. Email config uses smtpHost/smtpPort/from/to/username/password; Mattermost config uses url/channel/senderName and an optional signingSecret; Slack/Teams/webhook config uses url/signingSecret/method/headers/body; Telegram config uses botToken/chatId/messageThreadId.

Run backend unit tests and PostgreSQL integration tests (including `TestIntegrationNotifications`) with `JUSTCD_E2E_DATABASE_URL` set to a disposable database. Tests cover all six event triggers, owner authorization, CSRF, secret exclusion, formatting, signatures, retry identity and bounds, delivery observability, disabled destinations, deletion, and provider/network failures.

## Application overrides

Each application starts with **Inherit workspace defaults**. Workspace owners can open **Application → Settings → Notifications → Edit routing** and choose:

- **Inherit workspace defaults:** use each enabled workspace destination's event filters and minimum severity.
- **Custom routing:** select destinations from this workspace and replace their event filters and minimum severity for this application. For example, send only production sync failures/unhealthy events to the production Telegram destination at error severity, while development inherits a less urgent channel.
- **Disable application notifications:** suppress all events for this application without changing the rest of the workspace.

A workspace-disabled destination stays disabled even when selected by an application. New policies apply to future events and cancel queued deliveries that no longer match; they do not replay old events or interrupt a request already in flight. Switching back to inheritance restores current workspace defaults. Deleted destinations do not silently fall back to other channels: edit the application's custom routing to select a replacement. Changes require owner authorization and CSRF, and commit an audit event with the policy.

GET/PUT `/api/v1/applications/{applicationID}/notifications` reads or changes `{mode, destinationIds, events, minimumSeverity}`. The read response contains `policy`, secret-free workspace `destinations`, and `managedByGit`. Updating a Git-managed policy returns HTTP 409 with instructions to edit `spec.notifications` in Git. Mode is `inherit`, `custom`, or `disabled`; custom mode requires at least one valid destination in the same workspace and at least one event. Test delivery remains a destination connectivity test and bypasses application policy.

## Mattermost

Choose **Mattermost** and paste an incoming webhook URL (**Integrations → Incoming Webhooks** in Mattermost). JustCD posts Markdown text with the event type, severity, application/workspace IDs, a JustCD link, and the event ID. Optional channel and display name overrides are only honored when the webhook does not lock them. The webhook URL is the credential and is encrypted; a signing secret is optional. Self-hosted servers on private networks additionally need `JUSTCD_NOTIFICATION_ALLOWED_NETWORKS` (see above); otherwise deliveries fail with `transport_failed`.

## Telegram

Choose **Telegram** when adding a workspace destination. Create a bot through BotFather, add it to the target chat/group/channel, and grant permission to send messages. Enter the bot token and a numeric chat ID (including negative group IDs) or `@channel` username. Set an optional topic ID for a forum group. Create separate destinations for production and development chats, then select them in application routing.

Bot tokens and chat/topic configuration are encrypted and never returned. Delivery uses the fixed HTTPS Telegram [`sendMessage` Bot API](https://core.telegram.org/bots/api#sendmessage); no arbitrary Telegram API host is accepted. Messages contain versioned event metadata and a JustCD link as plain text. API `ok:false` responses are recognized even on HTTP 200; throttling and server failures use the existing bounded retries, and credentials/remote descriptions remain absent from diagnostics. Telegram has no server-side idempotency option for this method, so crash retries can create duplicate messages; the stable event ID is included in the text for identification.

The workspace section uses the shared settings section/group/row layout. Destination actions are in the shared row menu, and **View history** opens delivery attempts in a dialog.

## Routing in justcd.yaml

Applications managed by Git can declare routing in `spec.notifications`:

```yaml
spec:
  notifications:
    mode: custom
    destinations:
      - Production Telegram
    events:
      - sync_failed
      - unhealthy
    minimumSeverity: error
```

`destinations` accepts existing workspace destination IDs or unique names. Use IDs
when names are ambiguous. Unknown, ambiguous, duplicate, or cross-workspace
references reject discovery of the entire repository snapshot without partially
applying its definitions. Destination connections and credentials stay in workspace
settings; bot tokens, webhook URLs, SMTP passwords, and headers cannot be declared
in this YAML. A workspace-disabled destination remains disabled.

Use `mode: disabled` to suppress notifications for a development application, or
`mode: inherit` to use workspace defaults. Neither mode needs destinations or
events. `minimumSeverity` defaults to `info`; an empty `notifications: {}` declares
Git-managed inheritance. Custom routing requires destinations and events, and
supports the same event names and severity levels as the UI.

Declaring `spec.notifications` makes routing read-only in the UI/API, where it is
marked **Managed by Git**. Commit changes to the repository's tracked branch to
update routing. Removing a previously declared policy restores workspace
inheritance and releases ownership to the UI/API. Omitting the field on an
application that was never Git-managed preserves its existing UI policy.

Reconciliation applies policy changes transactionally and cancels queued deliveries
that no longer match. Repeated unchanged snapshots do not create duplicate policy
audit events. Active rollback and branch-test freezes preserve the current policy
until normal repository reconciliation resumes.
