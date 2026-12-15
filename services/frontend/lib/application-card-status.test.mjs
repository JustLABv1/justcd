import assert from "node:assert/strict"
import test from "node:test"
import { applicationCardStatus, badgeLabel } from "./application-card-status.ts"
import { needsAttention } from "./application-status.ts"

const deliveries = ["synced", "out_of_sync", "deletion_pending", "degraded", "failed", "error", "unknown", "syncing", "pending", "decommissioned", "something_new"]
const runtimes = [undefined, "Healthy", "Progressing", "Degraded", "Suspended", "Missing", "Unknown", "Partial"]
const flagSets = []
for (const configurationMissing of [false, true]) for (const autoSyncPaused of [false, true]) for (const decommissioning of [false, true]) {
  for (const retry of [{}, { retryNextAt: "2026-11-10T00:00:00Z" }, { retryTerminalReason: "max_attempts" }]) {
    for (const statusIssues of [[], [{ source: "git", summary: "could not clone Git source", observedAt: "" }]]) flagSets.push({ configurationMissing, autoSyncPaused, decommissioning, statusIssues, ...retry })
  }
}
const all = []
for (const health of deliveries) for (const status of runtimes) for (const flags of flagSets) all.push({ health, healthCondition: status ? { status } : undefined, ...flags })

const coloured = (tone) => tone === "warning" || tone === "destructive"

test("every application on the attention list shows a coloured signal", () => {
  for (const app of all) {
    if (!needsAttention(app) || app.health === "decommissioned") continue
    const status = applicationCardStatus(app)
    const badge = status.badges.some((item) => coloured(item.tone))
    const icon = status.reason !== null && coloured(status.signal)
    assert.ok(badge || icon, `no signal for ${JSON.stringify(app)}`)
  }
})

test("a card never carries more than one coloured badge", () => {
  for (const app of all) for (const blocked of [false, true]) {
    const count = applicationCardStatus(app, { blocked }).badges.filter((item) => coloured(item.tone)).length
    assert.ok(count <= 1, `${count} coloured badges for ${JSON.stringify(app)}`)
  }
})

test("an application that is fine shows nothing coloured and no reason", () => {
  const status = applicationCardStatus({ health: "synced", healthCondition: { status: "Healthy" }, statusIssues: [], decommissioning: false })
  assert.deepEqual(status.badges.map((item) => item.tone), ["success", "success"])
  assert.equal(status.reason, null)
  assert.equal(status.needsDecision, false)
})

test("runtime unknown is a warning with a reason, not a grey badge", () => {
  const status = applicationCardStatus({ health: "synced", healthCondition: { status: "Unknown", message: "No supported managed workloads are available to evaluate." }, statusIssues: [], decommissioning: false })
  assert.equal(status.badges.find((item) => item.key === "runtime").tone, "warning")
  assert.match(status.reason, /^Runtime unknown/)
  assert.equal(status.signal, "warning")
})

test("a runtime that was never observed stays neutral", () => {
  const status = applicationCardStatus({ health: "unknown", statusIssues: [], decommissioning: false })
  assert.deepEqual(status.badges.map((item) => item.tone), ["neutral", "neutral"])
  assert.equal(status.reason, null)
})

test("exhausted retries are red even when the badges are green", () => {
  const status = applicationCardStatus({ health: "synced", healthCondition: { status: "Healthy" }, statusIssues: [], decommissioning: false, retryTerminalReason: "max_attempts" })
  assert.equal(status.signal, "destructive")
  assert.match(status.reason, /retries exhausted/)
})

test("an application blocked by its cluster is still shown as down", () => {
  const status = applicationCardStatus({ health: "degraded", healthCondition: { status: "Missing" }, statusIssues: [{ source: "cluster", summary: "cluster unreachable", observedAt: "" }], decommissioning: false }, { blocked: true, blockedLabel: "Cluster unreachable" })
  assert.deepEqual(status.badges.filter((item) => coloured(item.tone)).map((item) => [item.key, item.tone]), [["delivery", "destructive"]])
  assert.equal(status.reason, "Blocked by cluster · unreachable")
  assert.equal(applicationCardStatus({ health: "degraded", decommissioning: false }, { blocked: true }).reason, "Blocked by cluster")
  assert.equal(status.signal, "destructive")
  assert.equal(status.edge, "destructive")
})

