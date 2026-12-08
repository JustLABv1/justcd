"use client"

import { useEffect, useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowRight02Icon, CancelCircleIcon, CheckmarkCircle02Icon, Clock01Icon, Copy01Icon, HelpCircleIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import { Alert } from "@/components/panelui/alert"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/panelui/sheet"
import { ManifestDiff } from "@/components/manifest-diff"
import { SectionLoading } from "@/components/section-loading"
import { useToast } from "@/components/toast-provider"
import { Skeleton } from "@/components/ui/skeleton"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { EmptyState, StatusBadge } from "@/components/ui-kit"
import { api, errorMessage } from "@/lib/api"
import { parseImage } from "@/lib/container-image"
import { imageChanges } from "@/lib/image-changes"
import { ago, runDuration } from "@/lib/relative-time"
import { conciseKubernetesMessage } from "@/lib/kubernetes-message"
import { rolloutOutcome } from "@/lib/rollout-verification"
import { identityKey } from "@/lib/topology-view"
import type { Change, Deployment, DeploymentDetail, Identity, PlanRecord, ResourceHealthAssessment } from "@/lib/types"

const kindTone = { create: "success", update: "info", delete: "destructive" } as const
type Row = { identity: Identity; kind?: "create" | "update" | "delete"; changedPaths?: string[]; takeover?: boolean; result?: DeploymentDetail["resources"][number] }
type PlanState = { status: "loading" } | { status: "missing" } | { status: "loaded"; record: PlanRecord }

/** The changes of the run joined with each resource's result; results without a change (e.g. a namespace) come last. */
function rowsOf(detail: DeploymentDetail): Row[] {
  const results = new Map(detail.resources.map((resource) => [identityKey(resource.identity), resource]))
  const rows: Row[] = detail.changes.map((change) => {
    const key = identityKey(change.identity)
    const result = results.get(key)
    results.delete(key)
    return { ...change, result }
  })
  return [...rows, ...[...results.values()].map((result) => ({ identity: result.identity, result }))]
}

const objectKey = (identity: Identity) => `${identity.kind}/${identity.namespace}/${identity.name}`

type StepState = "done" | "failed" | "waiting" | "unknown"
const stepIcon = { done: CheckmarkCircle02Icon, failed: CancelCircleIcon, waiting: Clock01Icon, unknown: HelpCircleIcon }
const stepTone = { done: "text-success-foreground dark:text-success", failed: "text-destructive", waiting: "text-warning-foreground dark:text-warning", unknown: "text-muted-foreground" }

function RolloutStep({ state, title, children }: { state: StepState; title: string; children?: ReactNode }) {
  return <li className="flex gap-3 py-2.5">
    <HugeiconsIcon icon={stepIcon[state]} strokeWidth={1.8} aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${stepTone[state]}`} />
    <div className="min-w-0 flex-1 text-sm"><p className="font-medium">{title}</p>{children && <div className="mt-0.5 text-muted-foreground">{children}</div>}</div>
  </li>
}

/** Where the verdict comes from and when it was reached; the verdict itself is the step title. */
function healthNote(deployment: Deployment) {
  const verification = deployment.verification
  if (!verification || verification.status === "unknown") return "No health was recorded in the ten minutes after this run."
  if (verification.status === "superseded") return "A newer run replaced it before the health gate decided."
  const via = verification.source === "gate" ? "Health gate" : "Observed health"
  const after = verification.at ? runDuration(deployment.finishedAt ?? deployment.startedAt, verification.at) : null
  if (verification.status === "verifying") return `${via} · checked until ten minutes after the run or until the next run`
  return after ? `${via} · ${after} after the sync` : `${via} after the sync`
}

/** Did it land: Kubernetes accepted the changes, then the application became healthy. */
function RolloutSteps({ deployment, rows }: { deployment: Deployment; rows: Row[] | null }) {
  const applied = rows?.filter((row) => row.result?.status === "succeeded").length ?? 0
  const failed = rows?.filter((row) => row.result?.status === "failed").length ?? 0
  const total = rows?.length ?? 0
  const verification = deployment.verification
  const unhealthyResources = verification?.status === "healthy" ? [] : verification?.resources ?? []
  const applyText = deployment.status === "succeeded"
    ? rows && total > 0 && rows.some((row) => row.result) ? `${applied} of ${total} resource${total === 1 ? "" : "s"} accepted by Kubernetes.` : "Kubernetes accepted the changes."
    : `${applied} of ${total} applied${failed ? ` · ${failed} failed` : ""}. ${deployment.status === "cancelled" ? "The run was cancelled." : "The run stopped."}`
  const healthState: StepState = deployment.status !== "succeeded" ? "unknown"
    : !verification || verification.status === "unknown" || verification.status === "superseded" ? "unknown"
      : verification.status === "healthy" ? "done" : verification.status === "unhealthy" ? "failed" : "waiting"
  const healthTitle = deployment.status !== "succeeded" ? "Not verified: the changes were not fully applied"
    : healthState === "done" ? "Became healthy" : healthState === "failed" ? "Not healthy after the rollout" : healthState === "waiting" ? (verification?.status === "verifying" ? "Waiting for the application to become healthy" : "Not ready in time") : "Health not verified"
  return <section aria-label="Rollout result">
    <h3 className="text-sm font-medium">Rollout</h3>
    <ol className="divide-y">
      <RolloutStep state={deployment.status === "succeeded" ? "done" : "failed"} title={deployment.status === "succeeded" ? "Applied to the cluster" : "Not fully applied"}>{applyText}</RolloutStep>
      <RolloutStep state={healthState} title={healthTitle}>
        {deployment.status === "succeeded" && <>
          <p>{healthNote(deployment)}</p>
          {unhealthyResources.length > 0 ? <ul className="mt-2 space-y-2">
            {unhealthyResources.map((resource) => <li key={objectKey(resource.identity)} className="min-w-0">
              <p><span className="font-medium text-foreground">{resource.identity.kind} {resource.identity.name}</span> · {resource.reason}</p>
              {resource.message && <p className="mt-0.5 line-clamp-3 break-words" title={resource.message}>{conciseKubernetesMessage(resource.message)}</p>}
            </li>)}
          </ul> : verification && (verification.reason || verification.message) && healthState !== "done" && <p className="mt-1 break-words">{[verification.reason, verification.message && conciseKubernetesMessage(verification.message)].filter(Boolean).join(": ")}</p>}
          {healthState === "unknown" && verification?.source !== "gate" && <p className="mt-1">JustCD judges a rollout by the application&apos;s workload health in the ten minutes after it; declare a health gate to make it part of the deployment.</p>}
        </>}
      </RolloutStep>
    </ol>
  </section>
}

function CopySha({ sha }: { sha: string }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  return <Button type="button" variant="ghost" size="icon-sm" aria-label={copied ? "Commit SHA copied" : "Copy commit SHA"} title={sha}
    onClick={() => { navigator.clipboard.writeText(sha).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500) }, () => toast.error("Could not copy to the clipboard.")) }}>
    <HugeiconsIcon icon={copied ? Tick02Icon : Copy01Icon} strokeWidth={1.8} aria-hidden="true" />
  </Button>
}

function ImageVersion({ image }: { image?: string }) {
  if (!image) return <span className="text-muted-foreground">none</span>
  return <span className="font-mono text-xs" title={image}>{parseImage(image).version}</span>
}

/** Which images the run rolled out, per workload and container: usually the point of a deployment. */
function ImageSummary({ changes }: { changes: Change[] }) {
  const items = changes.filter((change) => change.kind !== "delete").flatMap((change) => imageChanges(change.before, change.after).map((image) => ({ change, image })))
  if (!items.length) return null
  return <section aria-label="Images rolled out" className="space-y-2">
    <h3 className="text-sm font-medium">Images</h3>
    <ul className="divide-y rounded-lg border">
      {items.map(({ change, image }) => {
        const repository = parseImage(image.after ?? image.before ?? "").repository
        const moved = image.before && image.after && parseImage(image.before).repository !== repository
        return <li key={`${identityKey(change.identity)}/${image.init ? "init:" : ""}${image.container}`} className="space-y-1 px-3 py-2.5 text-sm">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{change.identity.kind} {change.identity.name}</span>
            <span className="text-xs text-muted-foreground">{image.init ? "init container" : "container"} {image.container}</span>
          </p>
          <p className="break-all text-xs text-muted-foreground" title={repository}>{moved ? `${parseImage(image.before!).repository} → ${repository}` : repository}</p>
          <p className="flex flex-wrap items-center gap-2">
            <ImageVersion image={image.before} />
            <HugeiconsIcon icon={ArrowRight02Icon} strokeWidth={2} className="size-3.5 text-muted-foreground" aria-label="replaced by" />
            <ImageVersion image={image.after} />
          </p>
        </li>
      })}
    </ul>
  </section>
}

/** A resource result only earns a badge when it is not the run's own outcome. */
function ResultMark({ row, runSucceeded, health }: { row: Row; runSucceeded: boolean; health?: ResourceHealthAssessment }) {
  const result = row.result
  if (health && (!result || result.status === "succeeded")) return <StatusBadge status="Unhealthy" tone="destructive" />
  if (!result) return runSucceeded ? null : <span className="text-xs text-muted-foreground">Not reached</span>
  if (result.status !== "succeeded") return <StatusBadge status={result.status} />
  return result.attemptCount > 1 ? <span className="text-xs text-muted-foreground">{result.attemptCount} attempts</span> : null
}

function ResourceRow({ row, plan, runSucceeded, defaultOpen, health }: { row: Row; plan: PlanState; runSucceeded: boolean; defaultOpen: boolean; health?: ResourceHealthAssessment }) {
  const name = `${row.identity.kind} ${row.identity.name}`
  const change = plan.status === "loaded" ? plan.record.plan.changes.find((item) => identityKey(item.identity) === identityKey(row.identity)) : undefined
  const failure = row.result?.failureDetail || (row.result?.status === "failed" ? row.result.message : undefined)
  return <Collapsible defaultOpen={defaultOpen} className="border-b last:border-b-0">
    <CollapsibleTrigger className="w-full justify-between gap-3 rounded-none px-1 py-2.5 text-left font-normal focus-visible:ring-inset">
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        {row.kind ? <Badge variant={kindTone[row.kind]} size="sm" className="uppercase">{row.kind}</Badge> : <Badge variant="secondary" size="sm">{row.result?.action || "applied"}</Badge>}
        <span className="min-w-0 break-words text-sm font-medium">{name}</span>
        {row.identity.namespace && <span className="text-xs text-muted-foreground">{row.identity.namespace}</span>}
        {row.takeover && <Badge variant="warning" size="sm">Ownership takeover</Badge>}
      </span>
      <ResultMark row={row} runSucceeded={runSucceeded} health={health} />
    </CollapsibleTrigger>
    <CollapsibleContent>
      <div className="space-y-3 pb-4 pl-1 text-sm">
        {failure && <Alert tone="destructive" variant="inline" role="alert"><Alert.Icon /><Alert.Title>{name} failed{row.result && row.result.attemptCount > 1 ? ` after ${row.result.attemptCount} attempts` : ""}</Alert.Title><Alert.Description className="break-words">{failure}</Alert.Description></Alert>}
                {row.changedPaths && row.changedPaths.length > 0 && <p className="text-muted-foreground">Changed fields: <span className="break-all font-mono text-xs text-foreground">{row.changedPaths.join(", ")}</span></p>}
        {!row.kind ? null
          : plan.status === "loading" ? <SectionLoading label={`Loading diff of ${name}`} />
            : change ? <div className="overflow-hidden rounded-lg border"><ManifestDiff before={change.before} after={change.after} changedPaths={change.changedPaths} takeover={change.takeover} /></div>
              : <p className="text-muted-foreground">The diff of this run is no longer available.</p>}
      </div>
    </CollapsibleContent>
  </Collapsible>
}

/**
 * What one rollout-history entry deployed: the images it rolled out, every resource
 * it created, updated or deleted with its result and diff, and what can be done next.
 */
export function DeploymentSheet({ applicationId, deployment, startedBy, actions, onOpenChange }: {
  applicationId: string
  deployment: Deployment | null
  startedBy: string
  /** Rollback, retry or restore for this run, as the history row offers them. */
  actions?: ReactNode
  onOpenChange: (open: boolean) => void
}) {
  const operationId = deployment?.operationId
  const planId = deployment?.planId
  const [state, setState] = useState<{ id: string; detail?: DeploymentDetail; error?: unknown } | null>(null)
  const [retry, setRetry] = useState(0)
  const [plan, setPlan] = useState<{ id: string; record: PlanRecord | null } | null>(null)
  useEffect(() => {
    if (!operationId) return
    const controller = new AbortController()
    api<DeploymentDetail>(`/api/v1/applications/${encodeURIComponent(applicationId)}/deployments/${encodeURIComponent(operationId)}`, { signal: controller.signal })
      .then((detail) => { if (!controller.signal.aborted) setState({ id: operationId, detail }) })
      .catch((error) => { if (!controller.signal.aborted) setState({ id: operationId, error }) })
    return () => controller.abort()
  }, [applicationId, operationId, retry])
  // The plan carries the diffs and the images; it is loaded with the sheet.
  useEffect(() => {
    if (!planId) return
    const controller = new AbortController()
    api<PlanRecord>(`/api/v1/plans/${encodeURIComponent(planId)}`, { signal: controller.signal })
      .then((record) => { if (!controller.signal.aborted) setPlan({ id: planId, record }) })
      .catch(() => { if (!controller.signal.aborted) setPlan({ id: planId, record: null }) })
    return () => controller.abort()
  }, [planId])

  const planState: PlanState = !planId ? { status: "missing" } : plan?.id !== planId ? { status: "loading" } : plan.record ? { status: "loaded", record: plan.record } : { status: "missing" }
  const current = state?.id === operationId ? state : null
  const rows = current?.detail ? rowsOf(current.detail) : []
  const failed = rows.filter((row) => row.result?.status === "failed").length
  const runSucceeded = deployment?.status === "succeeded"
  const unhealthy = new Map((deployment?.verification?.status === "unhealthy" || deployment?.verification?.status === "progressing" ? deployment.verification.resources ?? [] : []).map((resource) => [objectKey(resource.identity), resource]))
  const duration = deployment ? runDuration(deployment.startedAt, deployment.finishedAt) : null
  return <Sheet side="right" open={deployment !== null} onOpenChange={onOpenChange}>
    <SheetContent className="flex w-full max-w-full flex-col lg:max-w-[min(68rem,64vw)]">
      {deployment && <>
        <SheetHeader className="shrink-0 px-5 pt-5 pb-3">
          <SheetTitle className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {deployment.type === "rollback" ? "Rollback" : "Deployment"} of
            <span className="inline-flex items-center gap-0.5"><span className="font-mono" title={deployment.revision}>{deployment.revision?.slice(0, 7) ?? "unknown revision"}</span>{deployment.revision && <CopySha sha={deployment.revision} />}</span>
            {(() => { const outcome = rolloutOutcome(deployment); return <StatusBadge status={outcome.label} tone={outcome.tone} /> })()}
          </SheetTitle>
          <SheetDescription>
            {startedBy} · <time dateTime={deployment.finishedAt ?? deployment.startedAt} title={new Date(deployment.finishedAt ?? deployment.startedAt).toLocaleString()}>{ago(deployment.finishedAt ?? deployment.startedAt)}</time>
            {duration && ` · took ${duration}`}
            {deployment.rollbackRevision && ` · restored ${deployment.rollbackRevision.slice(0, 7)}`}
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="space-y-5 px-5 pt-1 pb-6">
          {!runSucceeded && deployment.message && <Alert tone={deployment.status === "failed" ? "destructive" : "warning"} variant="inline"><Alert.Icon /><Alert.Title>{deployment.status === "failed" ? "The run failed" : "The run was cancelled"}</Alert.Title><Alert.Description className="break-words">{deployment.message}</Alert.Description></Alert>}
          <RolloutSteps deployment={deployment} rows={current?.detail ? rows : null} />
          {planState.status === "loading" ? <Skeleton className="h-24 w-full motion-reduce:animate-none" /> : planState.status === "loaded" && <ImageSummary changes={planState.record.plan.changes} />}
          {current?.error ? <Alert tone="destructive" variant="inline" role="alert"><Alert.Icon /><Alert.Title>The deployed resources could not be loaded</Alert.Title><Alert.Description>{errorMessage(current.error)}</Alert.Description><Alert.Actions><Button variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>Retry</Button></Alert.Actions></Alert>
            : !current ? <SectionLoading label="Loading deployed resources" />
              : rows.length === 0 ? <EmptyState title="Nothing was changed" description="Git and the cluster already matched; this run applied no resource changes." />
                : <section aria-label="Deployed resources" className="space-y-1">
                  <h3 className="text-sm font-medium">
                    {rows.length} resource{rows.length === 1 ? "" : "s"}{failed > 0 && <span className="font-normal text-muted-foreground"> · {failed} failed</span>}
                  </h3>
                  <div>{rows.map((row) => <ResourceRow key={identityKey(row.identity)} row={row} plan={planState} runSucceeded={runSucceeded} health={unhealthy.get(objectKey(row.identity))} defaultOpen={rows.length === 1 || row.result?.status === "failed"} />)}</div>
                </section>}
        </SheetBody>
        {actions && <SheetFooter className="shrink-0 flex-row flex-wrap justify-end gap-2 border-t px-5 py-3">{actions}</SheetFooter>}
      </>}
    </SheetContent>
  </Sheet>
}
