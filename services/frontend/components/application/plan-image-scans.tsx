"use client"

import { Search01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useEffect, useState } from "react"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Input } from "@/components/panelui/input"
import { Sheet } from "@/components/panelui/sheet"
import { api, errorMessage } from "@/lib/api"
import type { RunBranch } from "@/components/application/run-progress"
import type { StageStatus } from "@/lib/run-progress"

const statuses = {
  unpinned: { label: "Digest required", variant: "warning" },
  unscanned: { label: "Ready to scan", variant: "outline" },
  queued: { label: "Queued", variant: "outline" },
  submitting: { label: "Submitting", variant: "outline" },
  pending: { label: "Scanning", variant: "outline" },
  pass: { label: "Policy passed", variant: "success" },
  fail: { label: "Policy failed", variant: "destructive" },
  error: { label: "Scan error", variant: "warning" },
} as const

type Scan = {
  image: string
  status: keyof typeof statuses
  reportUrl?: string
  criticalCount: number
  highCount: number
}

type ScanResponse = { connected: boolean; items: Scan[] }

function isPending(scan: Scan) {
  return scan.status === "queued" || scan.status === "submitting" || scan.status === "pending"
}

export type PlanImageScansState = {
  items: Scan[]
  error?: string
  busy: boolean
  canStart: boolean
  start: () => Promise<void>
  imageCount: string
  summary: string[]
}

/**
 * The plan's JustScan results, polled while scans run. Null while loading, and when JustScan
 * is not connected or the plan has no images, so callers show nothing.
 */
export function usePlanImageScans(planId: string | undefined, canScan: boolean): PlanImageScansState | null {
  const path = planId ? `/api/v1/plans/${encodeURIComponent(planId)}/justscan` : undefined
  // Keyed by path, so another plan never shows this plan's scans while its own load.
  const [loaded, setLoaded] = useState<{ path: string; data?: ScanResponse; error?: string }>()
  const [busy, setBusy] = useState(false)
  const current = loaded && loaded.path === path ? loaded : undefined
  const data = current?.data
  const error = current?.error
  const pending = data?.items.some(isPending) ?? false

  useEffect(() => {
    if (busy || !path) return
    const controller = new AbortController()
    async function load(target: string) {
      try {
        const result = await api<ScanResponse>(target, { signal: controller.signal })
        if (!controller.signal.aborted) setLoaded({ path: target, data: result })
      } catch (cause) {
        if (!controller.signal.aborted) setLoaded((previous) => ({ path: target, data: previous?.path === target ? previous.data : undefined, error: errorMessage(cause) }))
      }
    }
    if (!pending) void load(path)
    const interval = pending ? window.setInterval(() => void load(path), 5000) : undefined
    return () => {
      controller.abort()
      window.clearInterval(interval)
    }
  }, [path, pending, busy])

  if (!path || (!error && (!data?.connected || data.items.length === 0))) return null
  const target = path
  async function start() {
    setBusy(true)
    try {
      setLoaded({ path: target, data: await api<ScanResponse>(target, { method: "POST" }) })
    } catch (cause) {
      setLoaded((previous) => ({ path: target, data: previous?.path === target ? previous.data : undefined, error: errorMessage(cause) }))
    } finally {
      setBusy(false)
    }
  }
  const items = data?.items ?? []
  const counts = { unpinned: 0, unscanned: 0, queued: 0, submitting: 0, pending: 0, pass: 0, fail: 0, error: 0 }
  for (const scan of items) counts[scan.status]++
  const summary = [
    [counts.fail, "policy failed"],
    [counts.error, counts.error === 1 ? "scan error" : "scan errors"],
    [counts.queued + counts.submitting + counts.pending, "in progress"],
    [counts.unscanned, "ready to scan"],
    [counts.unpinned, "digest required"],
    [counts.pass, "passed"],
  ].flatMap(([count, label]) => count ? [`${count} ${label}`] : [])
  return {
    items,
    error,
    busy,
    canStart: canScan && items.some((scan) => scan.status === "unscanned" || scan.status === "error"),
    start,
    imageCount: `${items.length} ${items.length === 1 ? "image" : "images"}`,
    summary,
  }
}

