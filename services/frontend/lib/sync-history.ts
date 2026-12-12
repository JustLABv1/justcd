export type SyncHistoryBucket = {
  startedAt: string
  succeeded: number
  failed: number
  cancelled: number
  active: number
  rollbacks?: number
  durationSeconds?: number
  timedRuns?: number
  plannedChanges?: number | null
  podRestarts?: number | null
}
export type SyncHistory = {
  waitingDeployments?: number
  nextAllowedAt?: string
  startedAt: string
  endedAt: string
  bucketSeconds: number
  buckets: SyncHistoryBucket[]
  applications?: ApplicationSyncActivity[]
}

export type ApplicationSyncActivity = {
  applicationId: string
  name: string
  status?: string
  type?: "sync" | "rollback"
  startedAt?: string
  finishedAt?: string
  /** Outcomes of the latest syncs and rollbacks, newest first (at most 10). */
  recent?: string[]
  /** When the latest successful sync or rollback finished. */
  deployedAt?: string
}

export function summarizeSyncHistory(history: SyncHistory) {
  const totals = history.buckets.reduce(
    (sum, bucket) => ({
      succeeded: sum.succeeded + bucket.succeeded,
      failed: sum.failed + bucket.failed,
      cancelled: sum.cancelled + bucket.cancelled,
      active: sum.active + bucket.active,
    }),
    { succeeded: 0, failed: 0, cancelled: 0, active: 0 }
  )
  const completed = totals.succeeded + totals.failed + totals.cancelled
  return {
    ...totals,
    total: completed + totals.active,
    successRate: completed ? (totals.succeeded / completed) * 100 : null,
  }
}
