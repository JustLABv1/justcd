"use client"

import { useEffect, useState } from "react"
import { Alert } from "@/components/panelui/alert"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/panelui/sheet"
import { ManifestDiff } from "@/components/manifest-diff"
import { SectionLoading } from "@/components/section-loading"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { EmptyState, StatusBadge } from "@/components/ui-kit"
import { api, errorMessage } from "@/lib/api"
import { ago, runDuration } from "@/lib/relative-time"
import { identityKey } from "@/lib/topology-view"
import type { Deployment, DeploymentDetail, Identity, PlanRecord } from "@/lib/types"

const kindTone = { create: "success", update: "info", delete: "destructive" } as const
type Row = { identity: Identity; kind?: "create" | "update" | "delete"; changedPaths?: string[]; takeover?: boolean; result?: DeploymentDetail["resources"][number] }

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

function ResourceRow({ row, plan, planState, onLoadPlan }: { row: Row; plan: PlanRecord | null; planState: "idle" | "loading" | "missing" | "loaded"; onLoadPlan: () => void }) {
  const [open, setOpen] = useState(false)
  const name = `${row.identity.kind} ${row.identity.name}`
  const change = plan?.plan.changes.find((item) => identityKey(item.identity) === identityKey(row.identity))
  const failure = row.result?.failureDetail || (row.result?.status === "failed" ? row.result.message : undefined)
  return <Collapsible open={open} onOpenChange={(next) => { setOpen(next); if (next && row.kind) onLoadPlan() }} className="border-b last:border-b-0">
    <CollapsibleTrigger className="w-full justify-between gap-3 rounded-none px-1 py-2.5 text-left font-normal focus-visible:ring-inset">
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        {row.kind ? <Badge variant={kindTone[row.kind]} size="sm" className="uppercase">{row.kind}</Badge> : <Badge variant="secondary" size="sm">{row.result?.action || "applied"}</Badge>}
        <span className="min-w-0 break-words text-sm font-medium">{name}</span>
        {row.identity.namespace && <span className="text-xs text-muted-foreground">{row.identity.namespace}</span>}
        {row.takeover && <Badge variant="warning" size="sm">Ownership takeover</Badge>}
      </span>
      {row.result ? <StatusBadge status={row.result.status} /> : <span className="text-xs text-muted-foreground">Not reached</span>}
    </CollapsibleTrigger>
    <CollapsibleContent>
      <div className="space-y-3 pb-4 pl-1 text-sm">
        {failure && <Alert tone="destructive" variant="inline" role="alert"><Alert.Icon /><Alert.Title>{name} failed{row.result && row.result.attemptCount > 1 ? ` after ${row.result.attemptCount} attempts` : ""}</Alert.Title><Alert.Description className="break-words">{failure}</Alert.Description></Alert>}
        {row.changedPaths && row.changedPaths.length > 0 && <p className="text-muted-foreground">Changed fields: <span className="break-all font-mono text-xs text-foreground">{row.changedPaths.join(", ")}</span></p>}
        {row.result && !failure && row.result.attemptCount > 1 && <p className="text-muted-foreground">Applied after {row.result.attemptCount} attempts.</p>}
        {!row.kind ? null
          : planState === "loading" || planState === "idle" ? <SectionLoading label={`Loading diff of ${name}`} />
            : change ? <div className="overflow-hidden rounded-lg border"><ManifestDiff before={change.before} after={change.after} changedPaths={change.changedPaths} takeover={change.takeover} /></div>
              : <p className="text-muted-foreground">The diff of this run is no longer available.</p>}
      </div>
    </CollapsibleContent>
  </Collapsible>
}

/**
 * What one rollout-history entry deployed: every resource it created, updated or
 * deleted, with its result and, on demand, the reviewed diff.
 */
