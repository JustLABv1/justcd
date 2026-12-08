"use client"

import { useState, type ComponentProps } from "react"
import { ActivityTab } from "@/components/application/activity-tab"
import { RolloutHistory } from "@/components/application/rollout-history"
import { SyncHistoryChart } from "@/components/application/sync-history-chart"
import { DeliverySection } from "@/components/overview/overview-parts"
import { useDeliveryMetrics } from "@/hooks/use-delivery-metrics"

type ActivityProps = ComponentProps<typeof ActivityTab>

/**
 * History: the rollout history first (what was deployed, and rolling back to it),
 * then delivery measures and sync activity side by side, then the full operations log.
 */
export function HistoryTab(props: ActivityProps & { pendingAction: string }) {
  const { application, operations, plans, members, canDeploy, canApprove, busy, hasPendingOperation, pendingAction, onRetryReconciliation, onCreateRollbackPlan, onViewPlan } = props
  // Refetched when a run finishes, like the chart beside it.
  const revision = operations.slice(0, 3).map((operation) => `${operation.id}:${operation.status}`).join(",")
  const [range, setRange] = useState<"7d" | "30d">("7d")
  const delivery = useDeliveryMetrics("applications", application.id, range, revision)
  return <div className="min-w-0 space-y-5">
    <RolloutHistory application={application} operations={operations} plans={plans} members={members} canDeploy={canDeploy} canApprove={canApprove} busy={busy} hasPendingOperation={hasPendingOperation} pendingAction={pendingAction} onRetry={onRetryReconciliation} onCreateRollbackPlan={onCreateRollbackPlan} onViewPlan={onViewPlan} />
    <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
      <DeliverySection {...delivery} range={range} onRangeChange={setRange} description={`This application's syncs and rollbacks over the last ${range === "30d" ? 30 : 7} days, compared with the period before.`} />
      <SyncHistoryChart applicationID={application.id} revision={revision} />
    </div>
    <ActivityTab {...props} />
  </div>
}
