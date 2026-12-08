import assert from "node:assert/strict"
import test from "node:test"
import { rolloutOutcome } from "./rollout-verification.ts"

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
