"use client"

import { scheduleHold } from "@/lib/run-progress"
import Link from "next/link"
import { useEffect, useState, type ReactElement, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowRight01Icon } from "@hugeicons/core-free-icons"
import { Card } from "@/components/panelui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { StatusBadge, statusTone } from "@/components/ui-kit"
import { api } from "@/lib/api"
import { clusterHealth } from "@/lib/connection-health"
import { ago, runDuration } from "@/lib/relative-time"
import { runtimeSignal } from "@/lib/topology-map"
import { summarizeRuntime } from "@/lib/runtime-summary"
import { runtimeFreshness } from "@/lib/runtime-health"
import { conciseKubernetesMessage } from "@/lib/kubernetes-message"
import { rolloutOutcome } from "@/lib/rollout-verification"
import type { ApplicationStatus } from "@/lib/application-status"
import type { ClusterStatus } from "@/hooks/use-cluster-statuses"
import type { Application, Deployment, Operation, ResourceTopology, WorkspaceMember } from "@/lib/types"

/**
 * One compact status Card, the whole Card being the link to where the detail lives:
 * label, then the status badge with its value, then one muted line. No buttons inside,
 * so the four cards keep one height and one shape whatever their state.
 */
function StatusCard({ label, badge, value, detail, render, loading = false }: { label: ReactNode; badge: ReactNode; value: ReactNode; detail: ReactNode; render: ReactElement; loading?: boolean }) {
  return <Card size="sm" render={render} className="group/status min-w-0 cursor-pointer text-left outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring">
    <Card.Content className="space-y-1.5">
      <span className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
        {label}
        <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} aria-hidden="true" className="size-3.5 opacity-0 transition-opacity group-hover/status:opacity-100 group-focus-visible/status:opacity-100" />
      </span>
      {loading ? <Skeleton className="h-10 w-full motion-reduce:animate-none" /> : <>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">{badge}<span className="min-w-0 max-w-full break-words text-sm font-medium">{value}</span></span>
        <span className="block truncate text-xs text-muted-foreground" title={typeof detail === "string" ? detail : undefined}>{detail}</span>
      </>}
    </Card.Content>
  </Card>
}

function startedBy(item: { actorId?: string; actorName?: string; trigger?: { provider: string } }, members: WorkspaceMember[]) {
  if (item.trigger) return `${item.trigger.provider} push`
  const member = item.actorId ? members.find((candidate) => candidate.id === item.actorId) : undefined
  return member ? member.displayName || member.email : item.actorName || (item.actorId ? "Workspace member" : "Auto-sync")
}

/** "11s ago", ticking coarsely: the age of the runtime observation the App health card shows. */
function useFreshness(observedAt?: string) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 10_000); return () => window.clearInterval(timer) }, [])
  const freshness = runtimeFreshness(observedAt, now)
  return { stale: freshness.stale, label: observedAt ? freshness.label.replace("Runtime observed ", "") : "not observed yet" }
}

/**
 * Where the application runs, for the page heading: the cluster with its connection
 * state as a dot, linking to the cluster connections, and the namespaces.
 */
