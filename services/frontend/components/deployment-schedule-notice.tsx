"use client"

import { useEffect, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Card } from "@/components/panelui/card"
import { Alert02Icon, Clock01Icon } from "@hugeicons/core-free-icons"
import { api } from "@/lib/api"
import type { DeploymentSchedule } from "@/lib/types"
import { Alert } from "@/components/panelui/alert"
import { Button } from "@/components/panelui/button"
import { Badge } from "@/components/panelui/badge"

export function ScheduleWarning({
  reasons,
  nextAllowedAt,
  children,
}: {
  reasons: string[]
  nextAllowedAt?: string
  children?: React.ReactNode
}) {
  const frozen = reasons.some((reason) => reason.includes("deployment freeze"))
  const next = nextAllowedAt && new Date(nextAllowedAt)
  return (
    <Card size="sm" className="w-full min-w-0">
      <Card.Header>
        <Card.Title as="h3" className="flex items-center gap-2">
          <HugeiconsIcon icon={Clock01Icon} className="size-5 shrink-0 text-warning" aria-hidden="true" />
          {frozen ? "Deployment freeze active" : "Outside maintenance window"}
        </Card.Title>
        <Card.Description>
          {next ? "Deployment can start once all restrictions clear." : "Review the deployment schedule to find an allowed start."}
        </Card.Description>
      </Card.Header>
      <Card.Content className="space-y-4">
        <dl className="divide-y text-sm">
          {reasons.map((reason, index) => {
            const match = /^(Workspace|Application): ([\s\S]*)$/.exec(reason)
            const rule = match?.[2] ?? reason
            return <div key={index} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2.5">
              <dt className="text-muted-foreground">{match?.[1] ?? "Restriction"}</dt>
              <dd className="min-w-0 break-words [overflow-wrap:anywhere]">
                {rule === "outside maintenance windows" ? "Maintenance window closed" : rule.replace(/^deployment freeze — /, "Freeze · ")}
              </dd>
            </div>
          })}
          <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 pt-3">
            <dt className="text-muted-foreground">Earliest start</dt>
            <dd className="font-medium tabular-nums">
              {next ? <time dateTime={nextAllowedAt}>{next.toLocaleString(undefined, {
                weekday: "short", month: "short", day: "numeric", year: "numeric",
                hour: "2-digit", minute: "2-digit", timeZoneName: "short",
              })}</time> : "No available window"}
            </dd>
          </div>
        </dl>
        {children && <div className="flex flex-wrap gap-2 border-t pt-4 empty:hidden">{children}</div>}
      </Card.Content>
    </Card>
  )
}

/** Server-evaluated availability includes inherited workspace restrictions. */
export function DeploymentScheduleNotice({
  scope,
  id,
  onViewSchedule,
  layout = "notice",
}: {
  scope: "workspaces" | "applications"
  id: string
  onViewSchedule?: () => void
  layout?: "notice" | "chip"
}) {
  const [data, setData] = useState<DeploymentSchedule | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const result = await api<DeploymentSchedule>(
          `/api/v1/${scope}/${encodeURIComponent(id)}/deployment-schedule`
        )
        if (active) {
          setData(result)
          setUnavailable(false)
        }
      } catch {
        if (active) setUnavailable(true)
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 15_000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [scope, id])
  if (layout === "chip") {
    if (!unavailable && (!data || data.decision.allowed)) return null
    const frozen = data?.decision.reasons.some((reason) =>
      reason.includes("deployment freeze")
    )
    // Say when deploying is possible again, so the chip answers the question it raises.
    const until = data?.decision.nextAllowedAt ? ` until ${shortMoment(data.decision.nextAllowedAt)}` : ""
    const label = unavailable
      ? "Schedule unavailable"
      : frozen
        ? `Deployment freeze${until || " active"}`
        : `Deployments restricted${until}`
    return (
      <Badge
        variant={unavailable ? "secondary" : "warning"}
        size="sm"
        render={
          onViewSchedule ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onViewSchedule}
              aria-label={`${label}. View deployment schedule`}
            />
          ) : undefined
        }
      >
        <HugeiconsIcon
          icon={Alert02Icon}
          strokeWidth={1.8}
          aria-hidden="true"
        />
        {label}
      </Badge>
    )
  }
  if (unavailable)
    return (
      <Alert tone="neutral" className="mb-5">
        <Alert.Icon />
        <Alert.Title>Deployment availability unavailable</Alert.Title>
        <Alert.Description>
          The deployment schedule could not be refreshed. Availability will be
          checked again automatically.
        </Alert.Description>
      </Alert>
    )
  if (!data || data.decision.allowed) return null
  return (
    <div className="mb-5">
      <ScheduleWarning
        reasons={data.decision.reasons}
        nextAllowedAt={data.decision.nextAllowedAt}
      >
        {onViewSchedule && (
          <Button variant="outline" size="sm" onClick={onViewSchedule}>
            View deployment schedule
          </Button>
        )}
      </ScheduleWarning>
    </div>
  )
}

/** "Fri 18:00" within the coming week, "12 Jan" beyond it: short enough for a chip. */
function shortMoment(iso: string) {
  const at = new Date(iso)
  return at.getTime() - Date.now() < 6 * 86_400_000
    ? at.toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })
    : at.toLocaleDateString(undefined, { day: "numeric", month: "short" })
}
