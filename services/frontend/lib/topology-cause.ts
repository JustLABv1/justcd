import { runtimeSignal } from "./topology-map.ts"
import type { ResourceTopology, TopologyNode } from "./types.ts"

/** Relations that point from a resource to what it depends on to work. */
const DEPENDS = new Set(["routes to", "selects", "owns"])

/** Whether a resource has a problem of its own, rather than one passed on from what it routes to. */
export function ownProblem(node: TopologyNode): boolean {
  return !node.routingHealth && runtimeSignal(node) === "degraded"
}

/**
 * Where the problem of a resource starts: the nearest resource it depends on
 * (routes to, selects, owns) that fails on its own. Null when the resource is
 * the cause itself or nothing behind it fails.
 */
export function problemSource(graph: ResourceTopology, id: string): TopologyNode | null {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  const start = nodes.get(id)
  if (!start || ownProblem(start) || runtimeSignal(start) === "healthy") return null
  const seen = new Set([id]), queue = [id]
  for (let i = 0; i < queue.length; i++) for (const edge of graph.edges) {
    if (edge.from !== queue[i] || !DEPENDS.has(edge.relation) || seen.has(edge.to)) continue
    const next = nodes.get(edge.to)
    if (!next) continue
    if (ownProblem(next)) return next
    seen.add(edge.to)
    queue.push(edge.to)
  }
  return null
}
