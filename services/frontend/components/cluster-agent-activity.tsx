"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { FormSelect } from "@/components/form-select"
import { Card } from "@/components/panelui/card"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { AppDialog } from "@/components/app-dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { DataGridList, type GridColumn } from "@/components/data-grid-table"
import { LoadErrorNotice } from "@/components/settings/shared"
import { api } from "@/lib/api"
import type { Cluster } from "@/lib/types"

type Activity = {
  id: string
  profile: string
  namespace: string
  method: string
  resource: string
  state: "queued" | "running" | "succeeded" | "failed" | "expired" | "unknown"
  httpStatus?: number
  errorCode?: string
  operationId?: string
  applicationId?: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  deadline: string
}
type AgentStatus = {
  mode: "agent" | "direct"
  online?: boolean
  agent?: {
    version: string
    revoked: boolean
    clusterUid: string
    lastSeenAt?: string
    profiles: { name: string; namespaces: string[]; clusterScope: boolean }[]
  }
  summary?: {
    queued: number
    running: number
    lastSuccessAt?: string
    lastFailureAt?: string
  }
  activity?: Activity[]
}
const when = (value?: string) =>
  value ? new Date(value).toLocaleString() : "—"
const stateLabel = (state: Activity["state"]) =>
  state === "unknown"
    ? "Unknown outcome"
    : state[0].toUpperCase() + state.slice(1)
function duration(task: Activity) {
  if (!task.startedAt) return "—"
  return `${Math.max(0, Math.round(((task.finishedAt ? Date.parse(task.finishedAt) : Date.now()) - Date.parse(task.startedAt)) / 1000))}s`
}
const errors: Record<string, string> = {
  "cluster.agent_scope_denied": "The local agent profile denied this request.",
  "cluster.agent_unknown_outcome":
    "Execution could not be confirmed. Refresh the plan and inspect live state before retrying.",
  "cluster.agent_task_expired": "The task expired before execution.",
  "cluster.agent_request_failed":
    "The agent could not complete the Kubernetes request.",
  "kubernetes.access_denied":
    "Kubernetes authentication or RBAC denied the request.",
  "kubernetes.request_failed": "Kubernetes returned an unsuccessful response.",
}