/** The scans as an optional step of the plan's flow, beside the path from plan to sync. */
export function imageScansBranch(scans: PlanImageScansState, after: string): RunBranch {
  const { items } = scans
  const failed = items.filter((scan) => scan.status === "fail").length
  const running = items.some(isPending)
  const errored = items.some((scan) => scan.status === "error")
  const ready = items.some((scan) => scan.status === "unscanned")
  const passed = items.length > 0 && items.every((scan) => scan.status === "pass")
  const status: StageStatus = failed ? "failed" : running ? "running" : passed ? "complete" : "pending"
  const badge = failed ? { label: `${failed} failed`, color: "destructive" as const }
    : running ? { label: "Scanning", color: "primary" as const }
    : errored ? { label: "Scan error", color: "warning" as const }
    : passed ? { label: "Passed", color: "success" as const }
    : ready ? { label: "Not run", color: "muted" as const }
    : items.length ? { label: "Needs digest", color: "warning" as const }
    : { label: "Unavailable", color: "warning" as const }
  const caption = scans.error && !items.length ? "Couldn’t load scans" : [scans.imageCount, ...scans.summary.slice(0, 1)].join(" · ")
  return {
    after,
    badge,
    stage: { id: "image-scans", title: "Image scans", status, caption, details: [] },
    content: <>
      {scans.canStart && <Button size="sm" variant="outline" loading={scans.busy} onClick={() => void scans.start()}>Scan images</Button>}
      <PlanImageScansSheet scans={scans} />
    </>,
  }
}

/** Every image of the plan with its scan result, opened from the flow's scans step. */
export function PlanImageScansSheet({ scans }: { scans: PlanImageScansState }) {
  const { items, error, imageCount } = scans
  const [query, setQuery] = useState("")
  const filter = query.trim().toLowerCase()
  const visibleItems = items.filter((scan) => scan.image.toLowerCase().includes(filter))

  return (
    <Sheet side="right" onOpenChange={(open) => { if (!open) setQuery("") }}>
      <Sheet.Trigger render={<Button size="sm" variant="ghost" className={scans.canStart ? undefined : "-ms-2"} />}>View images</Sheet.Trigger>
      <Sheet.Content className="w-full max-w-xl">
        <Sheet.Header>
          <Sheet.Title>JustScan image scans</Sheet.Title>
          <Sheet.Close />
          {items.length > 0 && <Sheet.Description>{[`${imageCount} in this plan`, ...scans.summary].join(" · ")}. Scanning is optional and does not block the sync.</Sheet.Description>}
        </Sheet.Header>
        {items.length > 1 && (
          <div className="shrink-0 px-6 pb-3">
            <Input.Group size="sm">
              <Input.Addon><HugeiconsIcon icon={Search01Icon} aria-hidden="true" className="size-4" /></Input.Addon>
              <Input type="search" aria-label="Search images" placeholder="Search images…" value={query} onChange={(event) => setQuery(event.target.value)} />
            </Input.Group>
          </div>
        )}
        <Sheet.Body>
          {error && <p role="alert" className="break-words py-2 text-sm text-destructive">{error}</p>}
          {filter && visibleItems.length === 0 && <p role="status" className="py-3 text-sm text-muted-foreground">No images match your search.</p>}
          <ul className="divide-y">
            {visibleItems.map((scan) => {
              const status = statuses[scan.status]
              const complete = scan.status === "pass" || scan.status === "fail"

              return (
                <li key={scan.image} className="min-w-0 space-y-2 py-3">
                  <code className="block text-xs leading-5 [overflow-wrap:anywhere]">{scan.image}</code>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Badge size="sm" variant={status.variant}>{status.label}</Badge>
                    {complete && <span className="text-xs text-muted-foreground">{scan.criticalCount} critical · {scan.highCount} high</span>}
                    {scan.reportUrl && <Button nativeButton={false} render={<a href={scan.reportUrl} target="_blank" rel="noreferrer" />} size="sm" variant="ghost" className="ms-auto">Open report</Button>}
                  </div>
                </li>
              )
            })}
          </ul>
        </Sheet.Body>
      </Sheet.Content>
    </Sheet>
  )
}
