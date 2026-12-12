"use client"

import { useEffect, useState } from "react"
import { RowActions, type ActionItem } from "@/components/action-menu"
import { AppDialog, DialogCancel, DialogFooter } from "@/components/app-dialog"
import type { RollbackRequest } from "@/components/application/operation-bar"
import { Alert } from "@/components/panelui/alert"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Combobox } from "@/components/panelui/combobox"
import { ChangeComparison } from "@/components/change-comparison"
import { DeploymentSheet } from "@/components/application/deployment-sheet"
import { Pagination } from "@/components/panelui/pagination"
import { Table } from "@/components/panelui/table"
import { Section } from "@/components/section"
import { SectionLoading } from "@/components/section-loading"
import { EmptyState, FormField, StatusBadge } from "@/components/ui-kit"
import { api, errorMessage } from "@/lib/api"
import { ago, runDuration } from "@/lib/relative-time"
import { rolloutOutcome } from "@/lib/rollout-verification"
import type { Application, Deployment, Operation, PlanRecord, WorkspaceMember } from "@/lib/types"

const pageSize = 10

function startedBy(deployment: Deployment, members: WorkspaceMember[]) {
  if (deployment.trigger) return `${deployment.trigger.provider} push`
  const member = deployment.actorId ? members.find((item) => item.id === deployment.actorId) : undefined
  return member ? member.displayName || member.email : deployment.actorName || (deployment.actorId ? "Workspace member" : "Auto-sync")
}

function ChangeCounts({ deployment }: { deployment: Deployment }) {
  const parts = [
    deployment.creates > 0 && <span key="c" className="text-success-foreground dark:text-success">+{deployment.creates}</span>,
    deployment.updates > 0 && <span key="u" className="text-warning-foreground dark:text-warning">~{deployment.updates}</span>,
    deployment.deletes > 0 && <span key="d" className="text-destructive">−{deployment.deletes}</span>,
  ].filter(Boolean)
  const label = `${deployment.creates} created, ${deployment.updates} updated, ${deployment.deletes} deleted`
  return parts.length ? <span className="inline-flex gap-2 font-mono text-xs tabular-nums" aria-label={label} title={label}>{parts}</span> : <span className="text-xs text-muted-foreground">No changes</span>
}

/**
 * Rollout history: every finished sync and rollback with the revision it deployed,
 * newest first, and a rollback to each successful deployment. The row the cluster
 * currently runs is marked, so "what is live and how do I get back" is one table.
 */
