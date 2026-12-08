---
title: Application controls and policies
---

## Find the right control

Work within the selected workspace. The available actions depend on your workspace
role, the application's state, and the selected Kubernetes credential's permissions.

| Where | What to do |
| --- | --- |
| Workspace connections | Add and test Git and cluster connections; bind deployment namespaces and credentials. |
| Applications | Create an application, or inspect applications discovered from Git. |
| Application overview | Build a plan, inspect drift and health, and review reconciliation status. |
| Plan review | Read the commit, destination, resource diff, ownership conflicts, and policy findings before approval or apply. |
| Approvals | Review requests for the exact plan: each shows the cluster and namespaces it changes and the commit it deploys, and can be filtered by cluster. Expired or changed plans need fresh review. |
| Topology | Inspect managed resources and observed descendants; use the resource actions described below. |
| Application Pull requests | Enable provider reporting, review PR plans, and manage preview settings. |
| Test branch | Review a selected revision in the existing environment or create an isolated preview. |
| Application history and activity | Follow deployment progress and inspect failures before retrying. |
| Workspace settings | Manage access, deployment schedules, approval rules, and deployment guardrails. |
| Audit | Inspect or export the actor, commit, plan, approval, and outcome evidence. |

For the complete sequence, follow [the delivery workflow](/guides/workflow).
[PR previews](/guides/pull-requests) and [branch tests](/guides/test-branch) have different
cleanup and return-to-source behavior; read their guides before deploying a test revision.
Deployment windows and freezes are described in
[deployment schedules](/guides/repository-applications#deployment-schedules).

## Pause and resource actions

Workspace owners can pause reconciliation from an application's detail page.
Pausing preserves its sync policy and rejects queued or running operations; wait
for the current operation to finish before making a manual hotfix. Automatic
sync stays paused until an owner selects **Resume reconciliation**. Explicit,
reviewed manual syncs are still available while paused.

## Application page

The application page opens on its **Resources** view. Under the name, the
heading shows where the application runs (the cluster, with its connection state
as a dot, and the namespaces) and, while deployments are restricted, until when.
A status panel below has three cards: app health with the age of the last
observation, sync status (tracked revision and deployed commit), and the last
sync with its result. The heading has one highlighted action for the next step:
**Check for changes** when there is no current plan, or **Review N changes**
when a current plan has changes. Everything else, including checking for changes
again, is in the **⋯** menu. On the **Changes** tab, **Check for changes** sits
next to the plan picker instead. Above a plan's diff, its lifecycle runs from
**Plan** (with its change count and expiry) through **Approval** and **Sync** to
**Complete**, each step showing its state. A plan that Git or the cluster has
overtaken is marked **Stale** (or **Expired**) in its Plan step, which also holds
**View old diff**; the later steps then show as not reached. The step that
comes next is highlighted and holds its action: **Approve** in the Approval step
(with the faces of those who approved), then **Sync application** in the Sync
step. When JustScan is connected, **Image scans** hangs off the Plan step as an
optional side branch with dashed lines: **Scan images** starts the scans and
**View images** lists each image with its result. Scanning never blocks approval
or the sync. **Approval details** below it says why approval is required, who approved
and who can approve. **Settings → Source** lists source, renderer, namespaces and sync policy.
Resources show as a tree or as a list; select one to see its health, its result
in the last sync or rollback (status, attempts, the Kubernetes error), and its
diff. When a resource is unhealthy because of another one (an Ingress in front
of a Deployment that cannot start its pods), the details link to that resource.

**Events** in the details are the resource's live Kubernetes events and those of
the ReplicaSets and Pods it created, warnings first and refreshed every 20
seconds, so a failure such as `FailedCreate` or `BackOff` can be read without a
cluster login. JustCD reads them with the namespace credential, which needs
`list` on `events`; Kubernetes keeps events for about an hour. The same is
available as `GET /api/v1/applications/{applicationID}/resource-events` with
`kind`, `namespace`, `name` and `apiVersion`.

**Sync resource** (or **Retry resource** after a failure) reconciles one
resource on its own. JustCD builds a fresh plan from the tracked revision that
excludes every other change. When no review is required it is queued at once;
otherwise the plan opens in **Changes** for approval. The same is available as
`POST /api/v1/applications/{applicationID}/resource-sync` with `{"identity": …}`.

The **History** tab starts with the rollout history: every finished sync and
rollback with its revision, change counts, who started it and how long it took.
A run that applied the same revision again is marked **Drift corrected**; the
raw operations log, with resource actions and queued runs, opens below it.
The result of a successful run says whether the changes landed: **Healthy**
when the application became healthy afterwards, **Unhealthy** or **Not ready**
when it did not within ten minutes (or before the next run), **Verifying** while
that window is open, and **Applied** when no health was recorded for it. An
application with a health gate is judged by the gate's verdict instead.
The deployment the cluster runs now is marked **Current**. **Rollback** on an
earlier successful deployment creates a reviewed rollback plan; failed runs offer
**Retry** and, under the row menu, a restore of the state before the run.
**Roll back to revision…** accepts any branch, tag or commit. Select a revision
to see what that run deployed: every resource it created, updated or deleted, the
changed fields, whether Kubernetes accepted each resource (attempts and the
Kubernetes error when it failed), how each workload stood after the rollout, and
the reviewed diff. The data is available from
`GET /api/v1/applications/{applicationID}/deployments` and, for one run,
`GET /api/v1/applications/{applicationID}/deployments/{operationID}`.

The **Resources** view offers actions for namespaced managed resources: rescale
Deployments and StatefulSets (including zero replicas), redeploy Deployments,
StatefulSets and DaemonSets by restarting their current pod template, and delete
live resources. Every action pauses the whole application before changing
Kubernetes, checks ownership and resource identity, and records its outcome in
activity and the audit trail. Sync stays paused after success or failure.
Resuming can replace manual changes with Git's desired configuration.

## Deployment policy guardrails

Workspace owners configure deployment guardrails in workspace settings or with
`GET`/`PUT /api/v1/workspaces/{workspaceID}/guardrail-policy`:

```json
{
  "mode": "block",
  "forbiddenNamespaces": ["kube-system"],
  "disabledRules": []
}
```

Eight built-in checks are enabled by default. Three of them are pre-sync
format checks that need no cluster or network access and run on every plan,
including pull request reviews: `invalid-schema` (unknown or mistyped fields in
built-in Kubernetes resources, the same check `kubeconform` performs for core
kinds), `invalid-metadata` (names and labels that break Kubernetes naming rules),
and `selector-mismatch` (a Deployment, StatefulSet, DaemonSet, ReplicaSet, or Job
selector that does not match its pod template labels). Custom resources have no
local schema; the cluster rejects invalid ones during its dry-run. Findings name
fields and types, never values. The other five checks are: `privileged-containers`
(privileged containers and host network/PID/IPC access), `mutable-image-tags`
(images must use a SHA-256 digest), `missing-resource-limits` (positive CPU and
memory limits on regular and init containers), `public-services` (LoadBalancer,
NodePort, or externalIPs), and `forbidden-namespaces` (exact namespace names).
Pod, Deployment, StatefulSet, DaemonSet, ReplicaSet, ReplicationController, Job,
and CronJob manifests are supported. Ephemeral containers are checked for
privilege and image pinning; Kubernetes does not allow resource limits on them.
Use `disabledRules` to opt out of a specific check.

The default mode is `audit`, which records findings without preventing deployment.
`warn` also highlights findings in review. `block` prevents approval and apply
while any enabled rule has findings, including for already-approved plans.
Configuration changes invalidate current plans in that workspace; queued and
running operations recheck the policy before starting each resource step.
A resource step already started can finish, and completed changes remain applied.
Deletion-only plans evaluate no desired resources so remediation by deletion
remains possible.

Pull request comments list the findings under **Pre-sync checks**. For a
review-only pull request in `block` mode, findings fail the PR check (the
"blocked" state) so a broken manifest is caught before merge, not at deploy time.

Plan API responses expose `plan.policyEvaluation` with the configuration digest,
mode, and findings (resource, rule, evidence, remediation). These fields are bound
to the plan digest and included in plan creation audit events. Evidence uses
field paths instead of manifest values. The pure `core.PolicyEngine` interface
provides an extension boundary for future local CEL or OPA/Rego adapters; no
custom policy runtime is enabled. Engines receive desired manifests and policy
configuration without access to stored credentials, database handles, or cluster
clients, and must remain deterministic and unable to perform network or mutation
operations.

See [notification integrations](/guides/notifications) for event routing, providers and delivery troubleshooting.
See [security hardening](/operations/security-hardening) for production settings, sessions, MFA, rate limits and encryption-key rotation.

Audit exports, deployment evidence, schema versioning, and workspace retention are documented in [Audit compliance](/operations/audit-compliance).
