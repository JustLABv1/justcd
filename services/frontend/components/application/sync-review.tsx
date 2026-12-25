"use client"

import { useEffect, useState } from "react"
import { Alert } from "@/components/panelui/alert"
import { Button } from "@/components/panelui/button"
import { Disclosure } from "@/components/ui/collapsible"
import { ManifestDiff } from "@/components/manifest-diff"
import { Dialog } from "@/components/panelui/dialog"
import { Badge } from "@/components/panelui/badge"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Layers01Icon,
  Task01Icon,
  WorkflowSquare04Icon,
} from "@hugeicons/core-free-icons"
import { ConfirmDisclosure } from "@/components/confirm-disclosure"
import { FormSelect } from "@/components/form-select"
import { api, apiPost, errorMessage } from "@/lib/api"
import { immutablePaths } from "@/lib/plan-review"
import {
  comparePlans,
  durationEstimate,
  impact,
  issues,
  originLabels,
} from "@/lib/sync-review"
import { scheduleHold } from "@/lib/run-progress"
import type {
  Application,
  Change,
  DeploymentSchedule,
  Identity,
  Operation,
  PlanRecord,
} from "@/lib/types"
import { diffId } from "./helpers"

export type ReviewContext = {
  application: Application
  operations: Operation[]
  prepare: (excluded: Identity[]) => void
  replace: (operation: Operation, preview: PlanRecord) => Promise<void>
}

type Check = {
  checkedAt: string
  findings: { identity: Identity; reason: string }[]
}