export function ApplicationDestination({ application, cluster }: { application: Application; cluster?: ClusterStatus }) {
  const health = cluster ? clusterHealth(cluster.cluster, cluster.agent, [application]) : null
  const namespaces = application.namespaces.map((binding) => binding.namespace)
  const dot = { healthy: "bg-success", warning: "bg-warning", critical: "bg-destructive", unknown: "bg-muted-foreground/50" }[health?.level ?? "unknown"]
  const name = application.clusterName || application.clusterId
  return <span className="inline-flex min-w-0 items-center gap-1.5">
    <i aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dot}`} />
    <Link href={`/workspaces/${application.workspaceId}/connections/clusters`} className="truncate rounded-sm underline decoration-transparent underline-offset-2 outline-none transition-colors hover:text-foreground hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring" title={health ? `${name}: ${health.label}${health.level !== "healthy" && health.level !== "unknown" ? ` · ${health.detail}` : ""}` : name}>
      {name}<span className="sr-only">{health ? `, ${health.label}` : ""}</span>
    </Link>
    <span aria-hidden="true">/</span>
    <span className="truncate" title={namespaces.join(", ")}>{namespaces.join(", ") || "no namespace"}</span>
    {health && health.level !== "healthy" && health.level !== "unknown" && <span className="text-warning-foreground dark:text-warning">· {health.label}</span>}
  </span>
}

/** The newest finished deployment, from the rollout history, so revision and actor survive plan expiry. */
function useLatestDeployment(applicationId: string, operations: Operation[]) {
  const finished = operations.find((operation) => operation.type !== "resource_action" && !["queued", "running"].includes(operation.status))
  const key = finished ? `${finished.id}:${finished.status}` : ""
  const [state, setState] = useState<{ key: string; item: Deployment | null } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    api<{ items: Deployment[] }>(`/api/v1/applications/${encodeURIComponent(applicationId)}/deployments?limit=1`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setState({ key, item: result.items[0] ?? null }) })
      .catch(() => { if (!controller.signal.aborted) setState({ key, item: null }) })
    return () => controller.abort()
  }, [applicationId, key])
  return state
}

/**
 * The application at a glance, above every tab: runtime health, Git sync, the last
 * deployment and where the application is deployed. Fixes live elsewhere (the
 * attention digest, Changes, History), so each card only leads there.
 */
export function ApplicationStatusStrip({ application, status, topology, topologyPending, operations, operationsPending, operationsError = null, members, reconnecting = false, onOpenHealth, onSelectTab }: {
  application: Application
  status: ApplicationStatus
  topology: ResourceTopology | null
  topologyPending: boolean
  operations: Operation[]
  operationsPending: boolean
  operationsError?: unknown
  members: WorkspaceMember[]
  /** The live topology stream dropped; the health shown may be old. */
  reconnecting?: boolean
  onOpenHealth: () => void
  onSelectTab: (tab: string) => void
}) {
  const runtime = summarizeRuntime(topology)
  const freshness = useFreshness(application.healthCondition?.observedAt)
  const affected = topology?.nodes.filter(node => runtimeSignal(node) === "degraded") ?? []
  const reported = application.healthCondition?.status ?? "Unknown"
  const healthStatus = reported === "Healthy" && affected.length ? "Degraded" : reported
  const failing = application.healthCondition?.resources?.find((item) => item.status !== "Healthy")
  const healthValue = topologyPending ? "Observing…" : runtime.total === 0 ? affected.length ? `${affected.length} degraded resources` : "No workload checks" : `${runtime.healthy}/${runtime.total} workloads ready`
  const healthDetail = failing ? `${failing.identity.kind} ${failing.identity.name} · ${failing.reason}${failing.message ? `: ${conciseKubernetesMessage(failing.message)}` : ""}` : affected.length ? `${affected[0].identity.kind} ${affected[0].identity.name} · ${affected[0].routingHealth?.label || affected[0].health?.reason || "Degraded"}` : runtime.progressing ? `${runtime.progressing} progressing` : application.healthCondition?.message || "No health report available"
  // One signal per record: a green "Synced" beside a worse runtime stays neutral. A sync
  // problem such as Out of Sync keeps its own colour; it is a different record.
  const runtimeWorse = status.runtime.reliable && status.runtime.observed && !["Healthy", "Unknown"].includes(status.runtime.status)

  const synced = application.lastSyncedRevision
  const tracking = application.branchTest?.revision ?? application.revision
  const pending = status.pendingChanges
  const comparisonCurrent = !reconnecting && !freshness.stale && status.runtime.reliable &&
    status.sync === "synced" && !status.blocked && status.plan.state === "current" && !pending
  const syncDetail = pending > 0 ? `${pending} change${pending === 1 ? "" : "s"} waiting for review`
    : status.plan.state === "stale" || status.plan.state === "expired" ? "Plan out of date · refresh to compare"
      : status.paused ? "Auto-sync paused"
        : comparisonCurrent ? "No changes in the current plan"
          : synced ? `Last synced ${synced.slice(0, 7)} · check for changes` : "Not deployed yet"

  const activeRun = operations.find((operation) => operation.type !== "resource_action" && ["queued", "running"].includes(operation.status))
  const latest = useLatestDeployment(application.id, operations)
  const deployment = latest?.item
  const hold = scheduleHold(activeRun)
  const lastValue = activeRun ? `${activeRun.progress?.completed?.length ?? 0} of ${activeRun.progress?.total ?? 0} resources`
    : deployment ? <><span className="font-mono" title={deployment.revision}>{deployment.revision?.slice(0, 7) ?? "–"}</span> · {ago(deployment.finishedAt ?? deployment.startedAt)}</>
      : "–"
  const duration = deployment ? runDuration(deployment.startedAt, deployment.finishedAt) : null
  // "Succeeded" only means Kubernetes accepted the changes; the outcome says whether they landed.
  const outcome = deployment ? rolloutOutcome(deployment) : null
  // App health beside it already says why; this card only says whether the last rollout landed.
  const landed = !outcome ? null : ({ Unhealthy: "Applied, but not healthy afterwards", "Not ready": "Applied, but not ready in time", Verifying: "Applied; waiting for it to become healthy" } as Record<string, string>)[outcome.label] ?? null
  const lastDetail = activeRun ? `Started ${ago(activeRun.startedAt)} by ${startedBy(activeRun, members)}`
    : landed ? landed
    : deployment ? [startedBy(deployment, members), duration && `took ${duration}`, deployment.failedResources > 0 && `${deployment.failedResources} resource${deployment.failedResources === 1 ? "" : "s"} failed`].filter(Boolean).join(" · ")
      : operationsError != null ? "Recent runs could not be loaded" : "No deployment has run yet"

  const healthLabel = <span className="flex items-center gap-1.5">App health<span className={`font-normal ${freshness.stale || reconnecting ? "text-warning-foreground dark:text-warning" : ""}`} title={application.healthCondition?.observedAt ? `Observed ${new Date(application.healthCondition.observedAt).toLocaleString()} · updates automatically` : undefined}>· {reconnecting ? "reconnecting" : freshness.label}{application.healthCondition?.status === "Partial" ? " · partial" : ""}</span></span>

  return <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3" role="group" aria-label="Application status">
    <StatusCard label={healthLabel} loading={topologyPending && !application.healthCondition} render={<button type="button" onClick={onOpenHealth} aria-label={`App health: ${healthStatus}. Open health details`} />}
      badge={<StatusBadge status={healthStatus} tone={healthStatus === "Healthy" && (reconnecting || freshness.stale) ? "neutral" : undefined} />} value={healthValue} detail={healthDetail} />
    <StatusCard label="Sync status" render={<button type="button" onClick={() => onSelectTab("changes")} aria-label={`Sync status: ${status.sync.replaceAll("_", " ")}. Open changes`} />}
      badge={<StatusBadge status={status.sync} tone={(runtimeWorse || !comparisonCurrent) && statusTone(status.sync) === "success" ? "neutral" : undefined} />}
      value={<>{tracking}{synced ? <> → <span className="font-mono" title={synced}>{synced.slice(0, 7)}</span></> : ""}</>}
      detail={hold ? "Changes queued for deployment" : syncDetail} />
    <StatusCard label={activeRun ? "Current sync" : "Last sync"} loading={operationsPending || (!activeRun && latest === null)} render={<button type="button" onClick={() => onSelectTab(hold ? "changes" : "activity")} aria-label={hold ? `${hold.reason}. ${hold.timing}. Open changes` : "Last sync. Open history"} />}
      badge={activeRun ? <StatusBadge status={activeRun.status} tone={hold ? "warning" : undefined} /> : deployment && outcome ? <StatusBadge status={outcome.label} tone={outcome.tone} /> : <StatusBadge status="Never synced" tone="neutral" />}
      value={hold?.reason ?? lastValue} detail={hold?.timing ?? lastDetail} />
  </div>
}
