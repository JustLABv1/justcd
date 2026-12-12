import { flowModel, type FlowRow } from "./topology-flow.ts"
import { runtimeSignal } from "./topology-map.ts"
import { identityKey } from "./topology-view.ts"
import { podState, runtimeFreshness } from "./runtime-health.ts"
import type { Application, ManagedResource, PlanRecord, ResourceTopology, TopologyNode } from "./types"

export function missingPods(row: FlowRow) {
  const summary = row.workload.healthSummary
  const desired = summary?.desiredReplicas ?? summary?.desiredScheduled ?? 0
  return { desired, count: Math.max(0, desired - row.pods.length) }
}

export function resourceSummary(graph: ResourceTopology, inventory: ManagedResource[], plan: PlanRecord | null,
  application: Application, now: number, isConflict: (node: TopologyNode) => boolean, failed: (node: TopologyNode) => boolean) {
  const model = flowModel(graph)
  const managed = new Set(inventory.map(item => identityKey(item.identity)))
  const desired = new Set(plan?.resources?.map(identityKey))
  const changes = new Map(plan?.plan.changes.map(change => [identityKey(change.identity), change.kind]))
  const scopedKey = (node: TopologyNode["identity"]) => JSON.stringify([node.apiVersion, node.kind, node.namespace, node.name])
  const assessments = new Map(application.healthCondition?.resources?.map(item => [scopedKey(item.identity), item.status]))
  const groups = {
    all: new Set<string>(), desired: new Set<string>(), managed: new Set<string>(), observed: new Set<string>(),
    untracked: new Set<string>(), missing: new Set<string>(), stale: new Set<string>(), attention: new Set<string>(),
    conflicts: new Set<string>(), changes: new Set<string>(), create: new Set<string>(), update: new Set<string>(), delete: new Set<string>(),
    pods: new Set<string>(), ready: new Set<string>(), starting: new Set<string>(), failing: new Set<string>(), restarted: new Set<string>(),
  }
  let restarts = 0
  let latest = 0
  let missing = 0
  for (const row of model.rows) {
    const { count } = missingPods(row)
    if (!count) continue
    missing += count
    groups.missing.add(row.id)
    groups.attention.add(row.id)
    groups.pods.add(row.id)
  }
  for (const node of graph.nodes) {
    const key = identityKey(node.identity)
    const assessment = assessments.get(scopedKey(node.identity))
    const change = changes.get(key)
    groups.all.add(node.id)
    if ((node.source === "desired" && change !== "delete") || desired.has(key) || change === "create" || change === "update") groups.desired.add(node.id)
    if (managed.has(key) || node.source === "managed") groups.managed.add(node.id)
    if (change) {
      groups.changes.add(node.id)
      groups[change].add(node.id)
    }
    if (node.source === "kubernetes") {
      groups.observed.add(node.id)
      if (!node.tracked && !groups.managed.has(node.id) && !groups.desired.has(node.id)) groups.untracked.add(node.id)
      if (runtimeFreshness(node.observedAt, now).stale) groups.stale.add(node.id)
      latest = Math.max(latest, Date.parse(node.observedAt ?? "") || 0)
      if (node.identity.kind === "Pod") {
        groups.pods.add(node.id)
        const state = podState(node)
        if (state === "ready" || state === "starting" || state === "failing") groups[state].add(node.id)
        const count = node.healthSummary?.restartCount ?? 0
        if (count > 0) groups.restarted.add(node.id)
        restarts += count
      }
    }
    if (isConflict(node)) groups.conflicts.add(node.id)
    if (assessment === "Missing" || node.health?.status === "Missing") groups.missing.add(node.id)
    if (groups.conflicts.has(node.id) || failed(node) || runtimeSignal(node) === "degraded" ||
      (assessment && assessment !== "Healthy") || groups.missing.has(node.id)) groups.attention.add(node.id)
  }
  const pods = graph.nodes.filter(node => node.source === "kubernetes" && node.identity.kind === "Pod" && podState(node) !== "completed")
  return { groups, model, missing, podTotal: pods.length + missing, restarts, latest }
}
