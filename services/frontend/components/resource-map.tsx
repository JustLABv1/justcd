"use client"

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowUpRight01Icon, Menu01Icon, HierarchySquare01Icon, ArrowRight01Icon, Alert02Icon, InformationCircleIcon, Cancel01Icon, FilterHorizontalIcon, Search01Icon, FocusPointIcon, FullScreenIcon, RefreshIcon, Layers01Icon, Settings02Icon, Globe02Icon, DatabaseIcon, CubeIcon, Router02Icon, ServerStack01Icon, Files01Icon, FileTextIcon, Key01Icon, Shield01Icon, Clock01Icon, PlayIcon, Route01Icon, WorkflowSquare04Icon, Folder01Icon } from "@hugeicons/core-free-icons"
import { Alert } from "@/components/panelui/alert"
import { Badge } from "@/components/panelui/badge"
import { Menu } from "@/components/panelui/menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Button } from "@/components/panelui/button"
import { Inspector } from "@/components/panelui/inspector"
import { Toolbar } from "@/components/panelui/toolbar"
import { Table } from "@/components/panelui/table"
import { Workbench, useWorkbench } from "@/components/panelui/workbench"
import { Disclosure } from "@/components/ui/collapsible"
import { StatusBadge } from "@/components/ui-kit"
import { clusterHealth } from "@/lib/connection-health"
import type { ClusterStatus } from "@/hooks/use-cluster-statuses"
import { resourceSummary } from "@/lib/resource-summary"
import { scheduleHold } from "@/lib/run-progress"
import { ago } from "@/lib/relative-time"
import { runtimeSignal } from "@/lib/topology-map"
import { ContainerList } from "./container-list"
import { ResourceEventList } from "./resource-events"
import styles from "./resource-map.module.css"
import { TopologyFlow } from "./topology-flow"
import { podLabel, podState } from "@/lib/runtime-health"
import { ResourceActions } from "@/components/resource-actions"
import { Input } from "@/components/panelui/input"
import { resourceURLs } from "@/lib/topology-map"
import { problemSource } from "@/lib/topology-cause"
import { conciseKubernetesMessage } from "@/lib/kubernetes-message"
import { identityKey, observed, configurationResource, relatedNodes, syncState, type SyncState } from "@/lib/topology-view"
import type { Application, Identity, ManagedResource, Operation, PlanRecord, ResourceTopology, TopologyNode } from "@/lib/types"

function runtimeDot(node: TopologyNode) {
  const signal = runtimeSignal(node)
  return signal === "healthy" ? "bg-success" : signal === "progressing" ? "bg-warning" : signal === "degraded" ? "bg-destructive" : "bg-muted-foreground/40"
}

const signalLabels = { healthy: "Healthy", progressing: "Progressing", degraded: "Degraded", unknown: "Not observed" } as const
const labels: Record<SyncState, string> = { syncing: "Applying", applied: "Deployed · health separate", failed: "Failed", create: "Will be created", update: "Out of sync", delete: "Will be destroyed", synced: "Deployed", unknown: "State unknown", observed: "Observed" }
const resourceIcons: Record<string, typeof CubeIcon> = {
  Service: Router02Icon, Pod: CubeIcon, Deployment: Layers01Icon,
  ReplicaSet: Files01Icon, StatefulSet: ServerStack01Icon, DaemonSet: WorkflowSquare04Icon,
  Ingress: Globe02Icon, Route: Route01Icon, Gateway: Globe02Icon, HTTPRoute: Route01Icon,
  ConfigMap: FileTextIcon, Secret: Key01Icon,
  PersistentVolumeClaim: DatabaseIcon, PersistentVolume: DatabaseIcon,
  Job: PlayIcon, CronJob: Clock01Icon, Namespace: Folder01Icon,
  ServiceAccount: Shield01Icon, Role: Shield01Icon, RoleBinding: Shield01Icon,
  ClusterRole: Shield01Icon, ClusterRoleBinding: Shield01Icon, NetworkPolicy: Shield01Icon,
}
const iconFor = (kind: string) => resourceIcons[kind] ?? Settings02Icon
function health(node: TopologyNode) {
  if (node.routingHealth) return node.routingHealth.message
  if (node.identity.kind === "Pod" && observed(node)) return podLabel(node)
  if (node.source === "sample") return `Sample · ${node.readiness || node.phase || "unknown"}`
  if (node.health) return node.health.message || node.health.status
  const details = node.healthSummary
  const ready = details?.conditions?.find((item) => item.type === "Ready")
  if (ready?.observedGeneration !== undefined && ready.observedGeneration < (details?.generation ?? 0)) return "Readiness pending current generation"
  if (node.readiness) return node.readiness
  if (details?.readyReplicas !== undefined && details.desiredReplicas !== undefined) return `Ready ${details.readyReplicas}/${details.desiredReplicas} replicas`
  if (details?.numberReady !== undefined && details.desiredScheduled !== undefined) return `Ready ${details.numberReady}/${details.desiredScheduled} pods`
  if (details?.succeeded !== undefined && details.completions !== undefined) return `Completed ${details.succeeded}/${details.completions}`
  if (node.uid && configurationResource(node.identity)) return "No workload health check"
  const condition = ready ?? details?.conditions?.find((item) => ["Failed", "ReplicaFailure"].includes(item.type) && item.status === "True")
  if (!condition && details?.conditions?.some((item) => item.type === "Failed" && item.status === "False")) return "No failure reported"
  if (condition) return `${condition.type}: ${condition.status}${condition.reason ? ` · ${condition.reason}` : ""}`
  if (details?.failureReason) return details.failureReason
  if (node.phase) return `Phase: ${node.phase}`
  return node.uid ? "Health not reported" : "Not observed in cluster"
}
function healthTone(node: TopologyNode) {
  if (node.routingHealth) return node.routingHealth.status === "healthy" ? "text-success-foreground dark:text-success" : node.routingHealth.status === "degraded" ? "text-destructive" : node.routingHealth.status === "progressing" ? "text-warning-foreground dark:text-warning" : "text-muted-foreground"
  if (node.identity.kind === "Pod" && observed(node)) {
    const state = podState(node)
    return state === "ready" || state === "completed" ? "text-success-foreground dark:text-success" : state === "failing" ? "text-destructive" : state === "starting" ? "text-warning-foreground dark:text-warning" : "text-muted-foreground"
  }
  if (node.source === "sample") return "text-muted-foreground"
  if (node.health) return node.health.status === "Healthy" ? "font-medium text-success-foreground dark:text-success" : node.health.status === "Degraded" || node.health.status === "Missing" ? "font-medium text-destructive" : node.health.status === "Progressing" ? "font-medium text-warning-foreground dark:text-warning" : "text-muted-foreground"
  if (node.readiness === "Ready" || node.phase === "Succeeded") return "font-medium text-success-foreground dark:text-success"
  if (node.readiness === "Not ready" || node.phase === "Failed" || node.healthSummary?.failureReason || node.healthSummary?.conditions?.some((item) => ["Failed", "ReplicaFailure"].includes(item.type) && item.status === "True")) return "font-medium text-destructive"
  if (node.readiness === "Unknown") return "font-medium text-warning-foreground dark:text-warning"
  return "text-muted-foreground"
}



