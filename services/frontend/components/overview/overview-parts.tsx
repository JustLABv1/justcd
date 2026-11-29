"use client"

import Link from "next/link"
import type { ReactNode } from "react"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Frame } from "@/components/panelui/frame"
import { Kpi } from "@/components/panelui/kpi"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon, Layers01Icon, Task01Icon, Clock01Icon, Rocket01Icon } from "@hugeicons/core-free-icons"
import { Section } from "@/components/section"
import { Tabs } from "@/components/panelui/tabs"
import { Skeleton } from "@/components/ui/skeleton"
import { failureRate, type DeliveryMetrics } from "@/hooks/use-delivery-metrics"
import { statusTone, type StatusTone } from "@/components/ui-kit"

const toneVariant = { success: "success", destructive: "destructive", warning: "warning", neutral: "secondary" } as const

/** A free-form status string (sync, health, check result) as a tinted PanelUI badge. */
export function StatusPill({ status, tone }: { status: string; tone?: StatusTone }) {
  return <Badge variant={toneVariant[tone ?? statusTone(status)]} size="sm" dot className="capitalize">{status.toLowerCase().replaceAll("_", " ")}</Badge>
}

/** A frame row that navigates with the Next.js router instead of a full page load. */
export function LinkRow({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Frame.Row
      render={<Link href={href} />}
      chevron
      className="cursor-pointer outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {children}
    </Frame.Row>
  )
}

/** "View all" style link that sits in a frame header. */
export function FrameLink({ href, children }: { href: string; children: ReactNode }) {
  return <Button render={<Link href={href} />} nativeButton={false} variant="outline" size="sm" className="bg-background">{children}</Button>
}

type SummaryProps = {
  total: number
  healthy: number
  attention: number
  approvals: number
  failedSyncs: { failed: number; total: number; label: string } | null
  hrefs: { applications: string; approvals: string; syncs: string }
}

export function SummaryKpis({ total, healthy, attention, approvals, failedSyncs, hrefs }: SummaryProps) {
  const entries = [
    { label: "Applications", value: total, note: total ? `${healthy} healthy · ${total - healthy} not healthy` : "No applications yet", href: hrefs.applications, icon: Layers01Icon, tone: attention ? "caution" : "neutral" },
    { label: "Awaiting approval", value: approvals, note: "Plans to review", href: hrefs.approvals, icon: Task01Icon, tone: approvals ? "caution" : "neutral" },
    { label: "Failed syncs", value: failedSyncs?.failed ?? "–", note: failedSyncs?.label ?? "7 days", href: hrefs.syncs, icon: Alert02Icon, tone: failedSyncs?.failed ? "bad" : "neutral" },
  ] as const
  return (
    <nav aria-label="Workspace status" className="grid gap-2 sm:grid-cols-3">
      {entries.map(({ label, value, note, href, icon, tone }) => (
        <Kpi key={label} surface render={<Link href={href} />} className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 rounded-xl p-3 focus-visible:ring-2 focus-visible:ring-ring sm:grid-cols-[auto_1fr] sm:p-4">
          <Kpi.Icon tone={tone === "caution" ? "neutral" : tone} className={tone === "caution" ? "row-span-2 bg-warning/15 text-warning-foreground" : "row-span-2"}><HugeiconsIcon icon={icon} aria-hidden="true" /></Kpi.Icon>
          <Kpi.Title>{label}</Kpi.Title>
          <Kpi.Content className="col-start-3 row-span-2 row-start-1 sm:col-start-2 sm:row-span-1 sm:row-start-2"><span className="text-2xl font-semibold leading-none tabular-nums">{value}</span></Kpi.Content>
          <Kpi.Footer className="block min-w-0 col-start-2 text-xs sm:col-span-2 sm:mt-1">
            {note}
            {label === "Applications" && total > 0 && (
              <span aria-hidden="true" className="mt-1.5 flex h-1.5 w-full overflow-hidden rounded-full bg-warning">
                <span className="h-full bg-success" style={{ width: `${100 * healthy / total}%` }} />
              </span>
            )}
          </Kpi.Footer>
        </Kpi>
      ))}
    </nav>
  )
}

function duration(seconds: number) {
  if (seconds < 60) return `${Math.round(seconds)}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ${minutes % 60}m`
  return `${Math.round(hours / 24)}d`
}

/** Relative change; null when there is nothing to compare with. */
const change = (current: number, previous: number) => previous ? ((current - previous) / previous) * 100 : null

/**
 * How delivery is going over time: deploy frequency, failure rate and time to restore
 * (three of the four DORA measures), each against the period before.
 */
