"use client"

import { useCallback, useEffect, useState, type ReactNode } from "react"
import { Flow, type FlowColor } from "@/components/panelui/flow"
import { Spinner } from "@/components/panelui/spinner"
import { HugeiconsIcon } from "@hugeicons/react"
import { Cancel01Icon, Clock01Icon, MinusSignIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import { cn } from "@/lib/utils"
import type { RunProgress, RunStage, StageStatus } from "@/lib/run-progress"

const statusLabels: Record<StageStatus, string> = {
  pending: "Not started",
  queued: "Waiting",
  running: "Running",
  complete: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
}

type BadgeColor = "primary" | "info" | "success" | "warning" | "destructive" | "muted"

const baseWidth = 184
const baseHeight = 56
/** Detailed nodes: a header with the stage's state, a body with what happened and what to do. */
const detailedWidth = 236
const detailedHeight = 128

const badgeFor: Record<StageStatus, { label: string; color: BadgeColor }> = {
  pending: { label: "Not started", color: "muted" },
  queued: { label: "Waiting", color: "warning" },
  running: { label: "Running", color: "primary" },
  complete: { label: "Done", color: "success" },
  failed: { label: "Failed", color: "destructive" },
  cancelled: { label: "Cancelled", color: "destructive" },
  skipped: { label: "Skipped", color: "muted" },
}
const columnGap = 32
const rowGap = 28
/** Room between the main row and an optional branch under it, for the edge's "Optional" pill. */
const branchGap = 44

/**
 * An optional step beside the main path, such as image scans: drawn under the row with dashed
 * edges from `after` into the stage that follows it, so the main path still reads as complete without it.
 */
export type RunBranch = { stage: RunStage; after: string; badge: { label: string; color: BadgeColor }; content?: ReactNode; label?: string }
const pad = 12

/** Time left until a deadline, as a short phrase. */
function remaining(expiresAt: string, now: number) {
  const left = Date.parse(expiresAt) - now
  if (left <= 0) return null
  const minutes = Math.ceil(left / 60000)
  if (minutes < 60) return `${minutes}m left`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m left`
}

/** The icon tile on the left of a node. A running stage spins; the others state their outcome. */
function StageIcon({ status, deadline, small = false }: { status: StageStatus; deadline?: "open" | "soon" | "over"; small?: boolean }) {
  const tone = deadline
    ? deadline === "over" ? "bg-destructive/15 text-destructive" : deadline === "soon" ? "bg-warning/15 text-warning-foreground dark:text-warning" : "bg-info/15 text-info"
    : status === "complete"
      ? "bg-success/15 text-success"
      : status === "running"
        ? "bg-primary/15 text-primary"
        : status === "failed" || status === "cancelled"
          ? "bg-destructive/15 text-destructive"
          : "bg-muted text-muted-foreground"
  return (
    <span aria-hidden="true" className={cn("grid shrink-0 place-items-center", small ? "size-6 rounded-md [&_svg]:size-3.5" : "size-8 rounded-lg", tone)}>
      {deadline ? <HugeiconsIcon icon={Clock01Icon} strokeWidth={2} className="size-4" />
        : status === "running" ? <Spinner className="size-4 motion-reduce:animate-none" />
        : status === "complete" ? <HugeiconsIcon icon={Tick02Icon} strokeWidth={2.5} className="size-4" />
        : status === "failed" || status === "cancelled" ? <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2.5} className="size-4" />
        : status === "skipped" ? <HugeiconsIcon icon={MinusSignIcon} strokeWidth={2.5} className="size-4" />
        : <span className="size-2 rounded-full bg-current opacity-60" />}
    </span>
  )
}

/** Colour and motion of the line that leads into `next`, so the flow reads as progress travelling forward. */
function edgeFor(previous: RunStage, next: RunStage): { color?: FlowColor; animated: boolean; dashed: boolean } {
  if (next.status === "queued" && next.tone === "warning") return { color: "warning", animated: false, dashed: true }
  if (next.status === "failed" || next.status === "cancelled") return { color: "destructive", animated: false, dashed: false }
  // Nothing travels into a step that will not run.
  if (next.status === "skipped") return { animated: false, dashed: true }
  if (previous.status === "complete" && next.status === "complete") return { color: "success", animated: false, dashed: false }
  if (previous.status === "complete" && (next.status === "running" || next.status === "queued")) return { color: "primary", animated: true, dashed: true }
  if (previous.status === "complete") return { color: "success", animated: false, dashed: false }
  return { animated: false, dashed: true }
}

/** What a stage says under its title: the outcome, then the time it happened. */
function stageCaption(stage: RunStage, now: number) {
  if (stage.caption) return stage.caption
  if (stage.expiresAt) {
    const left = remaining(stage.expiresAt, now)
    return left ?? "Expired"
  }
  const time = stage.time ? new Date(stage.time).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : null
  return [statusLabels[stage.status], time].filter(Boolean).join(" · ")
}

/**
 * Read-only backend progress drawn as a flow of stage nodes. The stage being worked on is
 * highlighted and the line leading into it animates. Narrow containers stack the stages.
 */
export function RunProgressStages({ progress, label, onStagePress, pressable = [], extras = {}, active, detailed = false, branch }: { progress: RunProgress; label: string; onStagePress?: (id: string) => void; /** Stages that open details when pressed. */ pressable?: string[]; /** Content under a stage's title, such as the buttons that complete it. */ extras?: Partial<Record<string, ReactNode>>; /** The stage whose action is the next step: highlighted, never dimmed. */ active?: string; /** Card-like nodes with a state badge and room for actions. */ detailed?: boolean; /** An optional side step, drawn only with `detailed`. */ branch?: RunBranch }) {
  const { stages } = progress
  const nodeWidth = detailed ? detailedWidth : baseWidth
  const nodeHeight = detailed ? detailedHeight : baseHeight
  const [now, setNow] = useState(() => Date.now())
  const hasDeadline = stages.some((stage) => stage.expiresAt)
  useEffect(() => {
    if (!hasDeadline) return
    const timer = window.setInterval(() => setNow(Date.now()), 15000)
    return () => window.clearInterval(timer)
  }, [hasDeadline])
  const deadlineState = (stage: RunStage) => !stage.expiresAt ? undefined : Date.parse(stage.expiresAt) <= now ? "over" as const : Date.parse(stage.expiresAt) - now < 5 * 60000 ? "soon" as const : "open" as const
  const [width, setWidth] = useState(0)
  const watch = useCallback((node: HTMLElement | null) => {
    if (!node) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  // The branch leaves its `after` stage and joins the stage that follows it.
  const branchFrom = detailed && branch ? stages.findIndex((stage) => stage.id === branch.after) : -1
  const shownBranch = branch && branchFrom >= 0 && branchFrom < stages.length - 1 ? branch : undefined
  const horizontalWidth = stages.length * nodeWidth + (stages.length - 1) * columnGap + pad * 2
  // Row when the stages fit without shrinking much, otherwise a column.
  const wide = width === 0 || width >= horizontalWidth * 0.75
  // In a column the branch takes the row after `after`, and later stages move down one.
  const row = (index: number) => shownBranch && !wide && index > branchFrom ? index + 1 : index
  const place = (index: number) => wide
    ? { x: pad + index * (nodeWidth + columnGap), y: pad }
    : { x: pad, y: pad + row(index) * (nodeHeight + rowGap) }
  const branchPlace = wide
    ? { x: pad + branchFrom * (nodeWidth + columnGap) + (nodeWidth + columnGap) / 2, y: pad + nodeHeight + branchGap }
    : { x: pad, y: pad + (branchFrom + 1) * (nodeHeight + rowGap) }
  const rows = stages.length + (shownBranch ? 1 : 0)
  const height = wide ? nodeHeight * (shownBranch ? 2 : 1) + (shownBranch ? branchGap : 0) + pad * 2 : rows * nodeHeight + (rows - 1) * rowGap + pad * 2
  const detailedNode = (stage: RunStage, position: { x: number; y: number }, options: { badge?: { label: string; color: BadgeColor }; content?: ReactNode; optional?: boolean } = {}) => {
    const deadline = deadlineState({ ...stage, expiresAt: stage.deadline })
    const isActive = stage.id === active
    const badge = options.badge ?? stage.badge ?? (isActive && (stage.status === "pending" || stage.status === "queued") ? { label: "Next step", color: "primary" as const } : badgeFor[stage.status])
    const press = onStagePress && pressable.includes(stage.id) ? () => onStagePress(stage.id) : undefined
    const content = options.content ?? extras[stage.id]
    return <Flow.Node
      key={stage.id}
      id={stage.id}
      position={position}
      draggable={false}
      onPress={press}
      data-stage-status={stage.status}
      data-active={isActive || undefined}
      data-optional={options.optional || undefined}
      style={{ width: nodeWidth, height: nodeHeight }}
      className={cn(
        "flex flex-col overflow-hidden transition-[opacity,box-shadow,border-color] duration-300",
        press ? "cursor-pointer hover:border-primary/50" : "cursor-default active:cursor-default",
        // An optional step is never dimmed for not having run: it may never run.
        (stage.status === "pending" || stage.status === "skipped") && !isActive && !options.optional && "opacity-60",
        options.optional && "border-dashed",
        (stage.status === "failed" || stage.status === "cancelled" || stage.tone === "destructive") && "border-destructive/50",
        stage.tone === "warning" && "border-warning/60",
        // Highlighted by class, not by the canvas's selection, which keeps the first node it was given.
        (isActive || stage.status === "running") && "border-primary shadow-md ring-2 ring-primary/25"
      )}
    >
      <Flow.NodeHeader className="px-3 py-2">
        <span className="flex min-w-0 items-center gap-2">
          <StageIcon status={stage.status} deadline={stage.status === "queued" && stage.tone === "warning" ? "soon" : undefined} small />
          <Flow.NodeTitle className="truncate">{stage.title}</Flow.NodeTitle>
        </span>
        <Flow.NodeBadge color={badge.color} className="shrink-0">{badge.label}</Flow.NodeBadge>
      </Flow.NodeHeader>
      <Flow.NodeContent className="flex min-h-0 flex-1 flex-col justify-between gap-2 px-3 py-2.5">
        <div className="min-w-0 space-y-0.5">
          <Flow.NodeDescription className="truncate text-xs">{press && stage.status === "failed" ? <span className="font-medium text-destructive">Click to view error</span> : stageCaption(stage, now)}</Flow.NodeDescription>
          {stage.id === "apply" && stage.details.map(detail => (
            <p key={detail.label} className="text-xs font-medium tabular-nums">{detail.value}</p>
          ))}
          {press && stage.status === "queued" && stage.tone === "warning" && <p className="text-xs font-medium text-primary">View restrictions →</p>}
          {stage.deadline && deadline && <p className={cn("truncate text-xs", deadline === "over" ? "text-destructive" : deadline === "soon" ? "text-warning-foreground dark:text-warning" : "text-muted-foreground")}>{deadline === "over" ? "Expired" : `Expires in ${remaining(stage.deadline, now)?.replace(" left", "")}`}</p>}
        </div>
        {content && <div className="flex min-w-0 items-center gap-2">{content}</div>}
      </Flow.NodeContent>
    </Flow.Node>
  }
  return <div ref={watch} className="min-w-0">
    <div className="overflow-hidden rounded-2xl" style={{ height }}>
      <Flow
        key={`${wide}-${stages.length}-${Boolean(shownBranch)}`}
        fitViewOnMount
        fitViewPadding={0}
        maxZoom={1}
        panOnDrag={false}
        zoomOnPinch={false}
        label={label}
        className="h-full cursor-default border-0 bg-transparent active:cursor-default"
      >
        {/* A quiet dot grid marks this as a pipeline. No spotlight: the strip cannot be panned. */}
        <Flow.Background variant="dots" gap={16} className="size-full text-muted-foreground/30" />
        {detailed ? stages.map((stage, index) => detailedNode(stage, place(index))) : stages.map((stage, index) => <Flow.Node
          key={stage.id}
          id={stage.id}
          position={place(index)}
          draggable={false}
          onPress={onStagePress && pressable.includes(stage.id) ? () => onStagePress(stage.id) : undefined}
          selected={stage.id === active || stage.status === "running" || (onStagePress && pressable.includes(stage.id) && stage.status === "queued")}
          data-stage-status={stage.status}
          style={{ width: nodeWidth, height: nodeHeight }}
          className={cn(
            (onStagePress && pressable.includes(stage.id) ? "group cursor-pointer hover:border-primary/50" : "cursor-default active:cursor-default") + " flex flex-col justify-center gap-2 px-2.5 transition-[opacity,box-shadow,border-color] duration-300",
            (stage.status === "pending" || stage.status === "skipped") && stage.id !== active && "opacity-60",
            (stage.status === "failed" || stage.status === "cancelled" || deadlineState(stage) === "over") && "border-destructive/50",
            stage.status === "running" && "border-primary/50 shadow-md motion-safe:animate-pulse"
          )}
        >
          <div className="flex min-w-0 items-center gap-2.5">
          <StageIcon status={stage.status} deadline={deadlineState(stage)} />
          <div className="min-w-0">
            <Flow.NodeTitle className="whitespace-nowrap text-sm">{stage.title}</Flow.NodeTitle>
            <Flow.NodeDescription className="truncate text-xs">{stage.action && onStagePress ? <span className="font-medium text-primary">{stage.action}</span> : onStagePress && stage.status === "failed" && pressable.includes(stage.id) ? <span className="font-medium text-destructive">Click to view error</span> : onStagePress && pressable.includes(stage.id) ? <>
              <span className="group-hover:hidden group-focus-visible:hidden">{stageCaption(stage, now)}</span>
              <span className="hidden font-medium text-primary group-hover:inline group-focus-visible:inline">{stage.id === "approval" && stage.status === "queued" ? "Click to approve" : "Click for details"}</span>
            </> : stageCaption(stage, now)}</Flow.NodeDescription>
          </div>
          </div>
          {extras[stage.id] && <div className="flex min-w-0 items-center pl-[42px]">{extras[stage.id]}</div>}
        </Flow.Node>)}
        {stages.slice(1).map((stage, index) => <Flow.Edge
          key={stage.id}
          from={stages[index].id}
          to={stage.id}
          variant="smoothstep"
          gap={10}
          arrow
          // In a column the branch sits between these two, so the main line goes round it on the left.
          fromSide={wide ? "right" : shownBranch && index === branchFrom ? "left" : "bottom"}
          toSide={wide ? "left" : shownBranch && index === branchFrom ? "left" : "top"}
          {...(stage.expiresAt ? { color: deadlineState(stage) === "over" ? "destructive" as const : "info" as const, animated: deadlineState(stage) !== "over", dashed: true } : edgeFor(stages[index], stage))}
        />)}
        {shownBranch && <>
          {detailedNode(shownBranch.stage, branchPlace, { badge: shownBranch.badge, content: shownBranch.content, optional: true })}
          {/* Dashed and quiet unless the step ran: the main path above never waits for it. */}
          <Flow.Edge
            from={stages[branchFrom].id}
            to={shownBranch.stage.id}
            variant="smoothstep"
            gap={10}
            arrow
            dashed
            fromSide="bottom"
            toSide={wide ? "left" : "top"}
            fromOffset={wide ? 0.3 : 0.5}
            label={shownBranch.label ?? "Optional"}
            color={shownBranch.stage.status === "failed" ? "destructive" : shownBranch.stage.status === "complete" ? "success" : undefined}
          />
          <Flow.Edge
            from={shownBranch.stage.id}
            to={stages[branchFrom + 1].id}
            variant="smoothstep"
            gap={10}
            arrow
            dashed
            fromSide={wide ? "right" : "bottom"}
            toSide={wide ? "bottom" : "top"}
            toOffset={wide ? 0.7 : 0.5}
            color={shownBranch.stage.status === "failed" ? "destructive" : shownBranch.stage.status === "complete" ? "success" : undefined}
          />
        </>}
      </Flow>
    </div>
    <ol aria-label={label} className="sr-only">
      {stages.map((stage) => <li key={stage.id}>
        {stage.title}: {stage.expiresAt ? stageCaption(stage, now) : stage.badge?.label ?? statusLabels[stage.status]}
        {stage.time ? `, ${new Date(stage.time).toLocaleTimeString()}` : ""}
        {stage.details.map((detail) => `, ${detail.label} ${detail.value}`).join("")}
      </li>)}
      {shownBranch && <li>{shownBranch.stage.title} ({shownBranch.label ?? "optional"}): {shownBranch.badge.label}, {stageCaption(shownBranch.stage, now)}</li>}
    </ol>
  </div>
}