function fallback(plan: PlanRecord | null, inventory: ManagedResource[]): ResourceTopology {
  const nodes = new Map<string, TopologyNode>()
  for (const identity of plan?.resources ?? []) nodes.set(identityKey(identity), { id: identityKey(identity), identity, source: "desired" })
  for (const item of inventory) nodes.set(identityKey(item.identity), { id: identityKey(item.identity), identity: item.identity, source: nodes.has(identityKey(item.identity)) ? "desired" : "managed", uid: item.uid, resourceVersion: item.resourceVersion })
  for (const change of plan?.plan.changes ?? []) if (!nodes.has(identityKey(change.identity))) nodes.set(identityKey(change.identity), { id: identityKey(change.identity), identity: change.identity, source: "desired" })
  return { nodes: [...nodes.values()], edges: [], warnings: ["Topology unavailable. Showing inventory without inferred relationships."] }
}

/** On a narrow workbench there is no room for a side rail, so reserve a row above the canvas. */
function MapBar({ children }: { children: ReactNode }) {
  const { compact } = useWorkbench()
  return compact ? <Workbench.Header className="flex min-w-0 justify-center">{children}</Workbench.Header> : null
}

const MIN_DETAILS = 320
const MAX_DETAILS = 720

/** The right edge on a wide workbench: the tool rail beside the map, then a handle that resizes the resource details, then the details. */
function MapSide({ children, rail, width, onWidth, onResizing }: { children: ReactNode; rail: ReactNode; width: number; onWidth: (width: number) => void; onResizing: (resizing: boolean) => void }) {
  const { compact } = useWorkbench()
  const [active, setActive] = useState(false)
  if (compact) return <>{children}</>
  const clamp = (value: number) => Math.round(Math.min(Math.max(value, MIN_DETAILS), MAX_DETAILS))
  const drag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)
    const startX = event.clientX
    const startWidth = width
    setActive(true)
    onResizing(true)
    const move = (next: PointerEvent) => onWidth(clamp(startWidth + startX - next.clientX))
    const end = () => {
      setActive(false)
      onResizing(false)
      target.removeEventListener("pointermove", move)
      target.removeEventListener("pointerup", end)
      target.removeEventListener("pointercancel", end)
    }
    target.addEventListener("pointermove", move)
    target.addEventListener("pointerup", end)
    target.addEventListener("pointercancel", end)
  }
  const keys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const by = event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0
    if (!by) return
    event.preventDefault()
    onWidth(clamp(width + by))
  }
  return <div className="flex h-full min-w-0 flex-1 items-stretch justify-end">
    <div className="flex shrink-0 items-start">{rail}</div>
    {children ? <>
      <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Resource details width" aria-valuenow={width} aria-valuemin={MIN_DETAILS} aria-valuemax={MAX_DETAILS} data-active={active ? "" : undefined} onPointerDown={drag} onKeyDown={keys} onDoubleClick={() => onWidth(392)} className="group/handle flex w-3 shrink-0 cursor-col-resize touch-none items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="h-10 w-1 rounded-full bg-foreground/20 transition-[background-color,height] group-hover/handle:h-16 group-hover/handle:bg-foreground/40 group-focus-visible/handle:h-16 group-focus-visible/handle:bg-ring group-data-active/handle:h-16 group-data-active/handle:bg-foreground/50" />
      </div>
      <div className="flex min-w-0 flex-1 pe-2 [&>*]:h-full">{children}</div>
    </> : null}
  </div>
}

/** Opens the inspector sheet on a narrow workbench when something is selected. */
function ResourceDetailsClose({ onClose }: { onClose: () => void }) {
  const { compact } = useWorkbench()
  if (compact) return null
  return <Button type="button" variant="ghost" size="icon" aria-label="Close resource details" onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} aria-hidden="true" /></Button>
}

function OpenInspector({ open }: { open: boolean }) {
  const { setInspectorOpen } = useWorkbench()
  useEffect(() => { setInspectorOpen(open) }, [open, setInspectorOpen])
  return null
}

