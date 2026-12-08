import assert from "node:assert/strict"
import test from "node:test"
import { problemSource } from "./topology-cause.ts"

const node = (id, kind, extra = {}) => ({ id, identity: { apiVersion: "v1", kind, namespace: "ns", name: id }, source: "kubernetes", uid: id, ...extra })
const routing = { status: "degraded", reason: "NoMatchingPods", label: "No matching pods", message: "", readyPods: 0, totalPods: 0 }

test("traffic in front of a failing workload points at the workload", () => {
  const graph = {
    nodes: [node("ing", "Ingress", { routingHealth: routing }), node("svc", "Service", { routingHealth: routing }), node("web", "Deployment", { health: { status: "Degraded", reason: "FailedCreate", message: "quota" } })],
    edges: [{ from: "ing", to: "svc", relation: "routes to" }, { from: "svc", to: "web", relation: "selects" }],
    warnings: [],
  }
  assert.equal(problemSource(graph, "ing")?.id, "web")
  assert.equal(problemSource(graph, "svc")?.id, "web")
  assert.equal(problemSource(graph, "web"), null)
})

test("no source when nothing behind it fails", () => {
  const graph = { nodes: [node("svc", "Service", { routingHealth: routing })], edges: [], warnings: [] }
  assert.equal(problemSource(graph, "svc"), null)
})
