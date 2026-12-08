"use client"

import { useEffect, useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDown01Icon, ArrowRight02Icon, CancelCircleIcon, CheckmarkCircle02Icon, Clock01Icon, Copy01Icon, MinusSignCircleIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import { Alert } from "@/components/panelui/alert"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Table } from "@/components/panelui/table"
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/panelui/sheet"
import { ManifestDiff } from "@/components/manifest-diff"
import { SectionLoading } from "@/components/section-loading"
import { useToast } from "@/components/toast-provider"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState, StatusBadge } from "@/components/ui-kit"
import { api, errorMessage } from "@/lib/api"
import { parseImage } from "@/lib/container-image"
import { imageChanges } from "@/lib/image-changes"
import { ago, runDuration } from "@/lib/relative-time"
import { conciseKubernetesMessage } from "@/lib/kubernetes-message"
import { appliedState, healthState, rolloutOutcome, type CellState } from "@/lib/rollout-verification"
import { identityKey } from "@/lib/topology-view"
import type { Change, Deployment, DeploymentDetail, Identity, PlanRecord } from "@/lib/types"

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

const objectKey = (identity: Identity) => `${identity.kind}/${identity.namespace ?? ""}/${identity.name}`

const cellIcon = { success: CheckmarkCircle02Icon, destructive: CancelCircleIcon, warning: Clock01Icon, muted: MinusSignCircleIcon }
const cellTone = { success: "text-success-foreground dark:text-success", destructive: "text-destructive", warning: "text-warning-foreground dark:text-warning", muted: "text-muted-foreground" }