export function DeploymentSheet({ applicationId, deployment, startedBy, onOpenChange }: { applicationId: string; deployment: Deployment | null; startedBy: string; onOpenChange: (open: boolean) => void }) {
  const operationId = deployment?.operationId
  const [state, setState] = useState<{ id: string; detail?: DeploymentDetail; error?: unknown } | null>(null)
  const [retry, setRetry] = useState(0)
  const [plan, setPlan] = useState<{ id: string; record: PlanRecord | null; loading: boolean } | null>(null)
  useEffect(() => {
    if (!operationId) return
    const controller = new AbortController()
    api<DeploymentDetail>(`/api/v1/applications/${encodeURIComponent(applicationId)}/deployments/${encodeURIComponent(operationId)}`, { signal: controller.signal })
      .then((detail) => { if (!controller.signal.aborted) setState({ id: operationId, detail }) })
      .catch((error) => { if (!controller.signal.aborted) setState({ id: operationId, error }) })
    return () => controller.abort()
  }, [applicationId, operationId, retry])

  const planId = deployment?.planId
  const planState = !planId ? "missing" : plan?.id !== planId ? "idle" : plan.loading ? "loading" : plan.record ? "loaded" : "missing"
  function loadPlan() {
    if (!planId || plan?.id === planId) return
    setPlan({ id: planId, record: null, loading: true })
    api<PlanRecord>(`/api/v1/plans/${encodeURIComponent(planId)}`)
      .then((record) => setPlan((current) => current?.id === planId ? { id: planId, record, loading: false } : current))
      .catch(() => setPlan((current) => current?.id === planId ? { id: planId, record: null, loading: false } : current))
  }

  const current = state?.id === operationId ? state : null
  const rows = current?.detail ? rowsOf(current.detail) : []
  const failed = rows.filter((row) => row.result?.status === "failed").length
  const revision = deployment?.revision?.slice(0, 7) ?? "unknown revision"
  return <Sheet side="right" open={deployment !== null} onOpenChange={onOpenChange}>
    <SheetContent className="flex w-full max-w-3xl flex-col">
      {deployment && <>
        <SheetHeader className="shrink-0 px-5 pt-5 pb-3">
          <SheetTitle className="flex flex-wrap items-center gap-2">
            {deployment.type === "rollback" ? "Rollback" : "Deployment"} of <span className="font-mono" title={deployment.revision}>{revision}</span>
            <StatusBadge status={deployment.status} />
          </SheetTitle>
          <SheetDescription>
            {startedBy} · <time dateTime={deployment.finishedAt ?? deployment.startedAt} title={new Date(deployment.finishedAt ?? deployment.startedAt).toLocaleString()}>{ago(deployment.finishedAt ?? deployment.startedAt)}</time>
            {runDuration(deployment.startedAt, deployment.finishedAt) && ` · took ${runDuration(deployment.startedAt, deployment.finishedAt)}`}
            {deployment.rollbackRevision && ` · restored ${deployment.rollbackRevision.slice(0, 7)}`}
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="space-y-4 px-5 pt-1 pb-6">
          {deployment.status !== "succeeded" && deployment.message && <Alert tone={deployment.status === "failed" ? "destructive" : "warning"} variant="inline"><Alert.Icon /><Alert.Title>{deployment.status === "failed" ? "The run failed" : "The run was cancelled"}</Alert.Title><Alert.Description className="break-words">{deployment.message}</Alert.Description></Alert>}
          {current?.error ? <Alert tone="destructive" variant="inline" role="alert"><Alert.Icon /><Alert.Title>The deployed resources could not be loaded</Alert.Title><Alert.Description>{errorMessage(current.error)}</Alert.Description><Alert.Actions><Button variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>Retry</Button></Alert.Actions></Alert>
            : !current ? <SectionLoading label="Loading deployed resources" />
              : rows.length === 0 ? <EmptyState title="Nothing was changed" description="Git and the cluster already matched; this run applied no resource changes." />
                : <section aria-label="Deployed resources">
                  <p className="mb-1 text-sm text-muted-foreground">
                    {rows.length} resource{rows.length === 1 ? "" : "s"}{failed > 0 ? ` · ${failed} failed` : ""} · select one for its result and diff
                  </p>
                  <div>{rows.map((row) => <ResourceRow key={identityKey(row.identity)} row={row} plan={plan?.record ?? null} planState={planState} onLoadPlan={loadPlan} />)}</div>
                </section>}
        </SheetBody>
      </>}
    </SheetContent>
  </Sheet>
}