test("a paused application shows the pause, not its problems", () => {
  const status = applicationCardStatus({ health: "degraded", healthCondition: { status: "Missing" }, statusIssues: [{ source: "cluster", summary: "Pod crash", observedAt: "" }], decommissioning: false, pausedAt: "2026-12-14T10:00:00Z", pauseReason: "Load test", retryTerminalReason: "max_attempts" })
  assert.equal(status.primary.key, "paused")
  assert.equal(status.primary.tone, "paused")
  assert.equal(badgeLabel(status.primary), "Paused")
  assert.ok(status.others.every((item) => item.tone === "neutral"))
  assert.equal(status.edge, null)
  assert.equal(status.signal, "neutral")
  assert.equal(status.reason, "Load test")
})

test("a paused cluster labels its applications and keeps a deletion review visible", () => {
  const paused = applicationCardStatus({ health: "degraded", healthCondition: { status: "Degraded" }, statusIssues: [], decommissioning: false, clusterSyncPaused: true, clusterName: "Prod EU" })
  assert.equal(badgeLabel(paused.primary), "Paused with cluster Prod EU")
  assert.equal(paused.reason, null)
  const review = applicationCardStatus({ health: "deletion_pending", healthCondition: { status: "Healthy" }, statusIssues: [], decommissioning: false, configurationMissing: true, pausedAt: "2026-12-14T10:00:00Z" })
  assert.equal(review.needsDecision, true)
  assert.equal(review.edge, "warning")
})

test("blocked applications keep the states that are their own", () => {
  const paused = applicationCardStatus({ health: "synced", healthCondition: { status: "Healthy" }, statusIssues: [], decommissioning: false, autoSyncPaused: true }, { blocked: true })
  assert.equal(paused.badges.find((item) => item.key === "paused").tone, "warning")
  const review = applicationCardStatus({ health: "deletion_pending", healthCondition: { status: "Missing" }, statusIssues: [], decommissioning: false, configurationMissing: true }, { blocked: true })
  assert.equal(review.needsDecision, true)
  assert.equal(review.edge, "warning")
  assert.equal(review.badges.find((item) => item.key === "delivery").tone, "warning")
  assert.match(review.reason, /deletion review required/)
})

test("only an application that is down or waiting on a decision gets a coloured edge", () => {
  const unknown = applicationCardStatus({ health: "synced", healthCondition: { status: "Unknown" }, statusIssues: [], decommissioning: false })
  assert.equal(unknown.edge, null)
  const fine = applicationCardStatus({ health: "synced", healthCondition: { status: "Healthy" }, statusIssues: [], decommissioning: false })
  assert.equal(fine.edge, null)
})

test("a pending deletion review is the single warning signal", () => {
  const status = applicationCardStatus({ health: "deletion_pending", healthCondition: { status: "Missing" }, statusIssues: [], decommissioning: false, configurationMissing: true })
  assert.equal(status.needsDecision, true)
  assert.equal(status.signal, "warning")
  assert.deepEqual(status.badges.filter((item) => coloured(item.tone)).map((item) => [item.key, item.tone]), [["delivery", "warning"]])
})

test("a decommissioned application is informational", () => {
  const status = applicationCardStatus({ health: "decommissioned", healthCondition: { status: "Missing" }, statusIssues: [], decommissioning: false, configurationMissing: true })
  assert.equal(status.needsDecision, false)
  assert.equal(status.signal, "neutral")
  assert.equal(status.badges.find((item) => item.key === "definition").tone, "neutral")
})

test("an application being decommissioned says so", () => {
  const status = applicationCardStatus({ health: "synced", healthCondition: { status: "Healthy" }, statusIssues: [], decommissioning: true })
  assert.equal(status.badges.find((item) => item.key === "decommissioning").tone, "warning")
})

test("the headline badge is the coloured signal whenever there is one", () => {
  for (const app of all) for (const blocked of [false, true]) {
    const status = applicationCardStatus(app, { blocked })
    const colouredBadge = status.badges.find((item) => coloured(item.tone))
    if (colouredBadge) assert.equal(status.primary, colouredBadge, JSON.stringify(app))
    assert.equal(status.others.length, status.badges.length - 1)
    assert.ok(!status.others.includes(status.primary))
  }
})

test("badge labels say what they describe, in sentence case", () => {
  assert.equal(badgeLabel({ key: "runtime", status: "Degraded" }), "Runtime degraded")
  assert.equal(badgeLabel({ key: "delivery", status: "out_of_sync" }), "Delivery out of sync")
  assert.equal(badgeLabel({ key: "delivery", status: "synced" }), "Synced")
  assert.equal(badgeLabel({ key: "paused", status: "Reconciliation paused" }), "Reconciliation paused")
  assert.equal(badgeLabel({ key: "definition", status: "Definition missing" }), "Definition missing")
})
