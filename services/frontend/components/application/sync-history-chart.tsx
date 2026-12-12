"use client"

import { BarChart } from "@/components/charts/bar-chart"
import { Bar } from "@/components/charts/bar"
import { BarXAxis } from "@/components/charts/bar-x-axis"
import { YAxis } from "@/components/charts/y-axis"
import { ChartTooltip, TooltipContent as ChartContent } from "@/components/charts/tooltip"
import { Legend, LegendItem, LegendMarker, LegendLabel } from "@/components/charts/legend"
import { Button } from "@/components/panelui/button"
import { Card } from "@/components/panelui/card"
import { Tabs } from "@/components/panelui/tabs"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/panelui/tooltip"
import { HugeiconsIcon } from "@hugeicons/react"
import { InformationCircleIcon } from "@hugeicons/core-free-icons"
import { ErrorDetailsButton } from "@/components/error-details"
import { summarizeSyncHistory } from "@/lib/sync-history"
import { useSyncHistory, type SyncHistoryState } from "@/hooks/use-sync-history"

const config = {
  succeeded: { label: "Succeeded", color: "var(--success)" },
  failed: { label: "Failed", color: "var(--destructive)" },
  cancelled: { label: "Cancelled", color: "var(--warning)" },
  active: { label: "Active", color: "var(--info)" },
}
const outcomes = ["succeeded", "failed", "cancelled", "active"] as const

export function SyncHistoryChart({
  applicationID,
  workspaceID,
  revision,
  onViewActivity,
}: {
  revision?: string
  onViewActivity?: () => void
} & (
  | { applicationID: string; workspaceID?: never }
  | { workspaceID: string; applicationID?: never }
)) {
  const state = useSyncHistory(
    workspaceID ? "workspaces" : "applications",
    workspaceID ?? applicationID,
    revision
  )
  return <SyncHistoryChartView state={state} onViewActivity={onViewActivity} />
}