export function DeliverySection({ metrics, error, loading, range, onRangeChange, applicationHref, description }: {
  metrics?: DeliveryMetrics
  error?: unknown
  loading: boolean
  range: "7d" | "30d"
  onRangeChange: (range: "7d" | "30d") => void
  /** Omit for one application's own measures: there is no "most failures" list to link from. */
  applicationHref?: (id: string) => string
  description?: string
}) {
  const days = range === "30d" ? 30 : 7
  const caption = `vs previous ${days} days`
  const current = metrics?.current
  const previous = metrics?.previous
  const rate = current ? failureRate(current) : null
  const previousRate = previous ? failureRate(previous) : null
  const deployChange = current && previous ? change(current.deployments, previous.deployments) : null
  const restoreChange = current?.restoreSeconds != null && previous?.restoreSeconds != null ? change(current.restoreSeconds, previous.restoreSeconds) : null
  const emptyPeriod = !!current && !loading && current.deployments + current.failed === 0 && !current.restored
  const pending = <Skeleton className="h-8 w-20 motion-reduce:animate-none" />
  return (
    <Section surface={emptyPeriod} title="Delivery" description={description ?? `The last ${days} days compared with the ${days} before.`} action={
      <Tabs value={range} onValueChange={(value) => { if (value === "7d" || value === "30d") onRangeChange(value) }}>
        <Tabs.List aria-label="Delivery period"><Tabs.Trigger value="7d">7 days</Tabs.Trigger><Tabs.Trigger value="30d">30 days</Tabs.Trigger></Tabs.List>
      </Tabs>
    }>
      {error ? <p role="status" className="text-sm text-muted-foreground">Delivery measures could not be loaded.</p> : emptyPeriod ? (
        <dl className="divide-y">
          {([
            ["Successful deployments", current.deployments, previous?.deployments, Rocket01Icon],
            ["Failed deployments", current.failed, previous?.failed, Alert02Icon],
            ["Recoveries", current.restored, previous?.restored, Clock01Icon],
          ] as const).map(([label, value, prior, icon]) => (
            <div key={String(label)} className="flex items-center gap-3 py-3">
              <HugeiconsIcon icon={icon} className="size-4 text-muted-foreground" aria-hidden="true" />
              <dt className="flex-1 text-sm">{String(label)}</dt>
              <dd className="text-right"><strong className="tabular-nums">{String(value)}</strong>{prior != null && <span className="ml-2 text-xs text-muted-foreground">vs {String(prior)} prior</span>}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className={`grid gap-3 ${applicationHref ? "lg:grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,1.2fr)]" : "sm:grid-cols-3"}`}>
          <Kpi surface className="h-full gap-3">
            <Kpi.Header><Kpi.Icon><HugeiconsIcon icon={Rocket01Icon} strokeWidth={1.8} /></Kpi.Icon><Kpi.Title>Deployments per day</Kpi.Title></Kpi.Header>
            <Kpi.Content>{loading || !current ? pending : <Kpi.Value>{(current.deployments / days).toFixed(1)}</Kpi.Value>}</Kpi.Content>
            <Kpi.Footer>{current ? <>{deployChange != null ? <Kpi.Trend value={deployChange} threshold={1} caption={caption} /> : `${current.deployments} in ${days} days`}</> : null}</Kpi.Footer>
          </Kpi>
          <Kpi surface className="h-full gap-3">
            <Kpi.Header><Kpi.Icon tone={rate ? "bad" : "neutral"}><HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} /></Kpi.Icon><Kpi.Title>Failure rate</Kpi.Title></Kpi.Header>
            <Kpi.Content>{loading || !current ? pending : <Kpi.Value>{rate == null ? "–" : `${(rate * 100).toFixed(rate < 0.1 && rate > 0 ? 1 : 0)}%`}</Kpi.Value>}</Kpi.Content>
            <Kpi.Footer>{current ? rate != null && previousRate != null
              ? <Kpi.Trend value={(rate - previousRate) * 100} goodDirection="down" threshold={0.5} format={(value) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)} pts`} caption={caption} />
              : rate == null ? "No finished runs" : `${current.failed} of ${current.deployments + current.failed} runs failed` : null}</Kpi.Footer>
          </Kpi>
          <Kpi surface className="h-full gap-3">
            <Kpi.Header><Kpi.Icon><HugeiconsIcon icon={Clock01Icon} strokeWidth={1.8} /></Kpi.Icon><Kpi.Title>Time to restore</Kpi.Title></Kpi.Header>
            <Kpi.Content>{loading || !current ? pending : <Kpi.Value>{current.restoreSeconds == null ? "–" : duration(current.restoreSeconds)}</Kpi.Value>}</Kpi.Content>
            <Kpi.Footer>{current ? restoreChange != null
              ? <Kpi.Trend value={restoreChange} goodDirection="down" threshold={5} caption={caption} />
              : current.restored ? `median of ${current.restored} recover${current.restored === 1 ? "y" : "ies"}` : current.failed ? "No failure fixed yet" : "No failures" : null}</Kpi.Footer>
          </Kpi>
          {applicationHref && <Frame>
            <Frame.Header><Frame.Title as="h3">Most failures</Frame.Title></Frame.Header>
            <Frame.Panel>
              {loading || !metrics ? <p role="status" className="px-4 py-4 text-sm text-muted-foreground">Loading…</p>
                : metrics.failuresByApplication.length ? metrics.failuresByApplication.slice(0, 3).map((item) => (
                  <LinkRow key={item.applicationId} href={applicationHref(item.applicationId)}>
                    <Frame.Content>
                      <Frame.Title as="p">{item.name}</Frame.Title>
                      <Frame.Description>{item.failed} of {item.total} run{item.total === 1 ? "" : "s"} failed</Frame.Description>
                    </Frame.Content>
                  </LinkRow>
                )) : <p className="px-4 py-4 text-sm text-muted-foreground">No failed runs in the last {days} days.</p>}
            </Frame.Panel>
          </Frame>}
        </div>
      )}
    </Section>
  )
}
