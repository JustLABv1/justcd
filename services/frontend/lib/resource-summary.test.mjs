import test from "node:test"
import assert from "node:assert/strict"
import { resourceSummary } from "./resource-summary.ts"
import { syncState } from "./topology-view.ts"

const now = Date.parse("2026-12-12T12:00:00Z")
const node = (id, kind, extra = {}) => ({
  id, identity: { kind, name: id, namespace: "demo", apiVersion: "v1" },
  source: "kubernetes", observedAt: new Date(now).toISOString(), ...extra,
})
const summary = (nodes, edges = [], plan = null) =>
  resourceSummary({ nodes, edges }, [], plan, {}, now, () => false, () => false)

test("routing degradation counts even when no workload is observable", () => {
  const ingress = node("route", "Ingress", { routingHealth: { status: "degraded" } })
  const result = summary([ingress])
  assert.equal(result.groups.attention.size, 1)
  assert.equal(result.podTotal, 0)
})

test("missing replicas count towards desired readiness and restart totals stay separate", () => {
  const workload = node("app", "DaemonSet", { healthSummary: { desiredScheduled: 3 } })
  const ready = node("ready", "Pod", { phase: "Running", readiness: "Ready", healthSummary: { restartCount: 4 } })
  const failed = node("failed", "Pod", { phase: "Failed" })
  const completed = node("done", "Pod", { phase: "Succeeded" })
  const result = summary([workload, ready, failed, completed], [ready, failed].map(pod => ({ from: "app", to: pod.id, relation: "owns" })))
  assert.equal(result.podTotal, 3)
  assert.equal(result.groups.ready.size, 1)
  assert.equal(result.groups.failing.size, 1)
  assert.equal(result.missing, 1)
  assert.equal(result.restarts, 4)
  assert.deepEqual([...result.groups.restarted], ["ready"])
})

test("a stale live observation can still have a planned update", () => {
  const live = node("app", "Deployment", { observedAt: new Date(now - 120000).toISOString() })
  const plan = { id: "p", status: "current", resources: [live.identity], plan: { changes: [{ identity: live.identity, kind: "update" }] } }
  const { groups } = summary([live], [], plan)
  assert.equal(syncState(live, plan), "update")
  for (const key of ["desired", "observed", "stale", "changes", "update"]) assert.ok(groups[key].has("app"))
  assert.equal(groups.untracked.size, 0)
})
