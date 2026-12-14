"use client"

import { useEffect, useState } from "react"
import { runtimeSignal } from "@/lib/topology-map"
import { conciseKubernetesMessage } from "@/lib/kubernetes-message"
import { scheduleHold } from "@/lib/run-progress"
import { diffId } from "./helpers"
import type { Identity, ResourceTopology, Operation } from "@/lib/types"
import { runtimeFreshness } from "@/lib/runtime-health"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon, HeartCheckIcon, ArrowRight01Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/panelui/button"
import { Disclosure } from "@/components/ui/collapsible"
import { AppDialog } from "@/components/app-dialog"
import { StatusBadge } from "@/components/ui-kit"
import type { ApplicationStatus } from "@/lib/application-status"
import type { Application, ApplicationHealthTransition } from "@/lib/types"

/** Single application status line: sync state, blockers, runtime health and freshness. */
/** The runtime states that are a problem in their own right, not a passing rollout. */
export function runtimeProblem(status: ApplicationStatus) {
  return status.runtime.reliable && status.runtime.observed && ["Degraded", "Missing"].includes(status.runtime.status)
}

export function RuntimeHealthStrip({ topology, operations, onInspect, application, healthHistory, status, reconnecting = false, open: controlledOpen, onOpenChange, badges = true }: { topology: ResourceTopology | null; operations: Operation[]; onInspect: (id: string) => void; application: Application; healthHistory: ApplicationHealthTransition[]; status: ApplicationStatus; reconnecting?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; /** False when a status panel already shows sync and runtime: only blockers and the dialog remain (the panel shows freshness). */ badges?: boolean }) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = (next: boolean) => { setUncontrolledOpen(next); onOpenChange?.(next) }
  const [now, setNow] = useState(() => Date.now())
  // "Observed 10s ago" does not need per-second precision; a coarse tick keeps the header from re-rendering every second.
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 10_000); return () => window.clearInterval(timer) }, [])
  const condition = application.healthCondition
  const freshness = runtimeFreshness(condition?.observedAt, now)
  // An unhealthy runtime must not hide behind a green sync badge, so it gets a badge of its own.
  const runtimeAlert = status.runtime.reliable && status.runtime.observed && !["Healthy", "Unknown"].includes(status.runtime.status)
  const parts = runtimeAlert ? status.parts.filter((part) => !part.startsWith("Runtime ")) : status.parts
  const issues = new Map<string, { id?: string; identity: Identity; detail: string; status: string }>()
  const nodes = topology?.nodes ?? []
  if (open) {
    for (const item of condition?.resources ?? []) {
      if (item.status === "Healthy") continue
      const key = diffId(item.identity)
      issues.set(key, {
        id: nodes.find(node => diffId(node.identity) === key)?.id,
        identity: item.identity,
        detail: conciseKubernetesMessage(item.message || item.reason),
        status: item.status,
      })
    }
    for (const node of nodes) {
      if (runtimeSignal(node) !== "degraded") continue
      const key = diffId(node.identity)
      issues.set(key, {
        id: node.id, identity: node.identity,
        status: node.health?.status === "Missing" ? "Missing" : "Degraded",
        detail: node.routingHealth?.label || node.healthSummary?.failureReason || issues.get(key)?.detail ||
          conciseKubernetesMessage(node.health?.message || node.health?.reason || node.phase || "Check resource events"),
      })
    }
  }
  const hold = operations.filter(op => op.type !== "resource_action").map(scheduleHold).find(Boolean)
  const paused = condition?.status === "Suspended"
  const details = new Set(Array.from(issues.values(), issue => issue.detail))
  const sharedCause = issues.size > 1 && details.size === 1 ? [...details][0] : undefined
  const degraded = Array.from(issues.values()).some(issue => ["Missing", "Degraded"].includes(issue.status))
  const title = issues.size ? (issues.size === 1 ? "1 resource needs attention" : issues.size + " resources need attention")
    : paused ? "Auto-sync is paused" : "Application health"
  return <div className={badges ? "flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" : "contents"}>
    {/* One signal per record: when the runtime is worse than the sync state, only the runtime badge is coloured. */}
    {badges && <StatusBadge status={status.sync} tone={runtimeAlert ? "neutral" : undefined} />}
    {badges && runtimeAlert && <StatusBadge status={`Runtime ${status.runtime.status}`} />}
    {badges && parts.length > 0 && <span className="text-muted-foreground">{parts.slice(0, 2).join(" · ")}{parts.length > 2 ? ` · +${parts.length - 2}` : ""}</span>}
    {badges && <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-xs" onClick={() => setOpen(true)}>
      <HugeiconsIcon icon={HeartCheckIcon} strokeWidth={1.8} aria-hidden="true" />
      Health details
      <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={1.8} aria-hidden="true" data-icon="inline-end" />
    </Button>}
    {badges && <span className={freshness.stale || reconnecting ? "text-warning-foreground dark:text-warning" : ""} title={condition?.observedAt ? `${new Date(condition.observedAt).toLocaleString()} · Updates automatically` : undefined}>{freshness.label.replace("Runtime observed", "Observed")}{reconnecting ? " · Reconnecting" : freshness.stale && condition?.observedAt ? " · Stale" : ""}{condition?.status === "Partial" ? " · Partial observation" : ""}</span>}
    <AppDialog open={open} onOpenChange={setOpen} variant="info" size="lg" title={title}>
      <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{application.name}</span>
          <span className={freshness.stale || reconnecting ? "text-warning-foreground dark:text-warning" : ""}>
            {reconnecting ? "Reconnecting · Last known state" : freshness.label}{freshness.stale && condition?.observedAt ? " · Stale" : ""}
          </span>
        </div>
        {sharedCause && <div className="flex items-start gap-3">
          <HugeiconsIcon icon={Alert02Icon} aria-hidden="true" className={`mt-0.5 size-5 shrink-0 ${degraded ? "text-destructive" : "text-warning-foreground dark:text-warning"}`} />
          <div>
            <h3 className="font-semibold">{sharedCause}</h3>
            {sharedCause === "No matching pods" && <p className="mt-1 text-muted-foreground">Check the service selector and the pods it targets.</p>}
          </div>
        </div>}
        {issues.size > 0 && <ul className="divide-y overflow-hidden rounded-xl border">
          {Array.from(issues, ([key, issue]) => {
            const { identity, id } = issue
            const content = <>
              {!sharedCause && <HugeiconsIcon icon={Alert02Icon} aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${["Missing", "Degraded"].includes(issue.status) ? "text-destructive" : "text-warning-foreground dark:text-warning"}`} />}
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{sharedCause ? identity.kind : issue.detail}</span>
                <span className="mt-1 block text-xs text-muted-foreground">{!sharedCause && identity.kind + " · "}{identity.namespace && identity.namespace + "/"}{identity.name}</span>
              </span>
              {id && <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" className="size-4 shrink-0 self-center text-muted-foreground" />}
            </>
            return <li key={key}>{id ? <Button type="button" variant="ghost" className="h-auto w-full items-start justify-start gap-3 whitespace-normal rounded-none p-3 text-left font-normal" onClick={() => {
              setOpen(false)
              onInspect(id)
            }}>{content}</Button> : <div className="flex items-start gap-3 p-3">{content}</div>}</li>
          })}
        </ul>}
        {hold && <div className="rounded-xl bg-warning/10 p-3">
          <div className="flex flex-wrap items-center gap-2"><StatusBadge status="Queued" tone="warning" /><strong>{hold.reason}</strong></div>
          <p className="mt-1 text-xs">{hold.timing}</p>
        </div>}
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={condition?.status === "Healthy" && degraded ? "Degraded" : condition?.status ?? "Unknown"} />
          {paused ? <span>{issues.size ? "Auto-sync is paused." : "Automatic updates are paused for this application."}</span>
            : !issues.size && <span>{condition?.message || "Waiting for the first cluster observation."}</span>}
        </div>
        {condition?.warnings?.map((warning, index) => <p key={index} className="text-warning-foreground dark:text-warning">{warning}</p>)}
        <div className="space-y-3 border-t pt-3">
        <Disclosure summary="Technical details">
          <div className="space-y-2 text-xs text-muted-foreground">
            <strong>{condition?.reason || "HealthNotObserved"}</strong>
            <p>{condition?.message}</p>
            {condition?.lastTransitionTime && <p>Last change · {new Date(condition.lastTransitionTime).toLocaleString()}</p>}
            {condition?.observedAt && <p>Observed · {new Date(condition.observedAt).toLocaleString()}</p>}
            {condition?.resources?.map(item => <p key={diffId(item.identity)}>{item.identity.kind} {item.identity.name} · {[item.reason, item.readiness, item.phase, item.message].filter(Boolean).join(" · ")}</p>)}
          </div>
        </Disclosure>
        <Disclosure summary={`Health history (${healthHistory.length})`}>
          {healthHistory.length ? <ol className="space-y-2">{healthHistory.map((item) => <li key={item.id} className="flex flex-wrap items-center gap-2 text-sm"><StatusBadge status={item.status} /><strong>{item.reason}</strong><span className="min-w-0 flex-1 text-muted-foreground">{item.message}</span><time className="text-muted-foreground" dateTime={item.changedAt}>{new Date(item.changedAt).toLocaleString()}</time></li>)}</ol> : <p className="text-sm text-muted-foreground">No health transitions have been recorded yet.</p>}
        </Disclosure>
        </div>
      </div>
    </AppDialog>
  </div>
}