export function SyncHistoryChartView({
  state,
  onViewActivity,
  plotHeight,
  className,
}: {
  state: SyncHistoryState
  onViewActivity?: () => void
  /** Target plot height in pixels; the chart keeps a steady height as the card widens. */
  plotHeight?: number
  className?: string
}) {
  const { result, range, setRange, retry } = state
  const history = result.history
  const totals = history ? summarizeSyncHistory(history) : null
  const showData = !result.loading && !result.error && Boolean(totals && totals.total > 0)
  const label = range === "24h" ? "24 hours" : "7 days"
  const max = Math.max(
    1,
    ...(history?.buckets.map((bucket) =>
      outcomes.reduce((sum, outcome) => sum + bucket[outcome], 0)
    ) ?? [])
  )
  const tick = (value: string) =>
    new Date(value).toLocaleString(
      undefined,
      range === "24h"
        ? { hour: "2-digit", minute: "2-digit" }
        : { weekday: "short", hour: "2-digit" }
    )
  const bucketLabel = (value: string) => {
    const start = new Date(value)
    const end = new Date(
      start.getTime() + (history?.bucketSeconds ?? 3600) * 1000
    )
    return `${start.toLocaleString()} – ${end.toLocaleTimeString()}`
  }
  const buckets = history?.buckets.map((bucket) => ({
    ...bucket,
    description: [bucketLabel(bucket.startedAt), ...outcomes.map((key) => `${config[key].label}: ${bucket[key]}`)].join(". "),
  })) ?? []
  return (
    <Card size="sm" className={`min-w-0 ${className ?? ""}`}>
      <Card.Header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-48"><Card.Title as="h2">Sync activity</Card.Title>
        <Card.Description aria-live="polite" className={result.error ? "text-destructive" : undefined}>
          {result.loading
            ? "Loading sync history…"
            : result.error
              ? "Sync history unavailable"
              : totals && totals.total > 0
                ? `${totals.total} runs in the last ${label}${totals.successRate == null ? "" : ` · ${totals.successRate.toFixed(1)}% succeeded`}`
                : ""}
          {showData && <Tooltip>
            <TooltipTrigger render={<button type="button" className="ms-1 inline-grid size-5 translate-y-[3px] place-items-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" aria-label="How runs are counted" />}>
              <HugeiconsIcon icon={InformationCircleIcon} strokeWidth={1.8} className="size-3.5" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">Syncs and rollbacks grouped by start time. Success rate includes succeeded, failed and cancelled runs; active runs are excluded.</TooltipContent>
          </Tooltip>}
        </Card.Description></div>
        <Card.Action>
          <Tabs value={range} onValueChange={(value) => { if (value === "24h" || value === "7d") setRange(value) }} aria-label="Sync history period">
            <Tabs.List aria-label="Sync history period">
              <Tabs.Trigger value="24h">24 hours</Tabs.Trigger>
              <Tabs.Trigger value="7d">7 days</Tabs.Trigger>
            </Tabs.List>
          </Tabs>
        </Card.Action>
      </Card.Header>
      <Card.Content>
      <div className="space-y-4">
      {showData && (
        <Legend className="flex-row flex-wrap gap-x-3 gap-y-1" items={outcomes.filter(key => totals?.[key]).map(key => ({ ...config[key], value: totals?.[key] ?? 0 }))}>
          <LegendItem className="flex cursor-default items-center gap-1.5 p-0">
            <LegendMarker className="size-1.5" />
            <LegendLabel className="text-xs text-muted-foreground" />
          </LegendItem>
        </Legend>
      )}
      {result.loading ? (
        <Skeleton className="h-56 w-full motion-reduce:animate-none" />
      ) : result.error ? (
        <div
          role="alert"
          className="flex min-h-40 flex-wrap items-center justify-center gap-3 p-5"
        >
          <p className="text-sm text-destructive">
            Sync history could not be loaded.
          </p>
          <Button variant="outline" size="sm" onClick={retry}>
            Retry history
          </Button>
          <ErrorDetailsButton error={result.error} />
        </div>
      ) : totals?.total === 0 ? (
        <div className="flex flex-col items-center gap-3 px-4 py-6 text-center">
          <p className="max-w-sm text-sm text-muted-foreground">
            No sync runs in the last {label}. Syncs and rollbacks appear here once recorded.
          </p>
          {onViewActivity && <Button variant="outline" size="sm" onClick={onViewActivity}>View activity</Button>}
        </div>
      ) : (
        history && (
          <div style={{ height: plotHeight ?? 260 }}>
            <ul className="sr-only" aria-label={`Sync and rollback outcomes over the last ${label}`}>
              {buckets.map(bucket => <li key={bucket.startedAt}>{bucket.description}</li>)}
            </ul>
            <BarChart key={range} className="h-full" aspectRatio="auto" data={buckets} xDataKey="startedAt"
              stacked barGap={0.24} animationDuration={0} margin={{ top: 12, bottom: 32, left: 36, right: 24 }}>
              {outcomes.map(key => <Bar key={key} dataKey={key} fill={config[key].color} lineCap={2} animate={false} />)}
              <BarXAxis maxLabels={{ base: 3, sm: 5 }} formatCategory={tick} />
              <YAxis numTicks={Math.min(4, max + 1)} formatValue={value => Number.isInteger(value) ? String(value) : ""} />
              <ChartTooltip
                showCrosshair
                indicatorColor="var(--muted-foreground)"
                indicatorDasharray="4 3"
                showDatePill
                datePillAnimation="static"
                dateLabels={buckets.map(bucket => tick(bucket.startedAt))}
                showDots={false}
                content={({ point }) => (
                <ChartContent title={bucketLabel(String(point.startedAt))}
                  rows={outcomes.map(key => ({ ...config[key], value: Number(point[key]) }))} />
              )} />
            </BarChart>
          </div>
        )
      )}
      {onViewActivity && showData && (
        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={onViewActivity}>View activity</Button>
        </div>
      )}
      </div>
      </Card.Content>
    </Card>
  )
}