export function RolloutHistory({ application, operations, plans, members, canDeploy, canApprove, busy, hasPendingOperation, pendingAction, onRetry, onCreateRollbackPlan, onViewPlan }: {
  application: Application
  /** Live operations; a change refetches the history. */
  operations: Operation[]
  plans: PlanRecord[]
  members: WorkspaceMember[]
  canDeploy: boolean
  canApprove: boolean
  busy: boolean
  hasPendingOperation: boolean
  pendingAction: string
  onRetry: (operationId: string) => void
  onCreateRollbackPlan: (target: RollbackRequest) => Promise<boolean>
  onViewPlan: (planId: string) => void
}) {
  const [page, setPage] = useState(0)
  const [retry, setRetry] = useState(0)
  const [history, setHistory] = useState<{ key: string; page: number; items: Deployment[]; total: number } | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [rollingBack, setRollingBack] = useState<string | null>(null)
  const [revisionOpen, setRevisionOpen] = useState(false)
  const [revision, setRevision] = useState("")
  const [inspected, setInspected] = useState<Deployment | null>(null)
  // Refetch when a run finishes, not on every poll.
  const finished = operations.filter((operation) => operation.type !== "resource_action" && !["queued", "running"].includes(operation.status)).slice(0, 3).map((operation) => `${operation.id}:${operation.status}`).join(",")
  const key = JSON.stringify([application.id, page, finished, retry])
  useEffect(() => {
    const controller = new AbortController()
    api<{ items: Deployment[]; total: number }>(`/api/v1/applications/${encodeURIComponent(application.id)}/deployments?limit=${pageSize}&offset=${page * pageSize}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) { setHistory({ key, page, items: result.items, total: result.total }); setError(null) } })
      .catch((cause) => { if (!controller.signal.aborted) setError(cause) })
    return () => controller.abort()
  }, [application.id, page, key])
  // Polling keeps the rows on screen; only a new page shows the loading state.
  const loading = !error && history?.page !== page
  const blocked = busy || hasPendingOperation
  // The newest successful run is what the cluster runs now, unless a later failed run changed part of it.
  const currentId = page === 0 ? history?.items.find((item) => item.status === "succeeded")?.operationId : undefined
  const latestFailedSync = history?.items[0]?.status === "failed" && history.items[0].type === "sync" && page === 0 ? history.items[0].operationId : undefined
  const suggestions = [...new Set([application.revision, ...(history?.items.map((item) => item.revision ?? "") ?? []), ...plans.map((plan) => plan.plan.revision)].filter(Boolean))].slice(0, 20)

  /** What a run offers, shared by its history row and its detail sheet. */
  function controls(item: Deployment) {
    const current = item.operationId === currentId
    return {
      current,
      rollbackTarget: item.status === "succeeded" && !current ? item.rollbackTargetId : undefined,
      restore: item.status === "failed" ? item.checkpointId : undefined,
      canRetry: canDeploy && !application.decommissioning && item.operationId === latestFailedSync,
      label: `${item.type === "rollback" ? "rollback" : "deployment"} of ${item.revision?.slice(0, 7) ?? "unknown revision"} from ${new Date(item.startedAt).toLocaleString()}`,
    }
  }

  function sheetActions(item: Deployment) {
    const { rollbackTarget, restore, canRetry } = controls(item)
    const close = () => setInspected(null)
    const buttons = [
      canApprove && restore && <Button key="restore" variant="outline" disabled={blocked} loading={rollingBack === item.operationId} onClick={() => void rollback(item.operationId, { kind: "pre_operation", id: restore }).then((ok) => { if (ok) close() })}>Restore state before this run</Button>,
      canRetry && <Button key="retry" disabled={blocked} loading={pendingAction === "retry-reconciliation"} onClick={() => { onRetry(item.operationId); close() }}>Retry</Button>,
      canApprove && rollbackTarget && <Button key="rollback" disabled={blocked} loading={rollingBack === item.operationId} onClick={() => void rollback(item.operationId, { kind: "successful_sync", id: rollbackTarget }).then((ok) => { if (ok) close() })}>Roll back to this deployment</Button>,
    ].filter(Boolean)
    return buttons.length ? <>{buttons}</> : undefined
  }

  async function rollback(id: string, target: RollbackRequest) {
    setRollingBack(id)
    try { return await onCreateRollbackPlan(target) } finally { setRollingBack(null) }
  }

  return <Section surface title="Rollout history" description="Each finished deployment with the revision it rolled out and whether it became healthy; select a revision to see its resources and diff. Rolling back creates a plan to review; nothing changes until it is applied."
    action={canApprove && <Button size="sm" variant="outline" disabled={blocked} onClick={() => setRevisionOpen(true)}>Roll back to revision…</Button>}>
    {error ? <Alert tone="destructive" variant="inline" role="alert"><Alert.Icon /><Alert.Title>Rollout history could not be loaded</Alert.Title><Alert.Description>{errorMessage(error)}</Alert.Description><Alert.Actions><Button variant="outline" size="sm" onClick={() => { setError(null); setRetry((value) => value + 1) }}>Retry</Button></Alert.Actions></Alert>
      : loading ? <SectionLoading label="Loading rollout history" />
        : history?.items.length ? <Table aria-label="Rollout history">
          <Table.Header><Table.Row>
            <Table.Head>Revision</Table.Head><Table.Head>Result</Table.Head><Table.Head>Changes</Table.Head><Table.Head>Started by</Table.Head><Table.Head>Deployed</Table.Head><Table.Head>Duration</Table.Head><Table.Head><span className="sr-only">Actions</span></Table.Head>
          </Table.Row></Table.Header>
          <Table.Body>{history.items.map((item, index) => {
            const { current, rollbackTarget, restore, canRetry, label } = controls(item)
            // The same revision applied again: the cluster had drifted from Git and was corrected.
            const previous = history.items[index + 1]
            const reapplied = item.type === "sync" && previous?.status === "succeeded" && Boolean(item.revision) && previous.revision === item.revision
            const more: ActionItem[] = [
              { label: "Show deployed resources", onSelect: () => setInspected(item) },
              ...(item.planId && plans.some((plan) => plan.id === item.planId) ? [{ label: "View plan", onSelect: () => onViewPlan(item.planId!) }] : []),
              ...(canApprove && restore ? [{ label: "Restore state before this run", disabled: blocked, onSelect: () => void rollback(item.operationId, { kind: "pre_operation", id: restore }) }] : []),
            ]
            return <Table.Row key={item.operationId}>
              <Table.Cell className="min-w-44 whitespace-normal">
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="link" size="sm" className="h-auto p-0 font-mono text-sm font-medium" title={`${item.revision ?? ""} · show what this run deployed`} aria-label={`Show what the ${label} deployed`} onClick={() => setInspected(item)}>{item.revision ? item.revision.slice(0, 7) : "–"}</Button>
                  {current && <Badge variant="info" size="sm">Current</Badge>}
                  {reapplied && <Badge variant="outline" size="sm" title="Same revision as the deployment before it: the cluster had drifted from Git and was corrected">Drift corrected</Badge>}
                  {item.type === "rollback" && <Badge variant="secondary" size="sm">Rollback{item.rollbackRevision ? ` to ${item.rollbackRevision.slice(0, 7)}` : ""}</Badge>}
                </div>
                {item.status !== "succeeded" && item.message && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.message}{item.failedResources > 0 ? ` · ${item.failedResources} resource${item.failedResources === 1 ? "" : "s"} failed` : ""}</p>}
              </Table.Cell>
              <Table.Cell>{(() => { const outcome = rolloutOutcome(item); return <span title={outcome.detail || undefined}><StatusBadge status={outcome.label} tone={outcome.tone} /></span> })()}</Table.Cell>
              <Table.Cell><ChangeCounts deployment={item} /></Table.Cell>
              <Table.Cell className="max-w-48 truncate text-sm">{startedBy(item, members)}</Table.Cell>
              <Table.Cell className="whitespace-nowrap text-xs text-muted-foreground"><time dateTime={item.finishedAt ?? item.startedAt} title={new Date(item.finishedAt ?? item.startedAt).toLocaleString()}>{ago(item.finishedAt ?? item.startedAt)}</time></Table.Cell>
              <Table.Cell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">{runDuration(item.startedAt, item.finishedAt) ?? "–"}</Table.Cell>
              <Table.Cell className="text-right">
                <div className="flex items-center justify-end gap-1">
                  {canRetry && <Button size="sm" variant="outline" disabled={blocked} loading={pendingAction === "retry-reconciliation"} onClick={() => onRetry(item.operationId)}>Retry</Button>}
                  {canApprove && rollbackTarget && <Button size="sm" variant="outline" aria-label={`Roll back to ${label}`} disabled={blocked || (rollingBack !== null && rollingBack !== item.operationId)} loading={rollingBack === item.operationId} onClick={() => void rollback(item.operationId, { kind: "successful_sync", id: rollbackTarget })}>Rollback</Button>}
                  {more.length > 0 && <RowActions label={label} items={more} />}
                </div>
              </Table.Cell>
            </Table.Row>
          })}</Table.Body>
        </Table> : <EmptyState title="No deployments yet" description="Each finished sync or rollback appears here with its revision, so you can see what is live and roll back to an earlier deployment." />}
    {history && history.total > pageSize && <Pagination aria-label="Rollout history pagination" count={Math.ceil(history.total / pageSize)} page={page + 1} onPageChange={(next) => setPage(next - 1)}>
      <Pagination.Status page={page + 1} pageSize={pageSize} total={history.total} />
    </Pagination>}
    <DeploymentSheet applicationId={application.id} deployment={inspected} startedBy={inspected ? startedBy(inspected, members) : ""} actions={inspected ? sheetActions(inspected) : undefined} onOpenChange={(open) => { if (!open) setInspected(null) }} />
    <AppDialog open={revisionOpen} onOpenChange={setRevisionOpen} busy={pendingAction === "rollback-plan"} title="Roll back to a Git revision">
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={async (event) => { event.preventDefault(); if (!revision.trim()) return; if (await rollback("custom", { kind: "git_revision", revision: revision.trim() })) { setRevision(""); setRevisionOpen(false) } }}>
        <ChangeComparison before="Last synced" after="Rollback target" rows={[{
          label: application.name,
          from: <code className="text-xs">{application.lastSyncedRevision || history?.items.find(item => item.operationId === currentId)?.revision || "Unknown"}</code>,
          to: <code className="text-xs">{revision.trim() || "Choose a revision"}</code>,
        }]} />
        <FormField hint="Review the diff first. An owner must approve the plan before you can apply it." label="Git revision" htmlFor="rollout-git-revision">
          <Combobox id="rollout-git-revision" accessibilityLabel="Git revision" value={revision} onValueChange={(value) => setRevision(value ?? "")} inputValue={revision} onInputValueChange={setRevision} allowCustomValue placeholder="branch, tag, or commit SHA" disabled={!canApprove || blocked} emptyMessage="Any branch, tag or commit SHA is accepted">
            {suggestions.map((value) => <Combobox.Item key={value} value={value} label={value} />)}
          </Combobox>
        </FormField>
        <DialogFooter><DialogCancel disabled={pendingAction === "rollback-plan"} /><Button type="submit" loading={rollingBack === "custom"} disabled={!canApprove || blocked || !revision.trim()}>Review rollback</Button></DialogFooter>
      </form>
    </AppDialog>
  </Section>
}
