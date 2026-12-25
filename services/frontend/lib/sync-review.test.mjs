import test from "node:test"
import assert from "node:assert/strict"
import {
  comparePlans,
  durationEstimate,
  impact,
  issues,
} from "./sync-review.ts"

const identity = {
  kind: "StatefulSet",
  name: "db",
  namespace: "team",
  apiVersion: "apps/v1",
}
const change = { identity, kind: "update", recreationRequired: true }
test("impact distinguishes reviewed claims from estimated restarts", () => {
  const dep = { kind: "PersistentVolumeClaim", name: "data" }
  const replacement = {
    ...change,
    recreation: { dependencies: [dep, dep, { kind: "Pod", name: "db-0" }] },
  }
  assert.deepEqual(impact([replacement]), {
    pods: 1,
    claims: 1,
    unknown: 0,
    replacements: 1,
    services: 0,
  })
  assert.equal(issues({ changes: [replacement] }).length, 0)
  assert.equal(issues({ changes: [change] }).length, 1)
  assert.equal(impact([change]).unknown, 1)
})
test("duration excludes scheduled and failed operations and needs three samples", () => {
  const run = {
    type: "sync",
    status: "succeeded",
    startedAt: new Date(0).toISOString(),
    finishedAt: new Date(20000).toISOString(),
  }
  assert.equal(
    durationEstimate([
      run,
      run,
      { ...run, status: "failed" },
      { ...run, scheduleDeferred: true },
    ]),
    null
  )
  assert.equal(
    durationEstimate([run, run, run], { ...run, status: "running" }, 5000)
      .seconds,
    15
  )
})
test("comparison catches changed redacted content and removed resources", () => {
  const plan = (changes) => ({ plan: { changes } })
  const original = plan([{ ...change, desiredFingerprint: "a" }])
  assert.equal(
    comparePlans(original, plan([{ ...change, desiredFingerprint: "b" }]))[0]
      .label,
    "Changed"
  )
  assert.equal(comparePlans(original, plan([]))[0].label, "No longer planned")
  assert.equal(comparePlans(original, original).length, 0)
})
test("comparison preserves both scheduled and preview actions", () => {
  const scheduled = { ...change, after: { replicas: 2 } }
  const next = { ...change, after: { replicas: 3 } }
  const plan = (...changes) => ({ plan: { changes } })
  const [difference] = comparePlans(plan(scheduled), plan(next))
  assert.equal(difference.previous, scheduled)
  assert.equal(difference.change, next)
  assert.equal(comparePlans(plan(), plan(next))[0].previous, undefined)
  assert.equal(comparePlans(plan(scheduled), plan())[0].previous, scheduled)
})
