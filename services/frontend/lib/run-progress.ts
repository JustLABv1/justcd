import type { BackgroundTask, Identity, Operation, PlanRecord } from "./types"

export function scheduleHold(operation?: Operation | null) {
  if (operation?.status !== "queued" || !operation.scheduleDeferred || operation.scheduleOverrideReason) return null
  const frozen = operation.waitingReasons?.some(reason => reason.includes("deployment freeze"))
  const next = operation.nextAllowedAt
  return {
    reason: frozen ? "Deployment freeze" : "Outside maintenance window",
    timing: next ? `Earliest ${new Date(next).toLocaleString(undefined, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    })}` : "No start time available",
  }
}

/** A generated plan stops needing a review notice once its sync is queued. */
export function planTaskHasOperation(
  task: BackgroundTask,
  operations: readonly Operation[]
) {
  if (task.kind !== "plan" || task.status !== "succeeded") return false
  const result = task.result
  if (
    !result ||
    typeof result !== "object" ||
    !("id" in result) ||
    typeof result.id !== "string"
  )
    return false
  return operations.some(
    (operation) =>
      operation.applicationId === task.applicationId &&
      operation.planId === result.id &&
      operation.type !== "resource_action"
  )
}

export type StageStatus =
  | "pending"
  | "queued"
  | "running"
  | "complete"
  | "failed"
  | "cancelled"
  | "skipped"
export type RunStage = {
  id: string
  title: string
  status: StageStatus
  time?: string
  /** A deadline instead of a step: drawn as a live countdown that runs out. */
  expiresAt?: string
  /** A deadline the stage carries beside its own state, such as the plan's expiry. */
  deadline?: string
  /** Replaces the status text under the title. */
  caption?: string
  /** A call to action shown in place of the caption, in the accent colour. */
  action?: string
  /** Replaces the badge a detailed node derives from its status, such as a stale plan's. */
  badge?: { label: string; color: "primary" | "info" | "success" | "warning" | "destructive" | "muted" }
  /** Draws the node with this role's border, so a stage that holds things up stands out. */
  tone?: "warning" | "destructive"
  details: { label: string; value: string }[]
}
export type RunProgress = {
  current: number
  stages: RunStage[]
  summary: string
}

type StageDefinition = Omit<RunStage, "status">

function stagesWithStatus(
  stages: StageDefinition[],
  current: number,
  status: StageStatus
): RunStage[] {
  return stages.map((stage, index) => ({
    ...stage,
    status:
      index + 1 < current
        ? "complete"
        : index + 1 === current
          ? status
          : status === "failed" || status === "cancelled"
            ? "skipped"
            : "pending",
  }))
}

export function planRunProgress(task: BackgroundTask): RunProgress {
  const done = task.status === "succeeded"
  const current = done
    ? 4
    : task.status === "queued" || (task.status === "failed" && !task.startedAt)
      ? 1
      : 2
  const plan = task.result as PlanRecord | undefined
  const changes = Array.isArray(plan?.plan?.changes)
    ? plan.plan.changes.length
    : undefined
  const stages = stagesWithStatus(
      [
        {
          id: "queued",
          title: "Queued",
          time: task.createdAt,
          details: [{ label: "Work", value: "Plan generation" }],
        },
        {
          id: "generating",
          title: "Generate plan",
          time: task.startedAt,
          details: [{ label: "Scope", value: "Git and cluster state" }],
        },
        {
          id: "ready",
          title: "Ready for review",
          time: done ? task.finishedAt : undefined,
          details:
            changes !== undefined
              ? [{ label: "Changes", value: String(changes) }]
              : [],
        },
      ],
      current,
      task.status === "failed"
        ? "failed"
        : task.status === "queued"
          ? "queued"
          : "running"
    )
  return {
    current,
    stages,
    summary: done
      ? "Plan generation complete. Review the changes before applying."
      : task.status === "failed"
        ? "Plan generation stopped. Review the error details before retrying."
        : task.status === "queued"
          ? "Waiting for a plan worker."
          : "Calculating changes from Git and the current cluster state.",
  }
}

