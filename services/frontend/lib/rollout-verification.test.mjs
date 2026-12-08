import assert from "node:assert/strict"
import test from "node:test"
import { appliedState, healthState, rolloutOutcome } from "./rollout-verification.ts"

const run = (status, verification) => ({ status, verification, startedAt: "2026-12-01T10:00:00Z", finishedAt: "2026-12-01T10:00:05Z" })

test("a successful apply is judged by whether it became healthy", () => {
  assert.equal(rolloutOutcome(run("succeeded", { status: "healthy", source: "observed", at: "2026-12-01T10:00:45Z" })).label, "Healthy")
  const bad = rolloutOutcome(run("succeeded", { status: "unhealthy", source: "observed", reason: "FailedCreate", message: "exceeded quota" }))
  assert.equal(bad.tone, "destructive")
  assert.match(bad.detail, /FailedCreate: exceeded quota/)
  assert.equal(rolloutOutcome(run("succeeded", { status: "unknown", source: "observed" })).label, "Applied")
})

test("failed runs and runs without a verdict keep their status", () => {
  assert.deepEqual(rolloutOutcome(run("failed")), { label: "failed", tone: "destructive", detail: "" })
  assert.equal(rolloutOutcome(run("succeeded")).label, "succeeded")
})

test("per-resource cells say whether Kubernetes took it and how it stood afterwards", () => {
  const web = { kind: "Deployment", namespace: "ns", name: "web" }
  const deployment = { status: "succeeded", verification: { status: "unhealthy", source: "observed", resources: [{ identity: web, status: "Degraded", reason: "FailedCreate", message: "" }] } }
  assert.deepEqual(appliedState({ status: "succeeded", attemptCount: 2 }, "update", "succeeded"), { label: "Applied", tone: "success", reason: "after 2 attempts" })
  assert.equal(appliedState(undefined, "update", "failed").label, "Not reached")
  assert.deepEqual(healthState(web, "update", deployment), { label: "Degraded", tone: "destructive", reason: "FailedCreate" })
  assert.equal(healthState({ kind: "ConfigMap", namespace: "ns", name: "c" }, "update", deployment).label, "No health check")
  assert.equal(healthState(web, "update", { status: "succeeded", verification: { status: "healthy", source: "observed" } }).label, "Healthy")
})
