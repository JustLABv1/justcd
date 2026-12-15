"use client"

import Link from "next/link"
import type { ReactNode } from "react"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Frame } from "@/components/panelui/frame"
import { Kpi } from "@/components/panelui/kpi"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon, Layers01Icon, Link04Icon, Task01Icon, Clock01Icon, Rocket01Icon } from "@hugeicons/core-free-icons"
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
  /** Deliberately paused: left out of the healthy ratio. */
  paused?: number
  approvals: number
  failedSyncs: { failed: number; total: number; label: string } | null
  connections: { total: number; problems: number; critical: boolean; loaded: boolean }
  hrefs: { applications: string; approvals: string; syncs: string; connections: string }
}

/** Neutral Kpi parts read as quiet when there is nothing to count. */
const quiet = (value: number | string) => value === 0 || value === "–" ? "text-muted-foreground" : undefined

/**
 * The workspace at a glance: one strip of figures that link to where they come from.
 * "Needs attention" is not repeated here: the digest under it already counts it.
 */
export function SummaryKpis({ total, healthy, paused = 0, approvals, failedSyncs, connections, hrefs }: SummaryProps) {
  const active = total - paused
  const failed = failedSyncs?.failed ?? "–"
  const reachable = connections.total - connections.problems
  const entries = [
    {
      label: "Applications", value: total, href: hrefs.applications, icon: Layers01Icon, tone: "neutral",
      note: !total ? "No applications yet" : !active ? `All ${paused} paused` : (
        <span className="flex w-full min-w-0 items-center gap-2">
          <span aria-hidden="true" className="flex h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-warning/70">
            <span className="h-full bg-success" style={{ width: `${100 * healthy / active}%` }} />
          </span>
          <span className="shrink-0">{healthy} of {active} healthy{paused ? ` · ${paused} paused` : ""}</span>
        </span>
      ),
    },
    { label: "Awaiting approval", value: approvals, note: approvals ? "Plans to review" : "Nothing to review", href: hrefs.approvals, icon: Task01Icon, tone: approvals ? "caution" : "neutral" },
    { label: "Failed syncs", value: failed, note: failedSyncs ? `${failedSyncs.total} run${failedSyncs.total === 1 ? "" : "s"} · ${failedSyncs.label}` : "7 days", href: hrefs.syncs, icon: Alert02Icon, tone: failedSyncs?.failed ? "bad" : "neutral" },
    {
      label: "Connections", value: connections.loaded ? (connections.total ? `${reachable}/${connections.total}` : 0) : "–", href: hrefs.connections, icon: Link04Icon,
      tone: connections.critical ? "bad" : connections.problems ? "caution" : "neutral",
      note: !connections.loaded ? "Checking…" : !connections.total ? "None yet" : connections.problems ? `${connections.problems} need${connections.problems === 1 ? "s" : ""} attention` : "All reachable",
    },
  ] as const
  return (
    <nav aria-label="Workspace status">
      <Kpi.Group surface className="overflow-hidden p-0 *:px-4 *:first:ps-4 *:last:pe-4 sm:*:px-5 sm:*:first:ps-5 sm:*:last:pe-5 max-lg:grid max-lg:grid-cols-2 max-lg:gap-px max-lg:divide-x-0 max-lg:bg-border max-lg:*:bg-card">
        {entries.map(({ label, value, note, href, icon, tone }) => (
          <Kpi key={label} render={<Link href={href} />} className="gap-1.5 py-3.5 outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
            <Kpi.Header>
              <Kpi.Icon tone={tone === "caution" ? "neutral" : tone} className={`size-6 rounded-md [&_svg]:size-3.5 ${tone === "caution" ? "bg-warning/15 text-warning" : ""}`}><HugeiconsIcon icon={icon} strokeWidth={1.8} aria-hidden="true" /></Kpi.Icon>
              <Kpi.Title>{label}</Kpi.Title>
            </Kpi.Header>
            <Kpi.Value className={`text-2xl font-semibold ${tone === "bad" ? "text-destructive" : quiet(value) ?? ""}`}>{value}</Kpi.Value>
            <Kpi.Footer className="min-w-0 text-xs">{note}</Kpi.Footer>
          </Kpi>
        ))}
      </Kpi.Group>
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
    <Section surface title="Delivery" description={description ?? `The last ${days} days compared with the ${days} before.`} action={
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
        <div className={applicationHref ? "grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(14rem,1fr)]" : ""}>
          <Kpi.Group className="max-sm:flex-col max-sm:divide-x-0 max-sm:divide-y max-sm:*:px-0 max-sm:*:py-3 max-sm:*:first:pt-0 max-sm:*:last:pb-0">
            <Kpi className="gap-2">
              <Kpi.Header><Kpi.Icon className="size-6 rounded-md [&_svg]:size-3.5"><HugeiconsIcon icon={Rocket01Icon} strokeWidth={1.8} /></Kpi.Icon><Kpi.Title>Deployments per day</Kpi.Title></Kpi.Header>
              <Kpi.Content>{loading || !current ? pending : <Kpi.Value className="font-semibold">{(current.deployments / days).toFixed(1)}</Kpi.Value>}</Kpi.Content>
              <Kpi.Footer className="text-xs">{current ? <>{deployChange != null ? <Kpi.Trend className="text-xs" value={deployChange} threshold={1} caption={caption} /> : `${current.deployments} in ${days} days`}</> : null}</Kpi.Footer>
            </Kpi>
            <Kpi className="gap-2">
              <Kpi.Header><Kpi.Icon tone={rate ? "bad" : "neutral"} className="size-6 rounded-md [&_svg]:size-3.5"><HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} /></Kpi.Icon><Kpi.Title>Failure rate</Kpi.Title></Kpi.Header>
              <Kpi.Content>{loading || !current ? pending : <Kpi.Value className={`font-semibold ${rate ? "text-destructive" : ""}`}>{rate == null ? "–" : `${(rate * 100).toFixed(rate < 0.1 && rate > 0 ? 1 : 0)}%`}</Kpi.Value>}</Kpi.Content>
              <Kpi.Footer className="text-xs">{current ? rate != null && previousRate != null
                ? <Kpi.Trend className="text-xs" value={(rate - previousRate) * 100} goodDirection="down" threshold={0.5} format={(value) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)} pts`} caption={caption} />
                : rate == null ? "No finished runs" : `${current.failed} of ${current.deployments + current.failed} runs failed` : null}</Kpi.Footer>
            </Kpi>
            <Kpi className="gap-2">
              <Kpi.Header><Kpi.Icon className="size-6 rounded-md [&_svg]:size-3.5"><HugeiconsIcon icon={Clock01Icon} strokeWidth={1.8} /></Kpi.Icon><Kpi.Title>Time to restore</Kpi.Title></Kpi.Header>
              <Kpi.Content>{loading || !current ? pending : <Kpi.Value className={`font-semibold ${current.restoreSeconds == null ? "text-muted-foreground" : ""}`}>{current.restoreSeconds == null ? "–" : duration(current.restoreSeconds)}</Kpi.Value>}</Kpi.Content>
              <Kpi.Footer className="text-xs">{current ? restoreChange != null
                ? <Kpi.Trend className="text-xs" value={restoreChange} goodDirection="down" threshold={5} caption={caption} />
                : current.restored ? `median of ${current.restored} recover${current.restored === 1 ? "y" : "ies"}` : current.failed ? "No failure fixed yet" : "No failures" : null}</Kpi.Footer>
            </Kpi>
          </Kpi.Group>
          {applicationHref && <div className="min-w-0 space-y-2 max-lg:border-t max-lg:pt-4 lg:border-s lg:ps-6">
            <h3 className="text-sm font-medium text-muted-foreground">Most failures</h3>
            {loading || !metrics ? <p role="status" className="text-sm text-muted-foreground">Loading…</p>
              : metrics.failuresByApplication.length ? <ul className="-mx-2 space-y-0.5">
                {metrics.failuresByApplication.slice(0, 3).map((item) => (
                  <li key={item.applicationId}>
                    <Link href={applicationHref(item.applicationId)} className="flex items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="min-w-0 truncate font-medium">{item.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{item.failed}/{item.total} failed</span>
                    </Link>
                  </li>
                ))}
              </ul> : <p className="text-sm text-muted-foreground">No failed runs in the last {days} days.</p>}
          </div>}
        </div>
      )}
    </Section>
  )
}