export function ResourceMap({ inspection, cluster, queuedPlan, reconnecting = false, application, plan, inventory, operations, topology, onViewDiff, onRefresh, refreshing, canManageResources = false, resourceActionsDisabled = false, onResourceActionComplete, stalePlan = null, conflicts = [], onReviewConflicts, canSyncResources = false, onSyncResource, syncingResource }: {
  inspection?: { id: string } | null
  cluster?: ClusterStatus
  queuedPlan?: PlanRecord
  reconnecting?: boolean
  stalePlan?: PlanRecord | null; conflicts?: Identity[]; onReviewConflicts?: () => void
  /** Sync or retry one resource from the current Git revision (deployer or owner). */
  canSyncResources?: boolean; onSyncResource?: (identity: Identity) => void; syncingResource?: string
  canManageResources?: boolean; resourceActionsDisabled?: boolean; onResourceActionComplete?: () => Promise<void>
  application: Application; plan: PlanRecord | null; inventory: ManagedResource[]; operations: Operation[]
  topology: ResourceTopology | null; onViewDiff: (identity: Identity) => void; onRefresh: () => void; refreshing: boolean
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [mode, setMode] = useState<keyof ReturnType<typeof resourceSummary>["groups"]>("all")
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10000)
    return () => window.clearInterval(timer)
  }, [])
  const [view, setView] = useState<"tree" | "list">("tree")
  const [focus, setFocus] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [notice, setNotice] = useState("")
  const [detailsWidth, setDetailsWidth] = useState(392)
  const [resizing, setResizing] = useState(false)
  const [showAttention, setShowAttention] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const [lastInspection, setLastInspection] = useState<typeof inspection>(null)
  if (inspection && lastInspection !== inspection) {
    setLastInspection(inspection)
    setSelectedId(inspection.id)
    setQuery("")
    setMode("all")
    setFocus(false)
  }
  useEffect(() => {
    if (inspection) root.current?.scrollIntoView({ block: "nearest" })
  }, [inspection])
  const graph = useMemo(() => topology ?? fallback(plan, inventory), [topology, plan, inventory])
  const healthFor = (node: TopologyNode) => health(node)
  const toneFor = (node: TopologyNode) => healthTone(node)
  const operation = operations.find(item => item.type !== "resource_action" && ["queued", "running"].includes(item.status))
    ?? (plan ? operations.find(item => item.planId === plan.id) : undefined)
  const hold = scheduleHold(operation)
  const queued = hold && queuedPlan?.id === operation?.planId ? queuedPlan : undefined
  const currentPlan = queued ?? (plan && Date.parse(plan.expiresAt) > now ? plan : null)
  const connection = cluster && clusterHealth(cluster.cluster, cluster.agent, [application], now)
  const running = operation && ["running", "queued"].includes(operation.status)
  // The latest sync or rollback run, whatever plan it applied: its per-resource results drive failure and retry.
  const lastRun = operations.find((item) => item.type !== "resource_action")
  const runResults = useMemo(() => new Map((lastRun?.progress?.resources ?? []).map((result) => [identityKey(result.identity), result])), [lastRun])
  const resultFor = (node: TopologyNode) => runResults.get(identityKey(node.identity))
  const stateFor = (node: TopologyNode): SyncState => {
    const result = resultFor(node)
    if (lastRun?.status === "failed" && result?.status === "failed") return "failed"
    if (lastRun && ["running", "queued"].includes(lastRun.status) && (result?.status === "running" || result?.status === "retrying")) return "syncing"
    return syncState(node, currentPlan, operation)
  }
  const conflictKeys = useMemo(() => new Set(conflicts.map(identityKey)), [conflicts])
  const isConflict = (node: TopologyNode) => conflictKeys.has(identityKey(node.identity))
  const warnings = [notice, ...graph.warnings].filter((item): item is string => Boolean(item) && !item.startsWith("No managed workloads"))
  const nothingObserved = !graph.nodes.some(node => node.source === "kubernetes")
  const notices = [...warnings, ...(nothingObserved && graph.nodes.length > 0 ? ["No live cluster observations. Showing available plan and inventory data."] : [])]
  const { groups, model, podTotal, missing, restarts, latest } = resourceSummary(
    graph, inventory, currentPlan, application, now, isConflict, node => stateFor(node) === "failed"
  )
  const attention = graph.nodes.filter(node => groups.attention.has(node.id))
  const filter = (next: keyof typeof groups) => {
    setMode(next)
    setFocus(false)
    setQuery("")
    setSelectedId(null)
    setShowAttention(false)
  }
  const selected = graph.nodes.find((node) => node.id === selectedId)
  const selectedManagedResource = selected && inventory.find((resource) => identityKey(resource.identity) === identityKey(selected.identity))
  const related = useMemo(() => selectedId ? relatedNodes(graph, selectedId) : new Set<string>(), [graph, selectedId])
  const needle = query.trim().toLowerCase()
  const listed = graph.nodes.filter(node => groups[mode].has(node.id) &&
    (!needle || `${node.identity.kind} ${node.identity.namespace} ${node.identity.name}`.toLowerCase().includes(needle)))
  const visible = new Set(listed.map(node => node.id))
  async function toggleFullscreen() {
    try { if (document.fullscreenElement === root.current) await document.exitFullscreen(); else await root.current?.requestFullscreen() }
    catch { setNotice("Fullscreen is unavailable in this browser.") }
  }
  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === root.current)
    document.addEventListener("fullscreenchange", update)
    return () => document.removeEventListener("fullscreenchange", update)
  }, [])
  const connections = selected ? graph.edges.filter((edge) => edge.from === selected.id || edge.to === selected.id) : []
  const filterLabels = {
    all: "All resources", desired: "Desired", managed: "Managed", observed: "Observed", untracked: "Untracked",
    missing: "Missing resources or pods", stale: "Stale observations", attention: "Needs attention",
    changes: "Planned changes", create: "Create", update: "Update", delete: "Delete", conflicts: "Conflicts",
    pods: "Pods and gaps", ready: "Ready pods", starting: "Starting pods", failing: "Failing pods", restarted: "Restarted pods",
  }
  const filters = Object.keys(filterLabels) as (keyof typeof groups)[]
  const metrics = [
    { mode: groups.missing.size ? "missing" : groups.managed.size ? "managed" : groups.desired.size ? "desired" : "untracked", title: "Resources",
      value: `${groups.managed.size} managed`,
      detail: [(currentPlan?.resources || groups.desired.size > 0) && `${groups.desired.size} desired`, `${groups.untracked.size} untracked`, groups.missing.size > 0 && `${groups.missing.size} with gaps`].filter(Boolean).join(" · ") },
    { mode: groups.attention.size ? "attention" : "pods", title: "Runtime",
      value: podTotal ? `${groups.ready.size}/${podTotal} pods ready` : "No active pods observed",
      detail: [groups.attention.size && `${groups.attention.size} need attention`, missing && `${missing} missing`, groups.starting.size && `${groups.starting.size} starting`, groups.failing.size && `${groups.failing.size} failing`, restarts && `${restarts} restarts`].filter(Boolean).join(" · ") || (podTotal ? "No reported issues" : "Readiness unavailable") },
    { mode: groups.conflicts.size ? "conflicts" : "changes", title: queued ? "Queued plan" : "Git comparison",
      value: currentPlan ? `${groups.changes.size} planned ${groups.changes.size === 1 ? "change" : "changes"}` : "No current comparison",
      detail: [currentPlan && (["create", "update", "delete"] as const).filter(kind => groups[kind].size).map(kind => `${groups[kind].size} ${kind}`).join(" · "), groups.conflicts.size && `${groups.conflicts.size} conflicts`].filter(Boolean).join(" · ") || (currentPlan ? "No pending changes" : "Check for changes") },
    { mode: groups.stale.size ? "stale" : "observed", title: connection?.label ?? "Cluster observation",
      value: reconnecting ? "Reconnecting" : latest ? `Observed ${ago(new Date(latest).toISOString(), now)}` : "Not observed yet",
      detail: `${groups.observed.size} observed${groups.stale.size ? ` · ${groups.stale.size} stale` : ""}` },
  ] as const

  const selectedResult = selected ? resultFor(selected) : undefined
  // Only resources JustCD manages from Git can be synced on their own: a change in the plan, or a failed result to retry.
  const selectedSyncable = Boolean(selected && !running && canSyncResources && onSyncResource && !application.decommissioning && (stateFor(selected) === "failed" || groups.changes.has(selected.id)))
  const details = selected ? (() => {
    const signal = runtimeSignal(selected)
    const pod = selected.identity.kind === "Pod" && observed(selected)
    const statusLabel = isConflict(selected) ? "Owned elsewhere" : pod ? podLabel(selected) : signal === "unknown" && selected.uid ? "In cluster" : signalLabels[signal]
    const source = problemSource(graph, selected.id)
    const summary = selected.healthSummary
    const routing = selected.routingHealth
    const urls = ["Ingress", "Route"].includes(selected.identity.kind) ? resourceURLs(selected) : []
    const inDiff = (currentPlan ?? plan ?? stalePlan)?.plan.changes.some((change) => identityKey(change.identity) === identityKey(selected.identity))
    const failedResult = selectedResult?.status === "failed" ? selectedResult : undefined
    // The problem in one place: passed on from what it routes to (with a link there), or its own.
    const problem = signal === "degraded" || signal === "progressing"
    const facts: [string, ReactNode][] = [
      ["JustCD", [groups.desired.has(selected.id) && "Desired", groups.managed.has(selected.id) && "Managed", groups.untracked.has(selected.id) && "Untracked"].filter(Boolean).join(" · ") || "Unknown"],
      ["Cluster", groups.observed.has(selected.id) ? (groups.stale.has(selected.id) ? "Stale observation" : "Observed") : "Not observed"],

      ...urls.map((url, index): [string, ReactNode] => [index === 0 ? (urls.length > 1 ? "URLs" : "URL") : "", <Button key={url} variant="link" size="sm" nativeButton={false} render={<a href={url} target="_blank" rel="noopener noreferrer" />} className="h-auto max-w-full justify-start gap-1 p-0 text-left whitespace-normal break-all">{url.replace(/^https?:\/\//, "").replace(/\/$/, "")}<HugeiconsIcon icon={ArrowUpRight01Icon} className="size-3.5 shrink-0" aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></Button>]),
      ...(routing?.backends ?? []).map((backend, index): [string, ReactNode] => [index === 0 ? "Routes to" : "", <span key={`${backend.serviceName}-${index}`}>Service {backend.serviceName}{backend.port ? ` · port ${backend.port}` : ""}<span className="block text-muted-foreground">{backend.readyPods}/{backend.totalPods} pods ready</span></span>]),
      ...(routing && !routing.backends?.length ? [["Endpoints", `${routing.readyPods}/${routing.totalPods} pods ready`] as [string, ReactNode]] : []),
      ...(summary?.desiredReplicas !== undefined ? [["Replicas", `${summary.readyReplicas ?? 0}/${summary.desiredReplicas} ready${summary.updatedReplicas !== undefined && summary.updatedReplicas < summary.desiredReplicas ? ` · ${summary.updatedReplicas} updated` : ""}`] as [string, ReactNode]] : []),
      ...(summary?.desiredScheduled !== undefined ? [["Pods", `${summary.numberReady ?? 0}/${summary.desiredScheduled} ready`] as [string, ReactNode]] : []),
      ...(selected.identity.kind === "Pod" && summary ? [["Containers", `${summary.readyContainers ?? 0}/${summary.totalContainers ?? 0} ready · ${summary.restartCount ?? 0} restarts`] as [string, ReactNode]] : []),
      ...(summary?.completions !== undefined ? [["Completions", `${summary.succeeded ?? 0}/${summary.completions}`] as [string, ReactNode]] : []),
      ["Sync", <span key="sync">{stateFor(selected) === "observed" ? "Live in the cluster" : labels[stateFor(selected)]}{application.autoSyncPaused && <span className="text-muted-foreground"> · auto-sync paused</span>}</span>],
      ...(selectedResult && !failedResult ? [[`Last ${lastRun?.type === "rollback" ? "rollback" : "sync"}`, `${selectedResult.status === "succeeded" ? "Applied" : selectedResult.status} · ${selectedResult.action}${selectedResult.attemptCount > 1 ? ` · attempt ${selectedResult.attemptCount}` : ""}${selectedResult.finishedAt ? ` · ${ago(selectedResult.finishedAt)}` : ""}`] as [string, ReactNode]] : []),
      ["Namespace", selected.identity.namespace || "Cluster scope"],
    ]
    return <aside aria-label="Resource details" className={`${styles.inspector} min-w-0 space-y-5`}>
      <header className="space-y-3">
        <div className="flex items-start gap-3">
          <span className="relative grid size-10 shrink-0 place-items-center rounded-xl bg-foreground/[0.05] text-muted-foreground"><HugeiconsIcon icon={iconFor(selected.identity.kind)} strokeWidth={1.6} className="size-5" aria-hidden="true" /><i aria-hidden="true" className={`absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-card ${runtimeDot(selected)}`} /></span>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">{selected.identity.kind} · {statusLabel}</p>
            <h3 className="mt-0.5 break-all text-base font-semibold">{selected.identity.name}</h3>
          </div>
          <div className="flex shrink-0 items-center">
            {canManageResources && onResourceActionComplete && selectedManagedResource?.identity.namespace && !selectedManagedResource.identity.clusterScoped && <ResourceActions key={selectedManagedResource.uid} applicationID={application.id} resource={selectedManagedResource} disabled={resourceActionsDisabled} onComplete={onResourceActionComplete} />}
            <ResourceDetailsClose onClose={() => { setSelectedId(null); setFocus(false) }} />
          </div>
        </div>
        {(selectedSyncable || inDiff) && <div className="flex flex-wrap gap-2">
          {selectedSyncable && <Button type="button" variant="outline" size="sm" loading={syncingResource === identityKey(selected.identity)} disabled={resourceActionsDisabled || Boolean(syncingResource)} onClick={() => onSyncResource?.(selected.identity)}><HugeiconsIcon icon={RefreshIcon} strokeWidth={1.8} aria-hidden="true" />{failedResult ? "Retry resource" : "Sync resource"}</Button>}
          {inDiff && <Button type="button" variant="outline" size="sm" onClick={async () => { if (document.fullscreenElement === root.current) await document.exitFullscreen(); onViewDiff(selected.identity) }}>View diff<HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} data-icon="inline-end" aria-hidden="true" /></Button>}
        </div>}
      </header>

      {failedResult && <Alert tone="destructive" variant="inline"><Alert.Icon /><Alert.Title>Last {lastRun?.type === "rollback" ? "rollback" : "sync"} failed{failedResult.attemptCount > 1 ? ` after ${failedResult.attemptCount} attempts` : ""}</Alert.Title><Alert.Description className="break-words">{conciseKubernetesMessage(failedResult.failureDetail || failedResult.message || "Kubernetes rejected the resource.")}</Alert.Description></Alert>}
      {problem && (source ? <Alert tone={signal === "degraded" ? "destructive" : "warning"} variant="inline">
        <Alert.Icon /><Alert.Title>{routing?.label || healthFor(selected)}</Alert.Title>
        <Alert.Description>
          <span className="block">Caused by <Button type="button" variant="link" size="sm" className="h-auto p-0 align-baseline" onClick={() => { setSelectedId(source.id); setMode("all") }}>{source.identity.kind} {source.identity.name}</Button></span>
          <span className="mt-1 block line-clamp-3 break-words" title={healthFor(source)}>{conciseKubernetesMessage(healthFor(source))}</span>
        </Alert.Description>
      </Alert> : <Alert tone={signal === "degraded" ? "destructive" : "warning"} variant="inline">
        <Alert.Icon /><Alert.Title>{selected.health?.reason || routing?.label || (signal === "degraded" ? "Not healthy" : "Not ready yet")}</Alert.Title>
        <Alert.Description className="break-words">{conciseKubernetesMessage(routing?.message || healthFor(selected))}</Alert.Description>
      </Alert>)}

      <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
        {facts.map(([key, value], index) => <div key={`${key}-${index}`} className="contents"><dt className="text-muted-foreground">{key}</dt><dd className="min-w-0 break-words">{value}</dd></div>)}
      </dl>

      {observed(selected) && selected.source !== "sample" && selected.identity.namespace && <ResourceEventList key={selected.id} applicationId={application.id} identity={selected.identity} />}

      {summary?.containers && <ContainerList containers={summary.containers} title={selected.identity.kind === "Pod" ? "Containers" : "Images"} />}

      <section aria-label="Related resources" className="space-y-1">
        <h4 className="text-sm font-semibold">Related</h4>
        {connections.length ? <ul className="-mx-2">{connections.map((edge, i) => {
          const other = graph.nodes.find((node) => node.id === (edge.from === selected.id ? edge.to : edge.from))
          if (!other) return null
          const outgoing = edge.from === selected.id
          return <li key={i}><Button type="button" variant="ghost" className="h-auto w-full justify-start gap-2.5 px-2 py-1.5 text-left text-sm font-normal" onClick={() => { setSelectedId(other.id); setMode("all") }}>
            <i aria-hidden="true" className={`size-2 shrink-0 rounded-full ${runtimeDot(other)}`} />
            <span className="min-w-0 flex-1 truncate">{other.identity.kind} {other.identity.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{outgoing ? edge.relation : `${edge.relation} this`}</span>
          </Button></li>
        })}</ul> : <p className="text-sm text-muted-foreground">No relationship detected.</p>}
      </section>

      <Disclosure summary="Kubernetes details" defaultOpen={Boolean(summary?.failureReason) && !source}><div className="space-y-4">
        {summary && <dl className="grid grid-cols-2 gap-3 text-xs [&_dd]:text-sm [&_dd]:tabular-nums">
          {summary.availableReplicas !== undefined && <div><dt className="text-muted-foreground">Available replicas</dt><dd className="mt-0.5 font-medium">{summary.availableReplicas}{summary.desiredReplicas !== undefined ? ` / ${summary.desiredReplicas}` : ""}</dd></div>}
          {summary.updatedScheduled !== undefined && <div><dt className="text-muted-foreground">Updated pods</dt><dd className="mt-0.5 font-medium">{summary.updatedScheduled}{summary.desiredScheduled !== undefined ? ` / ${summary.desiredScheduled}` : ""}</dd></div>}
          {summary.active !== undefined && <div><dt className="text-muted-foreground">Active pods</dt><dd className="mt-0.5 font-medium">{summary.active}</dd></div>}
          {summary.failed !== undefined && <div><dt className="text-muted-foreground">Failed pods</dt><dd className="mt-0.5 font-medium">{summary.failed}</dd></div>}
        </dl>}
        {summary?.failureReason && <p className="text-xs break-words"><strong>{summary.failureReason}</strong>{summary.failureMessage ? ` · ${summary.failureMessage}` : ""}</p>}
        {summary?.conditions?.length ? <div className="space-y-2"><h5 className="text-xs font-semibold">Conditions</h5><ul className="space-y-2">{summary.conditions.map((condition, index) => <li key={`${condition.type}-${index}`} className="text-sm"><Disclosure summary={<span className="flex flex-wrap items-center gap-1.5"><strong>{condition.type}</strong><StatusBadge status={condition.status} />{condition.reason && <span className="font-normal text-muted-foreground">{condition.reason}</span>}</span>}>{condition.message && <p className="whitespace-pre-wrap break-words text-muted-foreground">{condition.message}</p>}{condition.lastTransitionTime && <p className="mt-1 text-sm text-muted-foreground">Transitioned {new Date(condition.lastTransitionTime).toLocaleString()}</p>}</Disclosure></li>)}</ul></div> : null}
        {routing && <p className="text-xs text-muted-foreground">Readiness comes from Kubernetes observations; DNS, TLS, network policies and external HTTP reachability are not tested.</p>}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">{[["API version", selected.identity.apiVersion], ["Source", selected.source], ["Last observed", selected.observedAt ? new Date(selected.observedAt).toLocaleString() : "Not available"], ["Resource version", selected.resourceVersion || "Not available"]].map(([key, value]) => <div key={key}><dt className="text-muted-foreground">{key}</dt><dd className="mt-0.5 break-words font-medium">{value}</dd></div>)}</dl>
      </div></Disclosure>
    </aside>
  })() : null

  const attentionPanel = showAttention ? (
    <aside aria-label="Needs attention" className="space-y-4 p-4">
      <div className="flex items-start justify-between gap-2"><div className="flex items-center gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-destructive/10 text-destructive"><HugeiconsIcon icon={Alert02Icon} strokeWidth={1.6} className="size-5" aria-hidden="true" /></span><div><p className="text-sm font-medium text-muted-foreground">Needs attention</p><h3 className="mt-1 text-base font-semibold">{attention.length} {attention.length === 1 ? "resource" : "resources"}</h3></div></div><ResourceDetailsClose onClose={() => setShowAttention(false)} /></div>
      <ul className="space-y-2">{attention.map((node) => <li key={node.id}><Button type="button" variant="ghost" className="h-auto w-full justify-start gap-3 whitespace-normal py-2.5 text-left text-xs" onClick={() => { setSelectedId(node.id); setShowAttention(false); setMode("all"); setQuery("") }}><i aria-hidden="true" className={`size-2 shrink-0 rounded-full ${runtimeDot(node)}`} /><span className="min-w-0"><span className="block break-all font-medium">{node.identity.kind}/{node.identity.name}</span><span className={`mt-0.5 block ${isConflict(node) ? "text-warning" : toneFor(node)}`}>{isConflict(node) ? "Owned by another application" : stateFor(node) === "failed" ? "Failed" : healthFor(node)}</span></span></Button></li>)}</ul>
      {conflictKeys.size > 0 && onReviewConflicts && <Button type="button" variant="outline" onClick={onReviewConflicts}>Review conflicts</Button>}
    </aside>
  ) : null

  const tools = (orientation: "horizontal" | "vertical") => {
    const vertical = orientation === "vertical"
    return <Toolbar aria-label="Resource map tools" orientation={orientation} className={vertical ? "" : "max-w-full flex-wrap justify-center gap-2"}>
      <Toolbar.Button label={view === "tree" ? "Show as list" : "Show as tree"} onClick={() => setView(view === "tree" ? "list" : "tree")} render={<Button type="button" variant="ghost" size="icon-sm" />}><HugeiconsIcon icon={view === "tree" ? Menu01Icon : HierarchySquare01Icon} strokeWidth={1.8} aria-hidden="true" /></Toolbar.Button>
      <Toolbar.Separator />
      <Popover>
        <PopoverTrigger render={<Button type="button" variant={query ? "secondary" : "ghost"} size="icon-sm" aria-label="Search resources" title="Search resources" />}><HugeiconsIcon icon={Search01Icon} strokeWidth={1.8} aria-hidden="true" /></PopoverTrigger>
        <PopoverContent side={vertical ? "left" : "bottom"} align="start" className="w-64"><Input aria-label="Search resources" placeholder="Find a resource…" autoFocus value={query} onChange={(event) => { setQuery(event.target.value); setMode("all"); setFocus(false) }} /></PopoverContent>
      </Popover>
      <Menu>
        <Menu.Trigger render={<Button type="button" variant={mode !== "all" ? "secondary" : "ghost"} size="icon-sm" aria-label="Filter resources" title="Filter resources" />}><HugeiconsIcon icon={FilterHorizontalIcon} strokeWidth={1.8} aria-hidden="true" /></Menu.Trigger>
        <Menu.Content side={vertical ? "left" : "bottom"} align="start">
          <Menu.RadioGroup value={mode} onValueChange={next => filter(next as keyof typeof groups)}>
            {filters.filter(key => key === "all" || groups[key].size > 0 || key === mode).map(key => (
              <Menu.RadioItem key={key} value={key}>{filterLabels[key]}<Menu.Badge>{groups[key].size}</Menu.Badge></Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu>
      {attention.length > 0 && <Button type="button" variant={showAttention ? "secondary" : "ghost"} size="icon-sm" aria-label={`Needs attention (${attention.length})`} title={`Needs attention (${attention.length})`} aria-pressed={showAttention} className="relative text-destructive hover:text-destructive" onClick={() => { setShowAttention(!showAttention); setSelectedId(null); setFocus(false) }}><HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} aria-hidden="true" /><span aria-hidden="true" className="absolute -right-0.5 -top-0.5 grid min-w-3.5 place-items-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-3.5 text-white">{attention.length}</span></Button>}
      <Toolbar.Separator />
      <Toolbar.Button label="Refresh cluster" onClick={onRefresh} disabled={refreshing} render={<Button type="button" variant="ghost" size="icon-sm" loading={refreshing} />}><HugeiconsIcon icon={RefreshIcon} strokeWidth={1.8} aria-hidden="true" /></Toolbar.Button>
      <Toolbar.Button label={focus ? "Show all resources" : "Focus selection"} aria-pressed={focus} disabled={!selected || view === "list"} onClick={() => setFocus(!focus)} render={<Button type="button" variant={focus ? "secondary" : "ghost"} size="icon-sm" />}><HugeiconsIcon icon={FocusPointIcon} strokeWidth={1.8} aria-hidden="true" /></Toolbar.Button>
      <Toolbar.Button label={fullscreen ? "Exit fullscreen" : "Fullscreen"} onClick={() => void toggleFullscreen()} render={<Button type="button" variant="ghost" size="icon-sm" />}><HugeiconsIcon icon={FullScreenIcon} strokeWidth={1.8} aria-hidden="true" /></Toolbar.Button>
      <Toolbar.Separator />
      <Popover>
        <PopoverTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label="Legend" title="Legend" />}><HugeiconsIcon icon={InformationCircleIcon} strokeWidth={1.8} aria-hidden="true" /></PopoverTrigger>
        <PopoverContent side={vertical ? "left" : "bottom"} align="end" className="w-80 max-w-[calc(100vw-2rem)] gap-3" aria-label="Topology status legend">
          <div className="space-y-1.5"><p className="text-xs font-medium text-foreground">Sync state</p><div className="flex flex-wrap gap-1.5">
            <Badge variant="success" size="sm" dot>Deployed</Badge><Badge variant="warning" size="sm" dot>Out of sync</Badge><Badge variant="info" size="sm" dot>Will be created / applying</Badge><Badge variant="destructive" size="sm" dot>Will be destroyed / failed</Badge>
          </div></div>
          <div className="space-y-1.5"><p className="text-xs font-medium text-foreground">Runtime</p><div className="flex flex-wrap gap-1.5"><Badge variant="success" size="sm" dot>Ready</Badge><Badge variant="warning" size="sm" dot>Progressing</Badge><Badge variant="destructive" size="sm" dot>Degraded</Badge><Badge variant="secondary" size="sm">Not observed</Badge></div><p className="text-xs text-muted-foreground">Runtime readiness is separate from sync. Configuration objects do not require workload health checks.</p></div>
        </PopoverContent>
      </Popover>
    </Toolbar>
  }

  return <section aria-label="Application resource topology" className="mb-6 min-w-0">
    <div ref={root} className={`min-w-0 ${fullscreen ? "flex h-screen flex-col overflow-auto bg-background p-3" : ""}`}>
    <div className="mb-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
      {metrics.map(metric => <Button key={metric.title} type="button" variant={mode === metric.mode ? "secondary" : "outline"}
        aria-pressed={mode === metric.mode} disabled={!groups[metric.mode].size && mode !== metric.mode} title={filterLabels[metric.mode]}
        onClick={() => {
          if (mode !== metric.mode) setView("list")
          filter(mode === metric.mode ? "all" : metric.mode)
        }}
        className="h-auto min-w-0 flex-col items-start justify-start gap-1 whitespace-normal bg-card aria-pressed:ring-2 aria-pressed:ring-primary/40 p-3 text-left disabled:opacity-100">
        <span className="text-xs font-medium text-muted-foreground">{metric.title}</span>
        <span className="text-sm font-semibold">{metric.value}</span>
        <span className={`text-xs font-normal ${metric.mode === "attention" ? "text-destructive" : metric.mode === "stale" || metric.mode === "conflicts" ? "text-warning-foreground dark:text-warning" : "text-muted-foreground"}`}>{metric.detail}</span>
      </Button>)}
    </div>
    <Workbench className={fullscreen ? "min-h-[520px] flex-1" : "h-[max(640px,min(78svh,860px))]"} focusShortcut={false} inspectorWidth={(selected || showAttention ? detailsWidth + 20 : 0) + 56} style={resizing ? { transition: "none" } : undefined}>
      <MapBar>{tools("horizontal")}</MapBar>
      <Workbench.Canvas className="!bg-none !items-stretch !justify-stretch !px-0 !pb-0 !pt-4">
        <div className="flex h-full min-h-0 w-full flex-col gap-3 px-4 pb-4">
          <div className="flex max-h-[38%] min-w-0 shrink-0 flex-col gap-3 overflow-y-auto empty:hidden">
    {query && <p role="status" className="text-sm text-muted-foreground">{listed.length} matching resources</p>}
    {mode !== "all" && <div className="flex items-center justify-between gap-2 text-xs">
      <span>{filterLabels[mode]} · {listed.length} matches</span>
      <Button size="sm" variant="ghost" onClick={() => filter("all")}>Clear filter</Button>
    </div>}
    {(running || operation?.status === "failed") && <Alert tone={hold ? "warning" : operation?.status === "failed" ? "destructive" : "info"} role="status" variant="plain">
      <Alert.Icon />
      <Alert.Title>{operation?.type === "rollback" ? "Rollback" : "Sync"} {operation?.status === "failed" ? "stopped" : operation?.status}
        {hold ? ` · ${hold.reason}` : operation?.progress?.total ? ` · ${operation.progress.completed?.length ?? 0}/${operation.progress.total} steps completed` : ""}
      </Alert.Title>
      <Alert.Description>{hold?.timing ?? (operation?.status === "failed" ? operation.message : operation?.progress?.current ? `${operation.progress.current.kind}/${operation.progress.current.name}` : operation?.message)}</Alert.Description>
    </Alert>}
    {notices.length === 1 && <Alert tone={warnings.length > 0 ? "warning" : "info"} role="status" variant="plain"><Alert.Icon /><Alert.Title>{notices[0]}</Alert.Title></Alert>}
    {notices.length > 1 && <Alert tone={warnings.length > 0 ? "warning" : "info"} role="status" variant="plain"><Alert.Icon /><Alert.Title>Some of this map is not live yet</Alert.Title><Alert.Details label={`${notices.length} notes`} defaultOpen>{notices.map((notice) => <Alert.Item key={notice}>{notice}</Alert.Item>)}</Alert.Details></Alert>}
          </div>
          {view === "list" ? <div className="min-h-0 flex-1 overflow-auto rounded-2xl bg-card">
            <Table aria-label="Application resources" density="compact">
              <Table.Header><Table.Row><Table.Head>Resource</Table.Head><Table.Head>Namespace</Table.Head><Table.Head>Sync</Table.Head><Table.Head>Health</Table.Head><Table.Head>Last result</Table.Head></Table.Row></Table.Header>
              <Table.Body>{listed.map((node) => {
                const result = resultFor(node)
                return <Table.Row key={node.id} aria-selected={node.id === selectedId} onClick={() => setSelectedId(node.id)} className="cursor-pointer">
                  <Table.Cell className="min-w-52 whitespace-normal">
                    <button type="button" className="flex min-w-0 items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={(event) => { event.stopPropagation(); setSelectedId(node.id) }}>
                      <HugeiconsIcon icon={iconFor(node.identity.kind)} strokeWidth={1.6} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0"><span className="block text-xs text-muted-foreground">{node.identity.kind}</span><span className="block break-all text-sm font-medium">{node.identity.name}</span></span>
                    </button>
                  </Table.Cell>
                  <Table.Cell className="text-xs text-muted-foreground">{node.identity.namespace || "Cluster"}</Table.Cell>
                  <Table.Cell>{isConflict(node) ? <StatusBadge status="Conflict" tone="warning" /> : <StatusBadge status={labels[stateFor(node)]} />}</Table.Cell>
                  <Table.Cell className="max-w-64 whitespace-normal [overflow-wrap:anywhere]">{groups.stale.has(node.id) && <Badge variant="warning" size="sm">Stale</Badge>}<span className="flex items-start gap-2"><i aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${runtimeDot(node)}`} /><span className={`text-xs break-words ${toneFor(node)}`}>{healthFor(node)}</span></span></Table.Cell>
                  <Table.Cell className="text-xs text-muted-foreground">{result ? <span className={result.status === "failed" ? "text-destructive" : undefined}>{result.status}{result.attemptCount > 1 ? ` · ${result.attemptCount} attempts` : ""}</span> : "–"}</Table.Cell>
                </Table.Row>
              })}</Table.Body>
            </Table>
            {listed.length === 0 && <p className="p-4 text-sm text-muted-foreground">No resources match the current search or filter.</p>}
          </div> : <TopologyFlow graph={graph} selectedId={selectedId} onSelect={setSelectedId} model={model} visible={visible} focus={focus} related={related} stateFor={stateFor} syncLabels={labels} healthFor={healthFor} toneFor={toneFor} iconFor={iconFor} isConflict={isConflict} />}
        </div>
      </Workbench.Canvas>
      <Workbench.Inspector title="Resource details" className="!justify-end">
        <MapSide rail={tools("vertical")} width={detailsWidth} onWidth={setDetailsWidth} onResizing={setResizing}>{selected || showAttention ? <Inspector.Panel className="h-full w-full [&_[style*='min-width']]:!min-w-0">{selected ? details : attentionPanel}</Inspector.Panel> : null}</MapSide>
      </Workbench.Inspector>
      <OpenInspector open={Boolean(selected) || showAttention} />
    </Workbench>
    </div>
  </section>
}