/** A status in a table cell: icon and word, quiet unless something is wrong. */
function StateCell({ state }: { state: CellState }) {
  return <span className="inline-flex min-w-0 items-start gap-1.5 text-sm">
    <HugeiconsIcon icon={cellIcon[state.tone]} strokeWidth={1.8} aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${cellTone[state.tone]}`} />
    <span className="min-w-0"><span className={state.tone === "muted" ? "text-muted-foreground" : state.tone === "destructive" ? "text-destructive" : ""}>{state.label}</span>
      {state.reason && <span className="block text-xs text-muted-foreground">{state.reason}</span>}</span>
  </span>
}

/** Where the health verdict comes from, for the header. */
function healthSource(deployment: Deployment) {
  const verification = deployment.verification
  if (deployment.status !== "succeeded" || !verification) return null
  if (verification.status === "unknown") return "no health recorded after the sync"
  if (verification.status === "superseded") return "replaced before the health gate decided"
  const via = verification.source === "gate" ? "health gate" : "health observed"
  if (verification.status === "verifying") return `${via}, still checking`
  const after = verification.at ? runDuration(deployment.finishedAt ?? deployment.startedAt, verification.at) : null
  return after ? `${via} ${after} after the sync` : `${via} after the sync`
}

/** The one thing to act on when the rollout did not land: which workloads, and why. */
function HealthAlert({ deployment }: { deployment: Deployment }) {
  const verification = deployment.verification
  if (deployment.status !== "succeeded" || !verification || !["unhealthy", "progressing"].includes(verification.status)) return null
  const broken = (verification.resources ?? []).filter((resource) => resource.status !== "Healthy")
  const title = verification.status === "unhealthy" ? "Applied, but not healthy afterwards" : "Applied, but not ready in time"
  return <Alert tone={verification.status === "unhealthy" ? "destructive" : "warning"} variant="inline">
    <Alert.Icon /><Alert.Title>{title}</Alert.Title>
    <Alert.Description>
      {broken.length ? <ul className="space-y-1.5">{broken.map((resource) => <li key={objectKey(resource.identity)} className="break-words">
        <span className="font-medium text-foreground">{resource.identity.kind} {resource.identity.name}</span> · {resource.reason}
        {resource.message && <span className="block line-clamp-3" title={resource.message}>{conciseKubernetesMessage(resource.message)}</span>}
      </li>)}</ul> : [verification.reason, verification.message && conciseKubernetesMessage(verification.message)].filter(Boolean).join(": ")}
    </Alert.Description>
  </Alert>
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

function ResourceRow({ row, plan, deployment, defaultOpen }: { row: Row; plan: PlanState; deployment: Deployment; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const name = `${row.identity.kind} ${row.identity.name}`
  const change = plan.status === "loaded" ? plan.record.plan.changes.find((item) => identityKey(item.identity) === identityKey(row.identity)) : undefined
  const failure = row.result?.failureDetail || (row.result?.status === "failed" ? row.result.message : undefined)
  const detailId = `deployment-resource-${identityKey(row.identity).replace(/[^a-zA-Z0-9_-]/g, "-")}`
  return <>
    <Table.Row className={open ? "border-b-0" : undefined}>
      <Table.Cell className="w-0">{row.kind ? <Badge variant={kindTone[row.kind]} size="sm" className="uppercase">{row.kind}</Badge> : <Badge variant="secondary" size="sm">{row.result?.action || "applied"}</Badge>}</Table.Cell>
      <Table.Cell className="min-w-48 whitespace-normal">
        <p className="break-words text-sm font-medium">{name}</p>
        <p className="text-xs text-muted-foreground">{row.identity.namespace || "cluster-scoped"}{row.takeover && " · ownership takeover"}</p>
      </Table.Cell>
      <Table.Cell className="whitespace-normal"><StateCell state={appliedState(row.result, row.kind, deployment.status)} /></Table.Cell>
      <Table.Cell className="whitespace-normal"><StateCell state={healthState(row.identity, row.kind, deployment)} /></Table.Cell>
      <Table.Cell align="end" className="w-0">
        <Button type="button" variant="ghost" size="icon-sm" aria-expanded={open} aria-controls={detailId} aria-label={`${open ? "Hide" : "Show"} changes of ${name}`} onClick={() => setOpen((value) => !value)}>
          <HugeiconsIcon icon={ArrowDown01Icon} strokeWidth={2} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
        </Button>
      </Table.Cell>
    </Table.Row>
    {open && <Table.Row id={detailId} className="hover:bg-transparent">
      <Table.Cell colSpan={5} className="whitespace-normal pt-0 pb-4">
        <div className="space-y-3 text-sm">
          {failure && <Alert tone="destructive" variant="inline" role="alert"><Alert.Icon /><Alert.Title>Kubernetes rejected {name}</Alert.Title><Alert.Description className="break-words">{conciseKubernetesMessage(failure)}</Alert.Description></Alert>}
          {row.changedPaths && row.changedPaths.length > 0 && <p className="text-muted-foreground">Changed fields: <span className="break-all font-mono text-xs text-foreground">{row.changedPaths.join(", ")}</span></p>}
          {!row.kind ? null
            : plan.status === "loading" ? <SectionLoading label={`Loading diff of ${name}`} />
              : change ? <div className="overflow-hidden rounded-lg border"><ManifestDiff before={change.before} after={change.after} changedPaths={change.changedPaths} takeover={change.takeover} /></div>
                : <p className="text-muted-foreground">The diff of this run is no longer available.</p>}
        </div>
      </Table.Cell>
    </Table.Row>}
  </>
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
  const runSucceeded = deployment?.status === "succeeded"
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
            {healthSource(deployment) && ` · ${healthSource(deployment)}`}
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="space-y-5 px-5 pt-1 pb-6">
          {!runSucceeded && deployment.message && <Alert tone={deployment.status === "failed" ? "destructive" : "warning"} variant="inline"><Alert.Icon /><Alert.Title>{deployment.status === "failed" ? "The run failed" : "The run was cancelled"}</Alert.Title><Alert.Description className="break-words">{deployment.message}</Alert.Description></Alert>}
          <HealthAlert deployment={deployment} />
          {planState.status === "loading" ? <Skeleton className="h-24 w-full motion-reduce:animate-none" /> : planState.status === "loaded" && <ImageSummary changes={planState.record.plan.changes} />}
          {current?.error ? <Alert tone="destructive" variant="inline" role="alert"><Alert.Icon /><Alert.Title>The deployed resources could not be loaded</Alert.Title><Alert.Description>{errorMessage(current.error)}</Alert.Description><Alert.Actions><Button variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>Retry</Button></Alert.Actions></Alert>
            : !current ? <SectionLoading label="Loading deployed resources" />
              : rows.length === 0 ? <EmptyState title="Nothing was changed" description="Git and the cluster already matched; this run applied no resource changes." />
                : <section aria-label="Deployed resources" className="space-y-2">
                  <h3 className="text-sm font-medium">Resources</h3>
                  <Table aria-label="Deployed resources" density="compact" className="[&_td]:align-top">
                    <Table.Header><Table.Row>
                      <Table.Head><span className="sr-only">Change</span></Table.Head><Table.Head>Resource</Table.Head><Table.Head>Kubernetes</Table.Head><Table.Head>Health after the rollout</Table.Head><Table.Head><span className="sr-only">Details</span></Table.Head>
                    </Table.Row></Table.Header>
                    <Table.Body>{rows.map((row) => <ResourceRow key={identityKey(row.identity)} row={row} plan={planState} deployment={deployment} defaultOpen={row.result?.status === "failed"} />)}</Table.Body>
                  </Table>
                </section>}
        </SheetBody>
        {actions && <SheetFooter className="shrink-0 flex-row flex-wrap justify-end gap-2 border-t px-5 py-3">{actions}</SheetFooter>}
      </>}
    </SheetContent>
  </Sheet>
}