export function ClusterAgentActivity({
  cluster,
  workspaceId,
}: {
  cluster: Cluster
  workspaceId: string
}) {
  const [status, setStatus] = useState<AgentStatus | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [open, setOpen] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const next = await api<AgentStatus>(
          `/api/v1/clusters/${encodeURIComponent(cluster.id)}/agent?workspaceId=${encodeURIComponent(workspaceId)}`
        )
        if (active) {
          setStatus(next)
          setError(null)
        }
      } catch (cause) {
        if (active) setError(cause)
      }
      if (active) {
        setLoading(false)
        timer = setTimeout(() => void poll(), 10000)
      }
    }
    void poll()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [cluster.id, workspaceId, refreshKey])
  const [filter, setFilter] = useState("all")
  const tasks = status?.activity ?? []
  const counts = (state: Activity["state"]) => tasks.filter(task => task.state === state).length
  const failed = counts("failed")
  const unknown = counts("unknown")
  const expired = counts("expired")
  const problemCount = failed + unknown + expired
  const visible = tasks.filter(task => filter === "all" || (filter === "issues"
    ? ["failed", "expired", "unknown"].includes(task.state)
    : task.state === filter))
  const activityColumns: GridColumn<Activity>[] = [
    {
      id: "time",
      title: "Started / duration",
      cell: (task) => (
        <div>
          <p>{when(task.startedAt ?? task.createdAt)}</p>
          <p className="text-xs text-muted-foreground">{duration(task)}</p>
        </div>
      ),
    },
    {
      id: "action",
      title: "Kubernetes action",
      cell: (task) => (
        <div>
          <p>
            {task.method} {task.resource}
          </p>
          <p className="text-xs text-muted-foreground">
            {task.namespace || "Cluster scope / discovery"} · {task.profile}
          </p>
        </div>
      ),
    },
    {
      id: "state",
      title: "Result",
      cell: (task) => (
        <div className="space-y-1">
          <Badge
            variant={
              task.state === "succeeded"
                ? "success"
                : ["failed", "unknown", "expired"].includes(task.state)
                  ? "destructive"
                  : "warning"
            }
          >
            {stateLabel(task.state)}
          </Badge>
          {task.httpStatus ? (
            <p className="text-xs">HTTP {task.httpStatus}</p>
          ) : null}
          {task.errorCode && (
            <p className="text-xs break-words text-destructive">
              {errors[task.errorCode] ?? "Request failed."}
              <span className="mt-1 block font-mono">{task.errorCode}</span>
            </p>
          )}
        </div>
      ),
    },
    {
      id: "operation",
      title: "Deployment",
      cell: (task) =>
        task.applicationId ? (
          <Button
            size="sm"
            variant="outline"
            nativeButton={false}
            render={
              <Link
                href={`/applications/${encodeURIComponent(task.applicationId)}?tab=activity`}
              />
            }
          >
            Deployment activity
          </Button>
        ) : (
          "—"
        ),
    },
  ]
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <div className="min-w-0 space-y-1 text-xs text-muted-foreground">
          {loading ? (
            <Skeleton className="h-5 w-48" />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Badge

                variant={
                  error || status?.agent?.revoked
                    ? "destructive"
                    : status?.online
                      ? "success"
                      : "warning"
                }
              >
                {error
                  ? "Agent status unavailable"
                  : status?.agent?.revoked
                    ? "Agent revoked"
                    : status?.online
                      ? "Agent online"
                      : "Agent offline"}
              </Badge>
              {status?.agent?.version && <span>v{status.agent.version}</span>}
              {status?.summary && (
                <span>
                  {status.summary.running} running · {status.summary.queued}{" "}
                  queued
                </span>
              )}
            </div>
          )}
          <p>Last heartbeat: {when(status?.agent?.lastSeenAt)}</p>
          {!!status?.agent?.profiles.length && (
            <p>
              {status.agent.profiles
                .map(
                  (p) =>
                    `${p.name}: ${p.clusterScope ? "cluster scope" : p.namespaces.join(", ") || "no namespaces"}`
                )
                .join(" · ")}
            </p>
          )}
          {status?.summary?.lastFailureAt && (
            <p>Last request failure: {when(status.summary.lastFailureAt)}</p>
          )}
        </div>
        <Button size="sm" variant="outline" onClick={() => { setFilter("all"); setOpen(true) }}>
          Agent activity<span className="sr-only"> for {cluster.name}</span>
        </Button>
      </div>
      <AppDialog
        variant="info"
        size="xl"
        open={open}
        onOpenChange={setOpen}
        title={`Agent activity · ${cluster.name}`}
        description="Last 7 days · Up to 100 recent workspace tasks"
      >
        {error ? (
          <LoadErrorNotice inline
            error={error}
            title="Could not load agent activity"
            onRetry={() => setRefreshKey((key) => key + 1)}
          />
        ) : (
          <div className="space-y-4">
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Badge variant={failed ? "destructive" : "outline"}>{failed} failed</Badge>
                <Badge variant={unknown ? "warning" : "outline"}>{unknown} unknown</Badge>
                <Badge variant={expired ? "warning" : "outline"}>{expired} expired</Badge>
              </div>
              {unknown > 0 && <p className="text-sm text-warning-foreground dark:text-warning">Check live cluster state before retrying tasks with an unknown outcome.</p>}
              <FormSelect ariaLabel="Filter by task outcome" value={filter} onValueChange={setFilter} items={[
                { value: "all", label: `All tasks (${tasks.length})` },
                { value: "issues", label: `Needs attention (${problemCount})` },
                ...["failed", "unknown", "expired", "running", "queued", "succeeded"].map(value => ({ value, label: stateLabel(value as Activity["state"]) })),
              ]} />
            </div>
            <dl className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-muted-foreground">
                  Last successful request
                </dt>
                <dd>{when(status?.summary?.lastSuccessAt)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Last failed request</dt>
                <dd>{when(status?.summary?.lastFailureAt)}</dd>
              </div>
            </dl>
            <div className="hidden sm:block">
              <DataGridList
                key={filter} rows={visible}
                columns={activityColumns}
                emptyTitle={tasks.length ? "No matching tasks" : "No recent activity"}
                emptyDescription={tasks.length ? "Choose another outcome." : "Tasks appear here when JustCD requests Kubernetes discovery, tests, or deployment work."}
              />
            </div>
            <Card size="sm" className="sm:hidden"><ul className="divide-y">
              {visible.map((task) => (
                <li key={task.id} className="space-y-3 p-3 text-sm">
                  <div className="space-y-1">
                    <p className="font-medium">
                      {task.method} {task.resource}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {task.namespace || "Cluster scope / discovery"} ·{" "}
                      {task.profile}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {when(task.startedAt ?? task.createdAt)} ·{" "}
                      {duration(task)}
                    </p>
                  </div>
                  {activityColumns[2].cell(task)}
                  {task.applicationId && activityColumns[3].cell(task)}
                </li>
              ))}
              {!visible.length && (
                <li className="p-4 text-sm text-muted-foreground">
                  {tasks.length ? "No matching tasks. Choose another outcome." : "No recent activity."}
                </li>
              )}
            </ul></Card>
          </div>
        )}
      </AppDialog>
    </>
  )
}