const resourceKey = (identity: Identity) =>
  JSON.stringify([
    identity.clusterId ?? "",
    identity.apiVersion,
    identity.kind,
    identity.namespace,
    identity.name,
  ])

export function syncRunProgress(
  operation: Operation,
  plan?: PlanRecord
): RunProgress {
  // Only the operation's own reviewed plan can describe its resource phases.
  const changes =
    plan && plan.id === operation.planId ? plan.plan.changes : undefined
  const completed = new Set(
    operation.progress?.completed?.map(resourceKey) ?? []
  )
  const results = operation.progress?.resources
  const resourceCounts = (deleting: boolean) => {
    if (results?.length) {
      const resources = results.filter(
        (resource) => (resource.action === "delete") === deleting
      )
      return `${resources.filter((resource) => resource.status === "succeeded").length} / ${resources.length}`
    }
    if (!changes) return `${completed.size} / ${operation.progress?.total ?? 0}`
    const resources = changes.filter(
      (change) => (change.kind === "delete") === deleting
    )
    return `${resources.filter((change) => completed.has(resourceKey(change.identity))).length} / ${resources.length}`
  }
  const phase = operation.progress?.phase
  const includeDeletes =
    phase === "deleting" ||
    Boolean(
      results?.some((resource) => resource.action === "delete") ||
      changes?.some((change) => change.kind === "delete")
    )
  const definitions: StageDefinition[] = [
    {
      id: "queued",
      title: "Queued",
      time: operation.startedAt,
      details: [
        {
          label: "Work",
          value: operation.type === "rollback" ? "Rollback" : "Sync",
        },
      ],
    },
    {
      id: "validating",
      title: "Validate",
      details: [{ label: "Checks", value: "Git, cluster, approval" }],
    },
    {
      id: "applying",
      title: includeDeletes || changes ? "Apply" : "Apply resources",
      details: [{ label: "Resources", value: resourceCounts(false) }],
    },
    ...(includeDeletes
      ? [
          {
            id: "deleting",
            title: "Delete",
            details: [{ label: "Resources", value: resourceCounts(true) }],
          },
        ]
      : []),
    {
      id: "complete",
      title: "Complete",
      time: operation.status === "succeeded" ? operation.finishedAt : undefined,
      details: [{ label: "Runtime", value: "Checked separately" }],
    },
  ]
  const done = operation.status === "succeeded"
  const current = done
    ? definitions.length + 1
    : operation.status === "queued"
      ? 1
      : Math.max(1, definitions.findIndex((stage) => stage.id === phase) + 1)
  const status: StageStatus =
    operation.status === "failed"
      ? "failed"
      : operation.status === "cancelled"
        ? "cancelled"
        : operation.status === "queued"
          ? "queued"
          : "running"
  return {
    current,
    stages: stagesWithStatus(definitions, current, status),
    summary:
      operation.status === "queued" &&
      operation.scheduleDeferred &&
      !operation.scheduleOverrideReason
        ? "Sync is queued until the deployment schedule allows it to start. No resource changes have started."
        : done
          ? "Changes applied. Runtime readiness is checked separately."
          : operation.status === "failed" || operation.status === "cancelled"
            ? operation.message || "Sync stopped before completion."
            : phase === "complete"
              ? "Resource changes have finished. Waiting for the sync worker to finalize the operation."
              : phase === "deleting"
                ? "Applying the plan's approved deletions."
                : phase === "applying"
                  ? "Applying the plan's resource changes."
                  : phase === "validating"
                    ? "Rechecking Git, cluster state, and approval before applying."
                    : "Waiting for a sync worker to report progress.",
  }
}

/**
 * Plan lifecycle: generated, valid until, approved, applied, complete. The sync
 * operation's own stages are shown separately while it runs.
 */
