import assert from "node:assert/strict"
import test from "node:test"
import { needsAttention, isApplicationHealthy, applicationAttentionReason, isPaused } from "./application-status.ts"

test("delivery summary categories never double-count synced but degraded applications", () => {
  const applications = [
    { health: "synced", healthCondition: { status: "Degraded" } },
    { health: "out_of_sync", healthCondition: { status: "Unknown" } },
  ]
  const healthy = applications.filter(isApplicationHealthy).length
  const attention = applications.filter(needsAttention).length
  const other = applications.filter(app => !needsAttention(app) && !isApplicationHealthy(app)).length
  assert.equal(healthy, 0)
  assert.equal(attention, 2)
  assert.equal(other, 0)
  assert.equal(healthy + attention + other, applications.length)
})

test("paused reconciliation remains visible even with healthy runtime and synced delivery", () => {
  const app = { autoSyncPaused: true, health: "synced", healthCondition: { status: "Healthy" } }
  assert.equal(needsAttention(app), true)
  assert.equal(isApplicationHealthy(app), false)
  assert.equal(isApplicationHealthy({ ...app, autoSyncPaused: false }), true)
})

test("a deliberately paused application is neither healthy nor on the attention list", () => {
  const degraded = { pausedAt: "2026-12-14T10:00:00Z", health: "out_of_sync", healthCondition: { status: "Degraded" }, retryTerminalReason: "max_attempts" }
  assert.equal(isPaused(degraded), true)
  assert.equal(needsAttention(degraded), false)
  assert.equal(isApplicationHealthy(degraded), false)
  assert.equal(applicationAttentionReason(degraded), null)
  const healthy = { pausedAt: "2026-12-14T10:00:00Z", health: "synced", healthCondition: { status: "Healthy" } }
  assert.equal(isApplicationHealthy(healthy), false)
})

test("a paused cluster takes its applications out of the statistics too", () => {
  const app = { clusterSyncPaused: true, clusterName: "prod-eu", health: "degraded", healthCondition: { status: "Degraded" } }
  assert.equal(isPaused(app), true)
  assert.equal(needsAttention(app), false)
  assert.equal(isApplicationHealthy(app), false)
})

test("auto-sync pause is not a deliberate pause: JustCD also sets it after failures", () => {
  const app = { autoSyncPaused: true, health: "degraded", healthCondition: { status: "Degraded" } }
  assert.equal(isPaused(app), false)
  assert.equal(needsAttention(app), true)
})

test("missing Git definitions need attention while workloads remain healthy", () => {
  const app = { configurationMissing: true, health: "synced", healthCondition: { status: "Healthy" } }
  assert.equal(applicationAttentionReason(app), "Removed from Git · deletion review required")
  assert.equal(applicationAttentionReason({ ...app, health: "decommissioned" }), "Removed from Git · decommissioned")
  assert.equal(needsAttention(app), true)
  assert.equal(isApplicationHealthy(app), false)
})

test("synced delivery explains runtime attention without implying pending Git changes", () => {
  const app = { health: "synced", healthCondition: { status: "Degraded", message: "Pod cannot pull its image." } }
  assert.equal(applicationAttentionReason(app), "Runtime degraded: Pod cannot pull its image.")
  assert.equal(applicationAttentionReason({ ...app, autoSyncPaused: true }), "Reconciliation paused")
  assert.equal(applicationAttentionReason({ health: "synced", healthCondition: { status: "Healthy" } }), null)
})

test("stalled reconciliation needs attention and explains why", () => {
  const app = { health: "synced", healthCondition: { status: "Healthy" }, retryTerminalReason: "max_attempts" }
  assert.equal(needsAttention(app), true)
  assert.equal(isApplicationHealthy(app), false)
  assert.equal(applicationAttentionReason(app), "Auto-sync stopped · retries exhausted")
  assert.equal(applicationAttentionReason({ ...app, retryTerminalReason: undefined, retryNextAt: "2026-11-06T15:00:00Z" }), "Sync failed · retry scheduled")
})
