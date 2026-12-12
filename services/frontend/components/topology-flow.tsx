"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { conciseKubernetesMessage } from "@/lib/kubernetes-message"
import { HugeiconsIcon } from "@hugeicons/react"
import { FormSelect } from "@/components/form-select"
import { Badge } from "@/components/panelui/badge"
import { Flow } from "@/components/panelui/flow"
import { EmptyState } from "@/components/ui-kit"
import { flowModel, type FlowRow } from "@/lib/topology-flow"
import { runtimeSignal, type RuntimeSignal } from "@/lib/topology-map"
import { podLabel, podState, type PodState } from "@/lib/runtime-health"
import type { SyncState } from "@/lib/topology-view"
import type { ResourceTopology, TopologyNode } from "@/lib/types"

type Icon = Parameters<typeof HugeiconsIcon>[0]["icon"]


type Props = {
  graph: ResourceTopology
  selectedId: string | null
  onSelect: (id: string | null) => void
  query: string
  mode: string
  focus: boolean
  related: ReadonlySet<string>
  stateFor: (node: TopologyNode) => SyncState
  syncLabels: Record<SyncState, string>
  healthFor: (node: TopologyNode) => string
  toneFor: (node: TopologyNode) => string
  iconFor: (kind: string) => Icon
  isChanged: (node: TopologyNode) => boolean
  isConflict: (node: TopologyNode) => boolean
}

const NODE_W = 256
const NODE_H = 96
const GAP_X = 80
const GAP_Y = 20
const ROW_GAP = 32
const GRID_COLUMNS = 4
const MARGIN = 8
/** Smallest starting zoom at which node labels stay legible; larger graphs open here and are panned. */
const MIN_READABLE_ZOOM = 0.8

type Chip = { label: string; color: "success" | "warning" | "destructive" | "muted" }
const signalChip: Record<RuntimeSignal, Chip> = {
  healthy: { label: "Healthy", color: "success" },
  progressing: { label: "Progressing", color: "warning" },
  degraded: { label: "Degraded", color: "destructive" },
  unknown: { label: "Not observed", color: "muted" },
}
const podChip: Record<PodState, Chip["color"]> = { ready: "success", starting: "warning", failing: "destructive", terminating: "muted", completed: "muted", unknown: "muted", sample: "muted" }

/** Workload rollout in a few words, from the replica counts Kubernetes reports. */
function rollout(node: TopologyNode, olderRevisions: number) {
  const health = node.healthSummary
  const parts: string[] = []
  if (health?.desiredReplicas !== undefined) {
    parts.push(`${health.readyReplicas ?? 0}/${health.desiredReplicas} ready`)
    if (health.updatedReplicas !== undefined && health.updatedReplicas < health.desiredReplicas) parts.push(`${health.updatedReplicas} updated`)
  }
  if (olderRevisions > 0) parts.push(`${olderRevisions} older ${olderRevisions === 1 ? "revision" : "revisions"} at zero`)
  const rolling = health?.desiredReplicas !== undefined && health.updatedReplicas !== undefined && health.updatedReplicas < health.desiredReplicas
  return { text: parts.join(" · "), rolling }
}