export function planLifecycleProgress({
  plan,
  operation,
  required,
  approved,
  expired,
  approvalPending = false,
  canApprove = false,
}: {
  plan: PlanRecord
  operation?: Operation
  required: number
  approved: number
  expired: boolean
  /** An approval is being recorded in the background. */
  approvalPending?: boolean
  /** The viewer may approve and has not yet. */
  canApprove?: boolean
}): RunProgress {
  const applied = plan.status === "applied" || operation?.status === "succeeded"
  const hold = scheduleHold(operation)
  const dead = !hold && !applied && (expired || plan.status !== "current")
  const approvalDone = approved >= required
  const opStatus: StageStatus =
    operation?.status === "running"
      ? "running"
      : operation?.status === "queued"
        ? "queued"
        : operation?.status === "succeeded"
          ? "complete"
          : operation?.status === "failed"
            ? "failed"
            : operation
              ? "cancelled"
              : applied
                ? "complete"
                : dead
                  ? "skipped"
                  : "pending"
  const changes = plan.plan.changes.length
  const stages: RunStage[] = [
    {
      id: "ready",
      title: "Plan",
      status: "complete",
      time: plan.createdAt,
      caption: `${changes} change${changes === 1 ? "" : "s"} · ${new Date(plan.createdAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`,
      // A plan that can no longer be used says so where it stands, not in a separate notice.
      ...(dead ? expired
        ? { badge: { label: "Expired", color: "destructive" as const }, tone: "destructive" as const }
        : { badge: { label: "Stale", color: "warning" as const }, tone: "warning" as const } : {}),
      // The expiry belongs to the plan, not to a step of its own.
      deadline: !hold && !applied && plan.status === "current" ? plan.expiresAt : undefined,
      details: [],
    },
  ]
  if (plan.plan.requiresApproval)
    stages.push({
      id: "approval",
      title: !applied && !approvalDone && !dead && !approvalPending && canApprove ? `Approval ${approved}/${required}` : "Approval",
      action: !applied && !approvalDone && !dead && !approvalPending && canApprove ? "Click to approve" : undefined,
      status: applied || approvalDone ? "complete" : dead ? "skipped" : approvalPending ? "running" : "queued",
      caption: approvalPending && !approvalDone ? "Recording approval…" : applied ? (approvalDone ? `${approved} of ${required} approved` : "Approved") : approvalDone ? `${approved} of ${required} approved` : dead ? "Not reached" : `${approved} of ${required} approved`,
      details: [],
    })
  stages.push(
    {
      id: "apply",
      title: plan.plan.decommission ? "Delete" : "Sync",
      status: opStatus,
      time: operation?.startedAt,
      ...(hold && { tone: "warning" as const, badge: { label: "Queued", color: "warning" as const } }),
      caption:
        opStatus === "running"
          ? operation?.progress?.total ? `${operation.progress.completed?.length ?? 0} / ${operation.progress.total} resources` : "Applying…"
          : opStatus === "queued"
            ? hold?.reason ?? "Waiting to start"
            : opStatus === "failed"
              ? operation?.progress?.cancelRequested ? "Stopped" : "Failed"
              : opStatus === "pending" ? "Applies the changes to the cluster"
              : opStatus === "skipped" ? "Not reached"
              : undefined,
      details: hold ? [{ label: "Schedule", value: hold.timing }] : [],
    },
    {
      id: "complete",
      title: "Complete",
      caption: opStatus === "complete" ? undefined : opStatus === "pending" ? "After the sync finishes" : opStatus === "skipped" ? "Not reached" : undefined,
      status: opStatus === "complete" ? "complete" : opStatus === "failed" || opStatus === "cancelled" ? "skipped" : opStatus === "skipped" ? "skipped" : "pending",
      time: operation?.status === "succeeded" ? operation.finishedAt : undefined,
      details: [],
    }
  )
  return { current: stages.findIndex((stage) => stage.status !== "complete") + 1 || stages.length + 1, stages, summary: "" }
}
