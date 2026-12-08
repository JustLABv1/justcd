"use client"

import Link from "next/link"
import type { ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowRight01Icon, ServerStack01Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/panelui/button"
import { Card } from "@/components/panelui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { StatusBadge } from "@/components/ui-kit"
import { operationContext } from "@/components/application/helpers"
import { clusterHealth } from "@/lib/connection-health"
import { ago } from "@/lib/relative-time"
import { summarizeRuntime } from "@/lib/runtime-summary"
import type { ApplicationStatus } from "@/lib/application-status"
import type { ClusterStatus } from "@/hooks/use-cluster-statuses"
import type { Application, Operation, PlanRecord, ResourceTopology, WorkspaceMember } from "@/lib/types"

const trailingArrow = <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} data-icon="inline-end" aria-hidden="true" />
const clusterTone = { healthy: "success", warning: "warning", critical: "destructive", unknown: "neutral" } as const

/** One compact status Card: small label, readable status, one muted line, the action beside it. */
function StatusCard({ label, status, detail, action, loading = false }: { label: string; status: ReactNode; detail: ReactNode; action?: ReactNode; loading?: boolean }) {
  return <Card size="sm" aria-label={label} className="min-w-0">
    <Card.Content className="flex h-full items-start justify-between gap-3">
      {loading ? <Skeleton className="h-14 w-full motion-reduce:animate-none" /> : <>
        <div className="min-w-0 space-y-1.5">
          <h2 className="text-xs font-medium text-muted-foreground">{label}</h2>
          <div className="flex min-w-0 flex-wrap items-center gap-2">{status}</div>
          <p className="text-sm break-words text-muted-foreground">{detail}</p>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </>}
    </Card.Content>
  </Card>
}

/**
 * The application at a glance, above every tab: runtime health, Git sync, the last
 * deployment run and where the application is deployed. Modelled on the status
 * panel of GitOps controllers so the four questions are answered before any tab is opened.
 */
export function ApplicationStatusStrip({ application, status, topology, topologyPending, plans, operations, operationsPending, operationsError = null, members, cluster, canDeploy, busy, onOpenHealth, onSelectTab, onRetry }: {
  application: Application
  status: ApplicationStatus
  topology: ResourceTopology | null
  topologyPending: boolean
  plans: PlanRecord[]
  operations: Operation[]
  operationsPending: boolean
  operationsError?: unknown
  members: WorkspaceMember[]
  cluster?: ClusterStatus
  canDeploy: boolean
  busy: boolean
  onOpenHealth: () => void
  onSelectTab: (tab: string) => void
  onRetry: () => void
}) {
  const runtime = summarizeRuntime(topology)
  const healthStatus = application.healthCondition?.status ?? "Unknown"
  const healthDetail = topologyPending ? "Waiting for the first observation"
    : runtime.total === 0 ? "No workloads with a health check"
      : `${runtime.healthy} of ${runtime.total} workloads healthy${runtime.degraded ? ` · ${runtime.degraded} degraded` : runtime.progressing ? ` · ${runtime.progressing} progressing` : ""}`
  // One signal per record: the runtime card carries the colour when the runtime is the worse state.
  const runtimeWorse = status.runtime.reliable && status.runtime.observed && !["Healthy", "Unknown"].includes(status.runtime.status)

  const synced = application.lastSyncedRevision
  const pending = status.pendingChanges
  const syncDetail = <>
    Tracking <span className="font-medium text-foreground">{application.branchTest?.revision ?? application.revision}</span>
    {synced ? <> · deployed <span className="font-mono text-foreground" title={synced}>{synced.slice(0, 7)}</span></> : " · never deployed"}
    {pending > 0 ? ` · ${pending} change${pending === 1 ? "" : "s"} pending` : status.plan.state === "stale" || status.plan.state === "expired" ? " · plan outdated" : ""}
  </>

  const lastRun = operations.find((operation) => operation.type !== "resource_action" && operation.status !== "queued" && operation.status !== "running")
  const activeRun = operations.find((operation) => operation.type !== "resource_action" && (operation.status === "queued" || operation.status === "running"))
  const shownRun = activeRun ?? lastRun
  const context = shownRun ? operationContext(shownRun, plans, members) : null
  const failedResources = shownRun?.progress?.resources?.filter((resource) => resource.status === "failed").length ?? 0
  const canRetry = canDeploy && !application.decommissioning && lastRun?.status === "failed" && lastRun.type === "sync" && !activeRun

  const health = cluster ? clusterHealth(cluster.cluster, cluster.agent, [application]) : null
  const namespaces = application.namespaces.map((binding) => binding.namespace)

  return <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" role="group" aria-label="Application status">
    <StatusCard label="App health" loading={topologyPending && !application.healthCondition}
      status={<StatusBadge status={healthStatus} />}
      detail={healthDetail}
      action={<Button size="sm" variant="outline" onClick={onOpenHealth}>Details</Button>} />
    <StatusCard label="Sync status"
      status={<>
        <StatusBadge status={status.sync} tone={runtimeWorse ? "neutral" : undefined} />
        {status.paused && <StatusBadge status="Auto-sync paused" tone="neutral" />}
      </>}
      detail={syncDetail}
      action={pending > 0 ? <Button size="sm" variant="outline" onClick={() => onSelectTab("changes")}>Review{trailingArrow}</Button> : undefined} />
    <StatusCard label={activeRun ? "Current sync" : "Last sync"} loading={operationsPending}
      status={shownRun ? <StatusBadge status={shownRun.status} /> : <StatusBadge status="Never synced" tone="neutral" />}
      detail={shownRun && context ? <>
        {context.revision && <span className="font-mono text-foreground" title={context.revision}>{context.revision.slice(0, 7)} · </span>}
        {context.source} · <time dateTime={shownRun.startedAt} title={new Date(shownRun.startedAt).toLocaleString()}>{ago(shownRun.finishedAt ?? shownRun.startedAt)}</time>
        {context.duration && !activeRun ? ` · took ${context.duration}` : ""}
        {failedResources > 0 ? ` · ${failedResources} resource${failedResources === 1 ? "" : "s"} failed` : ""}
        {lastRun?.status === "failed" && lastRun.nextRetryAt && !activeRun ? " · automatic retry scheduled" : ""}
      </> : operationsError != null ? "Recent runs could not be loaded" : "No deployment has run yet"}
      action={canRetry
        ? <Button size="sm" variant="outline" disabled={busy} onClick={onRetry}>Retry</Button>
        : <Button size="sm" variant="outline" onClick={() => onSelectTab("activity")}>History{trailingArrow}</Button>} />
    <StatusCard label="Destination"
      status={<>
        <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-semibold">
          <HugeiconsIcon icon={ServerStack01Icon} strokeWidth={1.8} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate" title={application.clusterName || application.clusterId}>{application.clusterName || application.clusterId}</span>
        </span>
        {health && <StatusBadge status={health.label} tone={clusterTone[health.level]} />}
      </>}
      detail={<>
        {namespaces.length === 1 ? "Namespace" : "Namespaces"} <span className="text-foreground">{namespaces.join(", ") || "none"}</span>
        {health && health.level !== "healthy" && health.level !== "unknown" ? ` · ${health.detail}` : ""}
      </>}
      action={<Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/workspaces/${application.workspaceId}/connections/clusters`} />}>Cluster{trailingArrow}</Button>} />
  </div>
}