/** One card per resource, left to right: traffic → service → workload → pods, joined by the topology's own relations. */
export function TopologyFlow(props: Props) {
  const { graph, selectedId, onSelect, query, mode, focus, related, stateFor, syncLabels, healthFor, toneFor, iconFor, isChanged, isConflict } = props
  const model = useMemo(() => flowModel(graph), [graph])
  const navigate = useRef<((id: string) => void) | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ width: number; height: number } | null>(null)
  useEffect(() => {
    const element = stage.current
    if (!element) return
    // The workbench's columns animate open, so wait until the stage has stopped changing size.
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = () => { clearTimeout(timer); timer = setTimeout(() => setBox((current) => current ?? { width: element.clientWidth, height: element.clientHeight }), 250) }
    const observer = new ResizeObserver(settle)
    observer.observe(element)
    settle()
    return () => { observer.disconnect(); clearTimeout(timer) }
  })
  const needle = query.trim().toLowerCase()
  const matches = (node: TopologyNode) =>
    (!needle || `${node.identity.kind} ${node.identity.namespace} ${node.identity.name}`.toLowerCase().includes(needle)) &&
    (mode === "all" || (mode === "observed" ? ["kubernetes", "sample"].includes(node.source) : mode === "conflicts" ? isConflict(node) : isChanged(node)))
  const nodeIndex = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph])
  const filtering = Boolean(needle) || mode !== "all"
  const rowVisible = (row: FlowRow) => {
    if (focus && selectedId) return row.members.has(selectedId) || [...row.members].some((id) => related.has(id))
    return !filtering || [...row.members].some((id) => { const node = nodeIndex.get(id); return node && matches(node) })
  }
  const rows = model.rows.filter(rowVisible)
  const other = model.other.filter((node) => focus && selectedId
    ? node.id === selectedId || related.has(node.id)
    : !filtering || matches(node))
  const isBad = (node: TopologyNode) => isConflict(node) || toneFor(node).includes("text-destructive")

  type Placed = { flowId: string; node: TopologyNode; x: number; y: number; older?: number; missing?: { count: number; desired: number; workload: TopologyNode } }
  type EdgeSpec = { from: string; to: string; color?: "destructive" | "warning"; animated: boolean; dashed?: boolean; label?: string }
  /** The node a problem starts at: a failing workload or pod. Traffic and services in front of it are affected, not the cause. */
  const isCause = (node: TopologyNode) => node.identity.kind === "Pod" ? podState(node) === "failing" : !node.routingHealth && (isBad(node) || runtimeSignal(node) === "degraded")
  const edgeTo = (target: TopologyNode): Pick<EdgeSpec, "color" | "animated"> => {
    const starting = target.identity.kind === "Pod" ? podState(target) === "starting" : runtimeSignal(target) === "progressing"
    return { color: isCause(target) ? "destructive" : starting ? "warning" : undefined, animated: starting }
  }

  const card = ({ flowId, node, x, y, older = 0, missing }: Placed) => {
    if (missing) {
      const failing = runtimeSignal(missing.workload) === "degraded" || isBad(missing.workload)
      return <Flow.Node key={flowId} id={flowId} position={{ x, y }} off onPress={() => onSelect(missing.workload.id)} aria-label={`${missing.count} of ${missing.desired} pods of ${missing.workload.identity.name} not running`} style={{ width: NODE_W, height: NODE_H }}>
        <div className="flex h-full items-start gap-3 p-3">
          <Flow.NodeIcon status={failing ? "destructive" : "warning"}><HugeiconsIcon icon={iconFor("Pod")} strokeWidth={1.6} /></Flow.NodeIcon>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">Pod · Not running</p>
            <Flow.NodeTitle className="truncate">{missing.count} of {missing.desired} {missing.desired === 1 ? "pod" : "pods"} missing</Flow.NodeTitle>
            <Flow.NodeDescription className="truncate">{missing.workload.health?.reason || "Waiting to be created"}</Flow.NodeDescription>
          </div>
        </div>
      </Flow.Node>
    }
    const pod = node.identity.kind === "Pod"
    const workload = ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob"].includes(node.identity.kind)
    const state = pod ? podState(node) : null
    const sync = stateFor(node)
    const flow = workload ? rollout(node, older) : null
    const signal = runtimeSignal(node)
    // A resource in the cluster without a health check (NetworkPolicy, ConfigMap) is present, not unobserved.
    const chip: Chip = isConflict(node) ? { label: "Owned elsewhere", color: "warning" } : pod && state ? { label: podLabel(node), color: podChip[state] } : flow?.rolling ? { label: "Rolling out", color: "warning" } : signal === "unknown" && node.uid ? { label: "In cluster", color: "muted" } : signalChip[signal]
    const cause = isCause(node)
    const routing = node.routingHealth
    const host = node.urls?.[0]?.replace(/^https?:\/\//, "").replace(/\/$/, "")
    // The cause leads with why it fails; traffic in front of it says what it lacks, in a few words.
    const detail = pod ? (cause && node.healthSummary?.waitingReason) || [(node.healthSummary?.restartCount ?? 0) > 0 ? `${node.healthSummary?.restartCount} restarts` : "", node.healthSummary ? `${node.healthSummary.readyContainers ?? 0}/${node.healthSummary.totalContainers ?? 0} containers ready` : ""].filter(Boolean).join(" · ")
      : routing ? (routing.status === "healthy" || routing.status === "unknown" ? host || `${routing.readyPods}/${routing.totalPods} pods ready` : routing.label)
        : cause ? conciseKubernetesMessage(healthFor(node))
          : flow?.text || healthFor(node)
    const absent = node.source === "desired" && !node.uid
    return <Flow.Node key={flowId} id={flowId} position={{ x, y }} off={absent} selected={selectedId === node.id} onPress={() => onSelect(node.id)} aria-label={`${node.identity.kind} ${node.identity.name}: ${chip.label}`} style={{ width: NODE_W, height: NODE_H }}>
      <div className="flex h-full items-start gap-3 p-3">
        <Flow.NodeIcon status={chip.color}><HugeiconsIcon icon={iconFor(node.identity.kind)} strokeWidth={1.6} /></Flow.NodeIcon>
        <div className="min-w-0 flex-1">
          <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="truncate">{node.identity.kind} · <span className={state === "starting" ? "animate-pulse motion-reduce:animate-none" : ""}>{chip.label}</span></span>
            {sync !== "unknown" && sync !== "observed" && <Flow.NodeBadge color="muted" className="shrink-0">{syncLabels[sync]}</Flow.NodeBadge>}
          </p>
          <Flow.NodeTitle className="truncate" title={node.identity.name}>{node.identity.name}</Flow.NodeTitle>
          <Flow.NodeDescription className={`line-clamp-2 break-words ${cause ? "text-destructive" : ""}`} title={cause ? healthFor(node) : undefined}>{detail}</Flow.NodeDescription>
        </div>
      </div>
    </Flow.Node>
  }

  // Columns sit at the same place in every row, so one caption names each.
  const hasTraffic = rows.some((row) => row.traffic.length > 0)
  const hasServices = rows.some((row) => row.services.length > 0)
  const missingOf = (row: FlowRow) => {
    const desired = row.workload.identity.kind === "Pod" ? 0 : row.workload.healthSummary?.desiredReplicas ?? 0
    return { desired, count: Math.max(0, desired - row.pods.length) }
  }
  const hasPods = rows.some((row) => row.workload.identity.kind !== "Pod" && (row.pods.length > 0 || missingOf(row).count > 0))
  const columnNames = [hasTraffic && "Traffic", hasServices && "Services", "Workload", hasPods && "Pods"].filter((name): name is string => Boolean(name))
  const columnX = (name: string) => MARGIN + columnNames.indexOf(name) * (NODE_W + GAP_X)
  const CAPTION = rows.length ? 28 : 0

  const layout = rows.reduce<{ items: { placed: Placed[]; edges: EdgeSpec[] }[]; top: number }>((acc, row) => {
    const { workload } = row
    const pods = workload.identity.kind === "Pod" ? [] : row.pods
    const older = row.groups.filter((group) => group.pods.length === 0).length
    const missing = missingOf(row)
    const ghost: TopologyNode | null = missing.count > 0 ? { id: `${workload.id}:missing`, identity: { ...workload.identity, kind: "Pod", name: `${workload.identity.name}-missing` }, source: "desired" } : null
    const columns: [string, TopologyNode[]][] = [["Traffic", row.traffic], ["Services", row.services], ["Workload", [workload]], ["Pods", ghost ? [...pods, ghost] : pods]]
    // A shared service or config has a separate canvas position in each pipeline.
    // Keep the original resource ID for selection and the details panel.
    const flowId = (id: string) => JSON.stringify([row.id, id])
    const placed: Placed[] = []
    for (const [name, column] of columns) column.forEach((node, r) => placed.push({ flowId: flowId(node.id), node, x: columnX(name), y: acc.top + r * (NODE_H + GAP_Y), older: node.id === workload.id ? older : 0, missing: node === ghost ? { ...missing, workload } : undefined }))
    const tallest = Math.max(...columns.map(([, column]) => column.length))
    let bottom = acc.top + tallest * (NODE_H + GAP_Y) - GAP_Y
    if (row.config.length) {
      // Use the space alongside long pod lists, keeping the pod column clear.
      const besidePods = pods.length > 1 && columnNames.length > 1
      const configCols = besidePods ? columnNames.length - 1 : GRID_COLUMNS
      const configTop = besidePods
        ? acc.top + Math.max(1, row.services.length, row.traffic.length) * (NODE_H + GAP_Y)
        : bottom + GAP_Y
      row.config.forEach((node, index) => placed.push({
        flowId: JSON.stringify([row.id, "config", node.id]),
        node,
        x: MARGIN + (index % configCols) * (NODE_W + GAP_X),
        y: configTop + Math.floor(index / configCols) * (NODE_H + GAP_Y),
      }))
      bottom = Math.max(bottom, configTop + Math.ceil(row.config.length / configCols) * (NODE_H + GAP_Y) - GAP_Y)
    }
    const edges: EdgeSpec[] = []
    for (const edge of graph.edges) {
      if (edge.relation !== "routes to") continue
      const from = row.traffic.find((node) => node.id === edge.from)
      const to = row.services.find((node) => node.id === edge.to)
      if (!from || !to) continue
      const port = from.routingHealth?.backends?.find((backend) => backend.serviceName === to.identity.name)?.port
      edges.push({ from: from.id, to: to.id, ...edgeTo(to), color: undefined, label: port ? `port ${port}` : undefined })
    }
    for (const service of row.services) edges.push({ from: service.id, to: workload.id, ...edgeTo(workload) })
    for (const pod of pods) edges.push({ from: workload.id, to: pod.id, ...edgeTo(pod) })
    if (ghost) edges.push({ from: workload.id, to: ghost.id, color: isCause(workload) ? "destructive" : "warning", animated: false, dashed: true })
    const connections = edges.map(edge => ({ ...edge, from: flowId(edge.from), to: flowId(edge.to) }))
    return { items: [...acc.items, { placed, edges: connections }], top: bottom + ROW_GAP }
  }, { items: [], top: MARGIN + CAPTION })
  // Resources no workload uses get a caption of their own, so they do not read as traffic.
  const otherTop = layout.top + (rows.length && other.length ? CAPTION : 0)
  const otherPlaced: Placed[] = other.map((node, i) => ({ flowId: JSON.stringify([node.id]), node, x: MARGIN + (i % GRID_COLUMNS) * (NODE_W + GAP_X), y: otherTop + Math.floor(i / GRID_COLUMNS) * (NODE_H + GAP_Y) }))
  const placedAll = [...layout.items.flatMap((item) => item.placed), ...otherPlaced]

  if (!rows.length && !other.length) return <div className="min-w-0 p-6"><EmptyState title={graph.nodes.length ? "No matching resources" : "No resources to show yet"} description={graph.nodes.length ? "Try another filter or search term." : "Build a plan to discover resources, or refresh the cluster once the application is deployed."} /></div>

  const workloadsNeedingAttention = rows.filter((row) => [row.workload, ...row.pods].some((node) => runtimeSignal(node) === "degraded" || isConflict(node))).length
  const podsReady = rows.flatMap((row) => row.pods).filter((pod) => podState(pod) === "ready" || podState(pod) === "completed").length
  const podTotal = rows.reduce((total, row) => total + row.pods.length, 0)
  const toChange = graph.nodes.filter(isChanged).length
  const totalWidth = Math.max(...placedAll.map((item) => item.x + NODE_W)) + MARGIN
  const totalHeight = Math.max(...placedAll.map((item) => item.y + NODE_H)) + MARGIN
  const fitWidth = box ? Math.min(1, (box.width - 48) / totalWidth) : 1
  // Fitting a very tall graph to the screen shrinks it to an unreadable strip, so
  // open at a legible zoom from the top instead and let the user pan down.
  const zoom = box ? Math.max(Math.min(fitWidth, (box.height - 48) / totalHeight), MIN_READABLE_ZOOM) : 1
  const viewport = box ? { zoom, x: Math.max(24, (box.width - totalWidth * zoom) / 2), y: 24 } : undefined
  const destinations = rows.map(row => ({
    value: JSON.stringify([row.id, row.id]),
    label: `${row.workload.identity.kind} · ${row.workload.identity.name}`,
  }))
  if (otherPlaced.length) destinations.push({ value: otherPlaced[0].flowId, label: "Not used by a workload" })
  const layoutKey = [...rows.map((row) => row.id), other.length].join("|")
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
    {destinations.length > 1 && <div className="flex flex-wrap items-center gap-2">
      <Badge variant="secondary">{rows.length} {rows.length === 1 ? "workload" : "workloads"}</Badge>
      <Badge variant="outline" className="bg-background">{podsReady}/{podTotal} pods ready</Badge>
      {workloadsNeedingAttention > 0 ? <Badge variant="destructive" dot>{workloadsNeedingAttention} need attention</Badge> : <Badge variant="success" dot>None need attention</Badge>}
      {toChange > 0 && <Badge variant="warning" dot>{toChange} to change</Badge>}
      <div className="ml-auto w-44 max-w-full">
        <FormSelect size="sm" ariaLabel="Jump to resource group" placeholder="Jump to…" value=""
          items={destinations} onValueChange={id => navigate.current?.(id)} />
      </div>
    </div>}
    <div ref={stage} className="min-h-80 flex-1">{viewport && <Flow navigateRef={navigate} key={layoutKey} label="Resource topology" defaultViewport={viewport} minZoom={0.2} className="h-full rounded-none border-0 bg-transparent">
      <Flow.Background variant="dots" />
      {placedAll.map(card)}
      {rows.length > 0 && other.length > 0 && <Flow.Caption position={{ x: MARGIN + 4, y: layout.top }}>Not used by a workload</Flow.Caption>}
      {CAPTION > 0 && columnNames.map((name) => <Flow.Caption key={name} position={{ x: columnX(name) + 4, y: MARGIN }}>{name}</Flow.Caption>)}
      {layout.items.flatMap((item) => item.edges).map((edge) => <Flow.Edge key={`${edge.from}>${edge.to}`} from={edge.from} to={edge.to} fromSide="right" toSide="left" variant="smoothstep" arrow animated={edge.animated} dashed={edge.dashed} color={edge.color} width={1.5} label={edge.label} />)}
      <Flow.Controls position="bottom-left" />
      {box && (totalHeight * zoom > box.height - 48 || totalWidth * zoom > box.width - 48) && (
        <Flow.MiniMap position="bottom-right" className="pointer-events-none" />
      )}
    </Flow>}</div>
  </div>
}
