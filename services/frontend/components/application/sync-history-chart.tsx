"use client"

import { useState } from "react"
import { FormSelect } from "@/components/form-select"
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
const metrics = {
  outcomes: { label: "Run outcomes", help: "Syncs and rollbacks by start time. Success rate includes cancellations and excludes active runs." },
  duration: { label: "Average duration (s)", help: "Mean elapsed seconds for finished runs, including time queued." },
  rollbacks: { label: "Rollbacks", help: "Rollback requests by start time, including failed and cancelled requests." },
  plannedChanges: { label: "Planned changes", help: "Changes in the latest plan per application in each interval. Empty intervals have no plan." },
  podRestarts: { label: "Pod restarts", help: "Sum of restart counters on observed pods at the last sample per application in each interval. Replacing a pod resets its counter." },
}
type Metric = keyof typeof metrics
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
  const [metric, setMetric] = useState<Metric>("outcomes")
  const history = result.history
  const runs = history?.buckets.reduce((sum, bucket) => sum + (bucket.timedRuns ?? 0), 0) ?? 0
  const duration = history?.buckets.reduce((sum, bucket) => sum + (bucket.durationSeconds ?? 0), 0) ?? 0
  const rollbacks = history?.buckets.reduce((sum, bucket) => sum + (bucket.rollbacks ?? 0), 0) ?? 0
  const totals = history ? summarizeSyncHistory(history) : null
  const label = range === "24h" ? "24 hours" : "7 days"
  const series = metric === "outcomes" ? outcomes.map(key => ({ key, ...config[key] }))
    : [{ key: metric, label: metrics[metric].label, color: "var(--info)" }]
  const rowsFor = (point: Record<string, unknown>) => series.map(({ key, label, color }) => ({
    label, color, value: point[key] == null ? "No sample" : String(point[key]),
  }))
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
    const time = { hour: "2-digit", minute: "2-digit" } as const
    const dateTime = { ...time, day: "numeric", month: "short" } as const
    return `${start.toLocaleString(undefined, dateTime)} – ${end.toLocaleString(undefined, start.toDateString() === end.toDateString() ? time : dateTime)}`
  }
  const buckets = history?.buckets.map(bucket => {
    const point = {
      ...bucket,
      duration: bucket.timedRuns && bucket.durationSeconds != null
        ? Number((bucket.durationSeconds / bucket.timedRuns).toFixed(1)) : null,
    }
    return {
      ...point,
      description: [bucketLabel(bucket.startedAt), ...rowsFor(point).map(row => `${row.label}: ${row.value}`)].join(". "),
    }
  }) ?? []
  const showData = !result.loading && !result.error && (metric === "outcomes"
    ? Boolean(totals?.total) : buckets.some(bucket => bucket[metric] != null))
  const max = Math.max(1, ...buckets.map(bucket => metric === "outcomes"
    ? outcomes.reduce((sum, key) => sum + bucket[key], 0) : bucket[metric] ?? 0))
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
                ? `${totals.total} ${totals.total === 1 ? "run" : "runs"} in the last ${label}${totals.successRate == null ? "" : ` · ${totals.successRate.toFixed(1)}% succeeded`}`
                : ""}
          {showData && <Tooltip>
            <TooltipTrigger render={<Button type="button" size="icon-sm" variant="ghost" className="ms-1 size-5 align-middle" aria-label="How this metric is calculated" />}>
              <HugeiconsIcon icon={InformationCircleIcon} strokeWidth={1.8} className="size-3.5" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">{metrics[metric].help}</TooltipContent>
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="w-48 max-w-full">
          <FormSelect size="sm" value={metric} ariaLabel="Activity metric"
            items={Object.entries(metrics).map(([value, item]) => ({ value, label: item.label }))}
            onValueChange={value => setMetric(value as Metric)} />
        </div>
        {history && history.buckets.some(bucket => bucket.rollbacks != null) && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {runs > 0 && `${(duration / runs).toFixed(1)}s avg · `}{rollbacks} {rollbacks === 1 ? "rollback" : "rollbacks"}
          </span>
        )}
      </div>
      {history?.waitingDeployments && history.waitingDeployments > 0 ? (
        <p className="text-xs text-warning-foreground dark:text-warning">
          {history.waitingDeployments} {history.waitingDeployments === 1 ? "deployment" : "deployments"} waiting for a deployment window
          {history.nextAllowedAt && ` · Earliest known start ${new Date(history.nextAllowedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}
        </p>
      ) : null}
      {showData && metric === "outcomes" && (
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
      ) : !showData ? (
        <div className="flex flex-col items-center gap-3 px-4 py-6 text-center">
          <p className="max-w-sm text-sm text-muted-foreground">
            {metric === "outcomes" ? `No sync runs in the last ${label}.` : `No data for this metric in the last ${label}.`}
          </p>
          {onViewActivity && <Button variant="outline" size="sm" onClick={onViewActivity}>View activity</Button>}
        </div>
      ) : (
        history && (
          <div style={{ height: plotHeight ?? 260 }}>
            <ul className="sr-only" aria-label={`${metrics[metric].label} over the last ${label}`}>
              {buckets.map(bucket => <li key={bucket.startedAt}>{bucket.description}</li>)}
            </ul>
            <BarChart key={range + metric} className="h-full" aspectRatio="auto" data={buckets} xDataKey="startedAt"
              stacked barGap={0.24} animationDuration={0} margin={{ top: 12, bottom: 32, left: 36, right: 24 }}>
              {series.map(({ key, color }) => <Bar key={key} dataKey={key} fill={color} lineCap={2} animate={false} />)}
              <BarXAxis maxLabels={{ base: 3, sm: 5 }} formatCategory={tick} />
              <YAxis numTicks={Math.min(4, Math.ceil(max) + 1)} formatValue={value => metric === "duration" || Number.isInteger(value) ? String(value) : ""} />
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
                  rows={rowsFor(point)} />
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