export function SyncReview({
  context,
  record,
  plans,
  actionable,
  canDeploy,
  busy,
  pending,
  approved,
  conflicts,
  dirty,
  now,
  select,
  refresh,
}: {
  context: ReviewContext
  record: PlanRecord
  plans: PlanRecord[]
  actionable: boolean
  canDeploy: boolean
  busy: boolean
  pending: boolean
  approved: boolean
  conflicts: boolean
  dirty: boolean
  now: number
  select: (id: string) => void
  refresh: () => void
}) {
  const { application: app, operations } = context
  const { plan } = record
  const [schedule, setSchedule] = useState<DeploymentSchedule>()
  const [check, setCheck] = useState<Check>()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true
    const load = () =>
      api<DeploymentSchedule>(
        `/api/v1/applications/${encodeURIComponent(app.id)}/deployment-schedule`
      )
        .then((value) => {
          if (active) setSchedule(value)
        })
        .catch(() => {
          if (active) setSchedule(undefined)
        })
    void load()
    const timer = window.setInterval(() => void load(), 30000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [app.id])
  async function run() {
    setRunning(true)
    setError("")
    setCheck(undefined)
    try {
      setCheck(
        await apiPost<Check>(
          `/api/v1/plans/${encodeURIComponent(record.id)}/preflight`,
          {}
        )
      )
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setRunning(false)
    }
  }
  const blockers = issues(plan)
  const policy = plan.policyEvaluation
  const policyBlocked = policy?.mode === "block" && policy.results.length > 0
  const op = operations.find((o) => o.planId === record.id)
  const queued = operations.find((o) => o.type === "sync" && scheduleHold(o))
  const previous = queued && plans.find((p) => p.id === queued.planId)
  const preview = record.status === "preview"
  const comparison = preview && previous ? comparePlans(previous, record) : []
  const hold = scheduleHold(queued)
  const risk = impact(plan.changes)
  const estimate = durationEstimate(operations, op, now)
  const remaining = Date.parse(record.expiresAt) - now
  const exclusions = record.partialExclusions ?? []
  const findings = check?.findings ?? []
  const failed = op?.type === "sync" ? op : undefined
  const failedResource = failed?.progress?.resources?.find(
    (r) => r.status === "failed"
  )
  const health = app.healthCondition
  const checks = [
    ["Git and rendering", plan.revision.slice(0, 12)],
    ["Cluster access", "Checked at planning"],
    [
      "Namespaces",
      plan.namespaceCreations?.length
        ? `${plan.namespaceCreations.length} pending creation`
        : "Checked at planning",
    ],
    ["Ownership", conflicts ? "Resolve conflicts" : "No known conflicts"],
    [
      "Admission and permissions",
      blockers.length
        ? "Review blocked changes"
        : findings.length
          ? "Review findings"
          : check
            ? `Passed · ${new Date(check.checkedAt).toLocaleTimeString()}`
            : !actionable || pending || !canDeploy
              ? "Full dry-run unavailable for this snapshot"
              : "Run checks for creates and deletes",
    ],
    [
      "Project policy",
      policyBlocked
        ? "Blocked"
        : policy?.results.length
          ? `${policy.results.length} findings`
          : policy
            ? "Passed"
            : "Unavailable",
    ],
    [
      "Deployment window",
      app.clusterSyncPaused
        ? "Cluster paused"
        : schedule?.decision.allowed
          ? "Open"
          : schedule?.decision.reasons.join(" · ") || "Unknown",
    ],
    [
      "Approvals",
      scheduleHold(op)
        ? "Queued after review"
        : preview
          ? "New plan required"
          : !plan.requiresApproval
            ? "Not required"
            : approved
              ? "Complete"
              : "Waiting",
    ],
  ]
  if (plan.rollback || plan.decommission) return null
  return (
    <div className="space-y-3 text-sm">
      {failed?.status === "failed" && failed.planId === record.id && (
        <Alert tone="warning">
          <Alert.Icon />
          <Alert.Title>Deployment stopped</Alert.Title>
          <Alert.Description>
            {(["succeeded", "failed", "skipped"] as const)
              .map(
                (s) =>
                  `${failed.progress?.resources?.filter((r) => r.status === s).length ?? 0} ${s}`
              )
              .join(" · ")}
            . Inspect any interrupted replacement before retrying. A fresh
            comparison will show the remaining differences.
          </Alert.Description>
          <Alert.Actions>
            {failedResource && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => select(diffId(failedResource.identity))}
              >
                Review {failedResource.identity.name}
              </Button>
            )}
            {canDeploy && (
              <Button size="sm" disabled={busy || pending} onClick={refresh}>
                Review remaining changes
              </Button>
            )}
          </Alert.Actions>
        </Alert>
      )}
      {record.status === "applied" && (
        <p className="text-muted-foreground">
          Current application health · {health?.status ?? "Unknown"}
          {health?.message && ` · ${health.message}`}
          {health?.observedAt &&
            ` · ${new Date(health.observedAt).toLocaleString()}`}
        </p>
      )}
      {actionable &&
        !pending &&
        remaining > 0 &&
        remaining <= 120000 &&
        plan.changes.length > 0 && (
          <Alert tone="warning">
            <Alert.Icon />
            <Alert.Title>
              Review expires at{" "}
              {new Date(record.expiresAt).toLocaleTimeString()}
            </Alert.Title>
            <Alert.Description>
              Refresh before approval if you need more time. A new plan may need
              fresh approvals.
            </Alert.Description>
          </Alert>
        )}
      {hold && previous && queued && (preview || previous.id === record.id) && (
        <Alert tone="info">
          <Alert.Icon />
          <Alert.Title>
            {preview ? "Scheduled vs. preview" : "A sync is scheduled"}
          </Alert.Title>
          <Alert.Description>
            {preview ? (
              <>
                {" "}
                {previous.plan.revision.slice(0, 10)} →{" "}
                {plan.revision.slice(0, 10)} ·{" "}
                {comparison.length
                  ? `${comparison.length} resource difference${comparison.length === 1 ? "" : "s"}`
                  : "No resource differences"}
                . The preview includes the full Git selection.
              </>
            ) : (
              "Compare the approved selection with the latest Git and cluster state before replacing it."
            )}
          </Alert.Description>
          <Alert.Actions>
            {preview && comparison.length > 0 && (
              <Dialog>
                <Dialog.Trigger render={<Button size="sm" variant="outline" />}>
                  View differences
                </Dialog.Trigger>
                <Dialog.Content size="lg">
                  <Dialog.Header
                    title="Scheduled vs. preview"
                    description="Compare planned manifests. A missing action means the resource is outside that plan’s changes."
                  />
                  <Dialog.Body>
                    <ul className="divide-y">
                      {comparison.map(({ label, change, previous: old }) => {
                        const next =
                          label === "No longer planned" ? undefined : change
                        const id = change.identity
                        return (
                          <li key={diffId(id)} className="space-y-2 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="min-w-0 font-medium wrap-anywhere">
                                {id.kind} {id.namespace && id.namespace + "/"}
                                {id.name}
                              </span>
                              <Badge variant="outline">{label}</Badge>
                            </div>
                            <p className="text-sm text-muted-foreground">
                              {old?.kind ?? "No action"} →{" "}
                              {next?.kind ?? "No action"}
                              {old &&
                                next &&
                                old.liveFingerprint !== next.liveFingerprint &&
                                " · Cluster state changed"}
                              {old &&
                                next &&
                                old.desiredFingerprint !==
                                  next.desiredFingerprint &&
                                " · Desired state changed"}
                            </p>
                            {old &&
                              next &&
                              JSON.stringify(old.after) !==
                                JSON.stringify(next.after) && (
                                <Disclosure summary="Compare manifests">
                                  <ManifestDiff
                                    comparison
                                    before={old.after}
                                    after={next.after}
                                  />
                                </Disclosure>
                              )}
                            {old &&
                              next &&
                              JSON.stringify(old.ignoredPaths) !==
                                JSON.stringify(next.ignoredPaths) && (
                                <p className="wrap-anywhere">
                                  Ignored fields ·{" "}
                                  {old.ignoredPaths?.join(", ") || "None"} →{" "}
                                  {next.ignoredPaths?.join(", ") || "None"}
                                </p>
                              )}
                            {old &&
                              next &&
                              (old.recreation || next.recreation) && (
                                <p>
                                  Replacement ·{" "}
                                  {old.recreation?.propagationPolicy ?? "None"}{" "}
                                  →{" "}
                                  {next.recreation?.propagationPolicy ?? "None"}
                                </p>
                              )}
                          </li>
                        )
                      })}
                    </ul>
                  </Dialog.Body>
                </Dialog.Content>
              </Dialog>
            )}
            {canDeploy && (
              <>
                {!preview ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={refresh}
                  >
                    Compare revisions
                  </Button>
                ) : (
                  previous.plan.digest !== plan.digest &&
                  !previous.plan.decommission && (
                    <ConfirmDisclosure
                      trigger="Replace scheduled sync"
                      disabled={busy}
                      title="Replace this scheduled sync?"
                      description="This cancels the queued operation and saves the full preview for fresh review. Previous exclusions, recreation choices and approvals do not transfer. Normal auto-sync rules still apply."
                      confirmLabel="Cancel queue and save plan"
                      onConfirm={() => context.replace(queued, record)}
                    />
                  )
                )}
              </>
            )}
          </Alert.Actions>
        </Alert>
      )}
      {(actionable ||
        preview ||
        op?.status === "running" ||
        Boolean(scheduleHold(op))) &&
        plan.changes.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="mr-auto flex flex-wrap items-center gap-2 font-medium">
              <HugeiconsIcon
                icon={Layers01Icon}
                className="size-4 text-muted-foreground"
                aria-hidden="true"
              />
              {(["create", "update", "delete"] as const).map((kind) => {
                const changes = plan.changes.filter((c) => c.kind === kind)
                if (!changes.length) return null
                const label =
                  changes.length === 1 ? changes[0].identity.kind : "resources"
                return (
                  <span
                    key={kind}
                    className={
                      kind === "delete" ? "text-destructive" : undefined
                    }
                  >
                    {
                      { create: "Create", update: "Update", delete: "Delete" }[
                        kind
                      ]
                    }{" "}
                    {changes.length} {label}
                  </span>
                )
              })}
              {risk.replacements > 0 && (
                <Badge variant="destructive">
                  {risk.replacements} StatefulSet replacements
                </Badge>
              )}
              {estimate && (
                <span
                  className="text-muted-foreground"
                  title={`Median of ${estimate.samples} successful syncs without scheduling delays`}
                >
                  {estimate.seconds
                    ? `~${estimate.seconds}s ${estimate.remaining ? "remaining" : "typical duration"}`
                    : "Longer than usual"}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Dialog>
                <Dialog.Trigger render={<Button size="sm" variant="ghost" />}>
                  <HugeiconsIcon icon={Task01Icon} aria-hidden="true" />{" "}
                  Preflight checks
                  {conflicts ||
                  blockers.length ||
                  policyBlocked ||
                  findings.length ||
                  error ? (
                    <Badge variant="destructive">Needs attention</Badge>
                  ) : check ? (
                    <Badge variant="outline">Checked</Badge>
                  ) : null}
                </Dialog.Trigger>
                <Dialog.Content size="lg">
                  <Dialog.Header
                    title="Preflight checks"
                    description={`Plan created ${new Date(record.createdAt).toLocaleString()} · ${plan.revision.slice(0, 12)}`}
                  />
                  <Dialog.Body>
                    <dl className="divide-y">
                      {checks.map(([label, value]) => (
                        <div
                          key={label}
                          className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2"
                        >
                          <dt className="font-medium">{label}</dt>
                          <dd className="min-w-0 wrap-anywhere text-muted-foreground">
                            {value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    <p className="my-2 text-muted-foreground">
                      {dirty
                        ? "Save or reset the selection to run checks."
                        : pending
                          ? "Checks are unavailable while an operation is queued or running."
                          : "Checks use the saved selection. Admission and permissions can change before execution."}
                    </p>
                    {actionable && canDeploy && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || dirty || running || pending}
                        loading={running}
                        onClick={() => void run()}
                      >
                        {check || error
                          ? "Run checks again"
                          : "Run preflight checks"}
                      </Button>
                    )}
                    {error && (
                      <p role="alert" className="text-destructive">
                        {error}
                      </p>
                    )}
                    {check && (
                      <p role="status">
                        Checked {new Date(check.checkedAt).toLocaleString()} ·{" "}
                        {findings.length} findings
                      </p>
                    )}
                    {findings.map((f) => (
                      <p key={diffId(f.identity)}>
                        {f.identity.kind} {f.identity.name} · {f.reason}
                      </p>
                    ))}
                  </Dialog.Body>
                </Dialog.Content>
              </Dialog>
              <Dialog>
                <Dialog.Trigger render={<Button size="sm" variant="ghost" />}>
                  <HugeiconsIcon
                    icon={WorkflowSquare04Icon}
                    aria-hidden="true"
                  />{" "}
                  Change origins
                </Dialog.Trigger>
                <Dialog.Content size="lg">
                  <Dialog.Header title="Change origins" />
                  <Dialog.Body>
                    <p className="my-2 text-muted-foreground">
                      Estimates compare Git and live fields with the last
                      managed manifest. Drift can include controller changes.
                      Unknown means the baseline was unavailable or fields were
                      ignored.
                    </p>
                    <ul className="divide-y">
                      {plan.changes.map((c) => (
                        <li
                          className="flex flex-wrap items-center justify-between gap-2 py-3"
                          key={diffId(c.identity)}
                        >
                          <span className="min-w-0 break-all">
                            <span className="mr-2 text-muted-foreground">
                              {c.identity.kind}
                            </span>
                            {c.identity.namespace && c.identity.namespace + "/"}
                            {c.identity.name}
                          </span>
                          <Badge variant="outline">
                            {c.origin ? originLabels[c.origin] : "Unknown"}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  </Dialog.Body>
                </Dialog.Content>
              </Dialog>
            </div>
            {(risk.pods > 0 ||
              risk.unknown > 0 ||
              risk.claims > 0 ||
              risk.services > 0) && (
              <p className="basis-full text-muted-foreground">
                {[
                  risk.pods && `~${risk.pods} Pods may restart`,
                  risk.unknown &&
                    `${risk.unknown} workloads with unknown Pod count`,
                  risk.claims && `${risk.claims} PVCs reviewed for retention`,
                  risk.services &&
                    `${risk.services} Service changes may affect traffic`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            {blockers.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => select(diffId(blockers[0].identity))}
                >
                  Review {blockers.length}{" "}
                  {blockers.length === 1 ? "issue" : "issues"}
                </Button>
                {actionable &&
                  canDeploy &&
                  !policyBlocked &&
                  exclusions.length > 0 && (
                    <ConfirmDisclosure
                      trigger="Prepare partial sync"
                      triggerVariant="outline"
                      confirmVariant="default"
                      disabled={dirty || pending || busy}
                      title="Prepare a smaller selection?"
                      description={`Keep ${plan.changes.length - exclusions.length} changes for review. Known dependent and higher-risk changes are held back. Verify application-level dependencies before saving. Nothing deploys now.`}
                      confirmLabel="Prepare selection"
                      onConfirm={async () => context.prepare(exclusions)}
                    >
                      <ul className="max-h-48 overflow-auto text-sm">
                        {exclusions.map((id) => (
                          <li key={diffId(id)}>
                            Exclude {id.kind} {id.namespace}/{id.name}
                          </li>
                        ))}
                      </ul>
                    </ConfirmDisclosure>
                  )}
              </div>
            )}
          </div>
        )}
    </div>
  )
}

export function RecreationGuide({
  change,
  policy,
  disabled,
  excluded,
  choose,
  toggle,
}: {
  change: Change
  policy: string
  disabled: boolean
  excluded: boolean
  choose: (value: string) => void
  toggle: () => void
}) {
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState(1)
  const [choice, setChoice] = useState("")
  const paths = immutablePaths(change)
  const orphanAllowed = !paths.some(
    (p) => p === "/spec/selector" || p === "/spec/serviceName"
  )
  const options = [
    ...(orphanAllowed
      ? [{ value: "Orphan", label: "Orphan · retain Pods for adoption" }]
      : []),
    { value: "Foreground", label: "Foreground · wait for deletion" },
    { value: "Background", label: "Background · asynchronous deletion" },
  ]
  const claims = (manifest: unknown) =>
    (
      manifest as {
        spec?: {
          volumeClaimTemplates?: {
            metadata?: { name?: string }
            spec?: { resources?: { requests?: { storage?: string } } }
          }[]
        }
      }
    )?.spec?.volumeClaimTemplates
  const verified =
    change.recreation && choice === change.recreation.propagationPolicy
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setStep(1)
          setChoice(excluded ? "exclude" : policy)
        }
      }}
    >
      <Dialog.Trigger
        render={<Button size="sm" variant="outline" disabled={disabled} />}
      >
        Review replacement options
      </Dialog.Trigger>
      <Dialog.Content size="lg">
        <Dialog.Header
          title={`StatefulSet · ${change.identity.name}`}
          description={`Step ${step} of 3 · ${["Immutable fields", "Strategy", "Safety checks"][step - 1]}`}
        />
        <Dialog.Body>
          {step === 1 && (
            <div className="space-y-3 text-sm">
              <p>
                Kubernetes rejected the in-place update. Review these potential
                causes against the manifest diff.
              </p>
              <ul>
                {(paths.length ? paths : (change.changedPaths ?? [])).map(
                  (p) => (
                    <li key={p}>
                      <code>{p}</code>
                    </li>
                  )
                )}
              </ul>
              {paths.includes("/spec/volumeClaimTemplates") && (
                <Alert tone="warning" variant="inline">
                  <Alert.Icon />
                  <Alert.Title>
                    Existing claims keep their current size
                  </Alert.Title>
                  <Alert.Description>
                    {claims(change.after)?.map((c) => (
                      <span className="block" key={c.metadata?.name}>
                        {c.metadata?.name} ·{" "}
                        {claims(change.before)?.find(
                          (b) => b.metadata?.name === c.metadata?.name
                        )?.spec?.resources?.requests?.storage ?? "unknown"}{" "}
                        → {c.spec?.resources?.requests?.storage ?? "unknown"}
                      </span>
                    ))}
                    Review storage class expansion support and resize existing
                    claims separately.
                  </Alert.Description>
                </Alert>
              )}
            </div>
          )}
          {step === 2 && (
            <div className="space-y-3 text-sm">
              <FormSelect
                ariaLabel="Replacement strategy"
                value={choice}
                emptyOption="Do not recreate"
                onValueChange={setChoice}
                items={[
                  ...(change.recreationBlocked ? [] : options),
                  { value: "exclude", label: "Exclude this StatefulSet" },
                ]}
              />
              {!orphanAllowed && (
                <p>Orphan requires the same selector and governing Service.</p>
              )}
              {change.recreationBlocked && (
                <p role="alert">{change.recreationBlocked}</p>
              )}
              <p>
                {choice === "exclude"
                  ? "Leave the live controller untouched and review the other changes."
                  : choice === "Orphan"
                    ? "Existing Pods can keep running during adoption. A later rollout may still restart them."
                    : choice
                      ? "Dependent Pods will be deleted. JustCD waits for removal before creating the controller. Expect downtime."
                      : "The update stays blocked until you choose a strategy or exclude it."}
              </p>
            </div>
          )}
          {step === 3 && (
            <div className="space-y-3 text-sm">
              <p>
                {choice === "exclude"
                  ? "Exclusion applies only to this plan. Verify dependencies before saving."
                  : !choice
                    ? "Remove the strategy from this selection."
                    : `${choice} · controller replacement requires owner approval.`}
              </p>
              {choice && choice !== "exclude" && (
                <>
                  <ul>
                    {[
                      "Controller ownership and finalizers",
                      "PVC retention and owner references",
                      "Dependent resource identities",
                      "Replacement create and delete dry-runs",
                    ].map((label) => (
                      <li key={label}>
                        {label} ·{" "}
                        {verified ? "Passed at planning" : "Pending save"}
                      </li>
                    ))}
                  </ul>
                  <p>
                    Save the selection to validate it against Kubernetes. The
                    worker checks dependencies again before deletion.
                  </p>
                </>
              )}
              <p>Changing this draft does not start a sync.</p>
            </div>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          {step > 1 && (
            <Button variant="outline" onClick={() => setStep(step - 1)}>
              Back
            </Button>
          )}
          {step < 3 ? (
            <Button onClick={() => setStep(step + 1)}>Continue</Button>
          ) : (
            <Button
              disabled={disabled}
              onClick={() => {
                if (choice === "exclude") {
                  if (!excluded) toggle()
                } else choose(choice)
                setOpen(false)
              }}
            >
              Update selection
            </Button>
          )}
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog>
  )
}
