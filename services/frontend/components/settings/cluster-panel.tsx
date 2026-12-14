"use client"

import { useEffect, useState, type ReactNode } from "react"
import Link from "next/link"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/panelui/tabs"
import { HugeiconsIcon } from "@hugeicons/react"
import { PlusSignIcon } from "@hugeicons/core-free-icons"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { AppDialog, DialogCancel, DialogFooter } from "@/components/app-dialog"
import { FormSelect } from "@/components/form-select"
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible"
import { Input } from "@/components/panelui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/panelui/textarea"
import { RowActions, type ActionItem } from "@/components/action-menu"
import { LinkedApps, useConnections } from "@/components/connections/summary"
import { ClusterAgentActivity } from "@/components/cluster-agent-activity"
import { ClusterAgentConnection } from "@/components/cluster-agent-connection"
import { ConnectionRow, FormField, CheckboxField } from "@/components/ui-kit"
import { WorkspaceIcon } from "@/components/workspace-ui"
import { useToast } from "@/components/toast-provider"
import { api, apiPost } from "@/lib/api"
import type {
  Cluster,
  Credential,
  KubernetesPermissionReport,
  KubernetesPermissionTest,
  ListResponse,
  User,
  Workspace,
} from "@/lib/types"
import {
  deleteItem,
  FieldError,
  FieldsSkeleton,
  InventoryPanel,
  LoadErrorNotice,
  monoTextareaClass,
  SectionEmpty,
  statusLabel,
  statusVariant,
  useSaving,
  type ActionRunner,
} from "@/components/settings/shared"

type WorkspaceCredentialResponse = { credentialId: string | null }

function workspaceCredentialUrl(clusterId: string, workspaceId: string) {
  return `/api/v1/clusters/${encodeURIComponent(clusterId)}/workspace-credential?workspaceId=${encodeURIComponent(workspaceId)}`
}

function intRangeError(value: string, min: number, max: number) {
  const number = Number(value)
  return value.trim() !== "" && Number.isInteger(number) && number >= min && number <= max ? "" : `Enter a whole number from ${min} to ${max}.`
}

function isHttpUrl(value: string) {
  try {
    const url = new URL(value.trim())
    return url.protocol === "https:" || url.protocol === "http:"
  } catch {
    return false
  }
}

export function ClusterPanel({
  user,
  workspace,
  clusters,
  globalCredentials,
  workspaceCredentials,
  busy,
  action,
  activeClusterId,
  onManageNamespaces,
  renderNamespaceAccess,
  onUpdated,
  onDeleted,
}: {
  user: User | null
  workspace: Workspace
  clusters: Cluster[]
  globalCredentials: Credential[]
  workspaceCredentials: Credential[]
  busy: boolean
  action: ActionRunner
  activeClusterId: string
  onManageNamespaces: (clusterId: string) => void
  renderNamespaceAccess: (cluster: Cluster) => ReactNode
  onUpdated: (value: Cluster) => void
  onDeleted: (id: string) => void
}) {
  const toast = useToast()
  const { data, refresh } = useConnections()
  const [clusterQuery, setClusterQuery] = useState("")
  const visibleClusters = clusters.filter(cluster => `${cluster.name} ${cluster.apiServer} ${data?.clusters[cluster.id]?.bindings.map(b => b.namespace).join(" ") ?? ""} ${cluster.connectionMode === "agent" ? "agent" : "direct"}`.toLowerCase().includes(clusterQuery.toLowerCase()))
  const isOwner = workspace.role === "owner"
  const [credentialCluster, setCredentialCluster] = useState<Cluster | null>(null)
  const [editing, setEditing] = useState<Cluster | null>(null)
  const [testingClusterId, setTestingClusterId] = useState("")
  const [testFailed, setTestFailed] = useState<Record<string, boolean>>({})
  const [latestTests, setLatestTests] = useState<Record<string, KubernetesPermissionTest>>({})
  const [credentialByCluster, setCredentialByCluster] = useState<Record<string, string | null>>({})
  const [statusLoaded, setStatusLoaded] = useState(false)
  const [statusError, setStatusError] = useState<unknown | null>(null)
  const [statusTick, setStatusTick] = useState(0)
  const [agentClusterId, setAgentClusterId] = useState<string | null>(null)
  const [pausing, setPausing] = useState<Cluster | null>(null)
  const agentCluster = clusters.find((item) => item.id === agentClusterId) ?? null

  useEffect(() => {
    let active = true
    Promise.all(clusters.map(async (cluster) => {
      const [testResult, credentialResult] = await Promise.all([
        api<ListResponse<KubernetesPermissionTest>>(`/api/v1/clusters/${encodeURIComponent(cluster.id)}/tests?workspaceId=${encodeURIComponent(workspace.id)}`),
        api<WorkspaceCredentialResponse>(workspaceCredentialUrl(cluster.id, workspace.id)),
      ])
      const latest = [...testResult.items].sort((left, right) => right.checkedAt.localeCompare(left.checkedAt))[0]
      return [cluster.id, latest, credentialResult.credentialId] as const
    }))
      .then((results) => {
        if (!active) return
        setLatestTests(Object.fromEntries(results.flatMap(([id, latest]) => latest ? [[id, latest]] : [])))
        setCredentialByCluster(Object.fromEntries(results.map((result) => [result[0], result[2]])))
        setStatusLoaded(true)
      })
      .catch((cause) => { if (active) setStatusError(cause) })
    return () => { active = false }
  }, [clusters, workspace, statusTick])

  function retryStatus() {
    setStatusError(null)
    setStatusLoaded(false)
    setStatusTick((tick) => tick + 1)
  }

  async function test(cluster: Cluster) {
    setTestingClusterId(cluster.id)
    try {
      const ok = await action(
        () => apiPost<KubernetesPermissionReport>(`/api/v1/clusters/${encodeURIComponent(cluster.id)}/test`, { workspaceId: workspace.id }),
        (result) => {
          const missing = result.checks.filter((check) => check.status === "missing").length
          return result.status === "passed"
            ? `${cluster.name}: all Kubernetes permissions passed in ${result.namespace}.`
            : result.status === "partial"
              ? { kind: "warning" as const, message: `${cluster.name}: ${missing} Kubernetes permission${missing === 1 ? "" : "s"} missing in ${result.namespace}.` }
              : { kind: "error" as const, message: `${cluster.name}: ${result.failure?.message ?? "Kubernetes permission test failed."}` }
        },
        (result) => setLatestTests((current) => ({ ...current, [cluster.id]: { workspaceId: workspace.id, clusterId: cluster.id, namespace: result.namespace, report: result, checkedAt: result.checkedAt } })),
        `Testing ${cluster.name}…`
      )
      refresh()
      setTestFailed((current) => ({ ...current, [cluster.id]: !ok }))
    } finally {
      setTestingClusterId("")
    }
  }

  async function resume(cluster: Cluster) {
    await action(
      () => apiPost<Cluster>(`/api/v1/clusters/${encodeURIComponent(cluster.id)}/resume`, {}),
      `Deployments to ${cluster.name} resumed. Waiting syncs continue.`,
      (updated) => onUpdated({ ...cluster, ...updated, syncPausedAt: undefined, syncPausedByName: undefined, syncPauseReason: undefined }),
    )
  }

  return (
    <div className="space-y-6">
      {statusError != null && <LoadErrorNotice error={statusError} title="Could not load test results and default credentials" onRetry={retryStatus} />}
      <InventoryPanel
        title="Connected clusters"
        description="Expand a cluster to manage the namespaces this workspace can deploy to."
        count={clusters.length}
        toolbar={<Input aria-label="Search clusters" placeholder="Search clusters or connection type…" value={clusterQuery} onChange={event => setClusterQuery(event.target.value)} className="max-w-sm" />}
      >
        {visibleClusters.length ? (
          <ul className="space-y-3">
            {visibleClusters.map((cluster) => {
              const record = latestTests[cluster.id]
              const info = data?.clusters[cluster.id]
              const problems = (info?.checks ?? info?.bindings)?.filter(b => b.result && b.result !== "passed").length
              const apps = data?.apps.filter(app => app.clusterId === cluster.id)
              const credentialId = credentialByCluster[cluster.id]
              const canEdit = isOwner && (cluster.workspaceId === workspace.id || (!cluster.workspaceId && !!user?.isAdmin))
              const canDelete = !cluster.shared && (cluster.workspaceId === workspace.id ? isOwner : !cluster.workspaceId && !!user?.isAdmin)
              const items: ActionItem[] = [
                {
                  label: cluster.connectionMode === "agent" ? "Agent connection" : "Set up agent connection",
                  onSelect: () => setAgentClusterId(cluster.id),
                },
                ...(cluster.connectionMode !== "agent" && isOwner
                  ? [{ label: "Default credential", onSelect: () => setCredentialCluster(cluster), disabled: busy }]
                  : []),
                ...(canEdit ? [{ label: "Edit", onSelect: () => setEditing(cluster), disabled: busy }] : []),
                ...(canEdit
                  ? [cluster.syncPausedAt
                      ? { label: "Resume deployments", separatorBefore: true, onSelect: () => void resume(cluster), disabled: busy }
                      : { label: "Pause deployments", separatorBefore: true, onSelect: () => setPausing(cluster), disabled: busy }]
                  : []),
                ...(canDelete
                  ? [deleteItem({
                      name: cluster.name,
                      description: "This removes the cluster connection and its namespace access from JustCD. Resources in Kubernetes remain. Applications and active shares must be removed first.",
                      confirmLabel: "Delete cluster",
                      endpoint: `/api/v1/clusters/${encodeURIComponent(cluster.id)}`,
                      successMessage: `${cluster.name} deleted.`,
                      onDeleted: () => {
                        if (editing?.id === cluster.id) setEditing(null)
                        onDeleted(cluster.id)
                      },
                      toast,
                      disabled: busy,
                    })]
                  : []),
              ]
              return (
                <ConnectionRow
                  key={cluster.id}
                  icon={<WorkspaceIcon name="server" className="size-4" />}
                  title={<span id={`cluster-${cluster.id}`} className="scroll-mt-32">{cluster.name}</span>}
                  subtitle={cluster.connectionMode === "agent" ? "Outbound cluster agent" : cluster.apiServer}
                  badges={
                    <>
                      {cluster.syncPausedAt && <Badge variant="warning">Deployments paused</Badge>}
                      {cluster.shared
                        ? <Badge variant="info" >Shared by {cluster.ownerWorkspaceName ?? "another workspace"}</Badge>
                        : <Badge variant="outline" >{cluster.workspaceId ? "Private to this workspace" : "Instance-owned"}</Badge>}
                      {credentialId
                        ? <Badge variant="outline" className="max-w-full text-left"><span className="min-w-0 whitespace-normal break-words">Default credential: {workspaceCredentials.find((item) => item.id === credentialId)?.name ?? "configured"}</span></Badge>
                        : cluster.connectionMode === "agent"
                          ? <Badge variant="outline" >Agent local credentials</Badge>
                          : cluster.shared
                            ? <Badge variant="warning" >Credential needed</Badge>
                            : cluster.defaultCredentialId
                              ? <Badge variant="outline" >Instance default credential</Badge>
                              : statusLoaded && <Badge variant="warning" >No default credential</Badge>}
                      {testFailed[cluster.id]
                        ? <Badge variant="destructive" >Test could not run</Badge>
                        : record && <Badge variant={statusVariant(record.report.status)} >{record.namespace} · {statusLabel(record.report.status)}</Badge>}
                    </>
                  }
                  meta={
                    testFailed[cluster.id]
                      ? "The last test could not run. See the error message for details."
                      : record
                        ? `Last tested ${new Date(record.checkedAt).toLocaleString()} in ${record.namespace}`
                        : statusError != null
                          ? "Test history unavailable."
                          : statusLoaded
                            ? "Not tested yet"
                            : <Skeleton className="h-4 w-40" />
                  }
                  actions={
                    <RowActions
                      label={cluster.name}
                      primary={
                        <div className="flex flex-col gap-2 sm:flex-row">
                        <Button
                          size="sm"
                          variant="outline"
                          type="button"
                          aria-label={`Test ${cluster.name}`}
                          loading={testingClusterId === cluster.id}
                          loadingText="Testing…"
                          disabled={busy}
                          onClick={() => void test(cluster)}
                        >
                          Test access
                        </Button>
                        </div>
                      }
                      items={items}
                    />
                  }
                >
                  {cluster.syncPausedAt && <p className="mb-2 text-sm text-muted-foreground">
                    Paused{cluster.syncPausedByName ? ` by ${cluster.syncPausedByName}` : ""} on {new Date(cluster.syncPausedAt).toLocaleString()}{cluster.syncPauseReason ? `: ${cluster.syncPauseReason.replace(/[.!?]?$/, (end) => end || ".")}` : "."} Syncs to this cluster wait until it is resumed.
                  </p>}
                  {info && <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span>{info.bindings.length} {info.bindings.length === 1 ? "namespace" : "namespaces"}</span>
                    <span>{info.checks?.length ?? info.bindings.filter(b => b.result).length} tested</span>
                    {!!problems && <Badge variant="warning">{problems} {problems === 1 ? "needs" : "need"} review</Badge>}
                    <LinkedApps apps={apps} />
                  </div>}
                  {cluster.connectionMode === "agent" && <ClusterAgentActivity key={`${workspace.id}:${cluster.id}`} cluster={cluster} workspaceId={workspace.id} />}
                  <Collapsible open={activeClusterId === cluster.id} onOpenChange={(open) => onManageNamespaces(open ? cluster.id : "")} className="mt-4 border-t pt-3">
                    <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" />} aria-label={`Manage namespace access for ${cluster.name}`} className="w-full justify-between" disabled={busy}>
                      Namespace access
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      {activeClusterId === cluster.id && <div className="pt-4">{renderNamespaceAccess(cluster)}</div>}
                    </CollapsibleContent>
                  </Collapsible>
                </ConnectionRow>
              )
            })}
          </ul>
        ) : (
          <SectionEmpty
            title={clusters.length ? "No matching clusters" : "No clusters connected yet"}
            description={clusters.length ? "Try another cluster name or connection type." : "Connect a cluster, or ask another workspace owner to share one. Credentials stay private to each workspace."}
            action={clusters.length > 0 && clusterQuery ? <Button type="button" size="sm" variant="outline" onClick={() => setClusterQuery("")}>Clear search</Button> : !clusters.length && isOwner ? (
              <Button nativeButton={false} render={<Link href={`/workspaces/${workspace.id}/clusters/new`} />}>
                <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} aria-hidden="true" />
                Connect cluster
              </Button>
            ) : undefined}
            hint={clusters.length ? undefined : "Ask a workspace owner to connect a cluster."}
          />
        )}
      </InventoryPanel>
      {credentialCluster && (
        <DefaultCredentialDialog
          cluster={credentialCluster}
          workspace={workspace}
          workspaceCredentials={workspaceCredentials}
          action={action}
          onClose={() => setCredentialCluster(null)}
          onSaved={(credentialId) => { refresh(); setCredentialByCluster((current) => ({ ...current, [credentialCluster.id]: credentialId })) }}
        />
      )}
      {editing && (
        <EditClusterDialog
          cluster={editing}
          workspace={workspace}
          user={user}
          globalCredentials={globalCredentials}
          workspaceCredentials={workspaceCredentials}
          action={action}
          onClose={() => setEditing(null)}
          onSaved={(cluster, credentialId) => {
            refresh()
            onUpdated(cluster)
            setCredentialByCluster((current) => ({ ...current, [cluster.id]: credentialId }))
          }}
        />
      )}
      {pausing && (
        <PauseClusterDialog
          cluster={pausing}
          action={action}
          onClose={() => setPausing(null)}
          onPaused={(cluster) => onUpdated({ ...pausing, ...cluster })}
        />
      )}
      {agentCluster && (
        <ClusterAgentConnection
          open
          onOpenChange={(next) => { if (!next) setAgentClusterId(null) }}
          cluster={agentCluster}
          workspace={workspace}
          canManage={isOwner && (agentCluster.workspaceId === workspace.id || (!agentCluster.workspaceId && !!user?.isAdmin))}
          onModeChange={(mode) => onUpdated({ ...agentCluster, connectionMode: mode })}
        />
      )}
    </div>
  )
}

/** Loads the workspace default credential id for a cluster, with retry. */
function useWorkspaceCredential(clusterId: string, workspaceId: string) {
  const [credentialId, setCredentialId] = useState("")
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<unknown | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let active = true
    api<WorkspaceCredentialResponse>(workspaceCredentialUrl(clusterId, workspaceId))
      .then((result) => {
        if (!active) return
        setCredentialId(result.credentialId ?? "")
        setLoaded(true)
      })
      .catch((cause) => { if (active) setError(cause) })
    return () => { active = false }
  }, [clusterId, workspaceId, tick])
  function retry() {
    setError(null)
    setTick((value) => value + 1)
  }
  return { credentialId, setCredentialId, loaded, error, retry }
}

function DefaultCredentialDialog({ cluster, workspace, workspaceCredentials, action, onClose, onSaved }: {
  cluster: Cluster
  workspace: Workspace
  workspaceCredentials: Credential[]
  action: ActionRunner
  onClose: () => void
  onSaved: (credentialId: string | null) => void
}) {
  const { saving, track } = useSaving()
  const { credentialId, setCredentialId, loaded, error, retry } = useWorkspaceCredential(cluster.id, workspace.id)
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const ok = await track(action(
      () => api<WorkspaceCredentialResponse>(`/api/v1/clusters/${encodeURIComponent(cluster.id)}/workspace-credential`, {
        method: "PUT",
        body: JSON.stringify({ workspaceId: workspace.id, credentialId: credentialId || null }),
      }),
      "Default credential saved.",
      (result) => onSaved(result.credentialId)
    ))
    if (ok) onClose()
  }
  return (
    <AppDialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      busy={saving}
      size="md"
      title="Default credential"
      description={`Used for all namespace access on ${cluster.name} unless a namespace has its own credential. Its Kubernetes RBAC decides which namespaces it can reach. Private to this workspace.`}
    >
      <form className="space-y-5" onSubmit={submit}>
        {error != null
          ? <LoadErrorNotice inline error={error} title="Could not load the current default credential" onRetry={retry} />
          : !loaded
            ? <FieldsSkeleton label="Loading default credential" />
            : (
              <FormField label="Default credential" htmlFor="workspace-cluster-credential">
                <FormSelect
                  id="workspace-cluster-credential"
                  value={credentialId}
                  onValueChange={setCredentialId}
                  emptyOption={cluster.shared || cluster.workspaceId ? "No default credential" : "Use instance default credential"}
                  items={workspaceCredentials.map((credential) => ({ value: credential.id, label: credential.name }))}
                />
              </FormField>
            )}
        <DialogFooter>
          <DialogCancel disabled={saving} />
          <Button type="submit" loading={saving} loadingText="Saving…" disabled={!loaded || workspace.role !== "owner"}>Save changes</Button>
        </DialogFooter>
      </form>
    </AppDialog>
  )
}

function PauseClusterDialog({ cluster, action, onClose, onPaused }: {
  cluster: Cluster
  action: ActionRunner
  onClose: () => void
  onPaused: (cluster: Cluster) => void
}) {
  const { saving, track } = useSaving()
  const [reason, setReason] = useState("")
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const ok = await track(action(
      () => apiPost<Cluster>(`/api/v1/clusters/${encodeURIComponent(cluster.id)}/pause`, { reason: reason.trim() }),
      `Deployments to ${cluster.name} paused.`,
      onPaused,
    ))
    if (ok) onClose()
  }
  return (
    <AppDialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      busy={saving}
      size="md"
      title={`Pause deployments to ${cluster.name}`}
      description="Automatic syncs stop for every application on this cluster, in every workspace that uses it. New and queued syncs wait until you resume, including emergency overrides. Running syncs finish. Each application's own settings stay unchanged."
    >
      <form className="space-y-5" onSubmit={submit}>
        <FormField label="Reason" htmlFor="cluster-pause-reason" hint="Optional. Shown on the cluster and in the audit log.">
          <Textarea id="cluster-pause-reason" value={reason} maxLength={1000} placeholder="Node pool upgrade, incident, maintenance…" onChange={(event) => setReason(event.target.value)} />
        </FormField>
        <DialogFooter>
          <DialogCancel disabled={saving} />
          <Button type="submit" loading={saving} loadingText="Pausing…">Pause deployments</Button>
        </DialogFooter>
      </form>
    </AppDialog>
  )
}

type TabId = "general" | "auth" | "limits"

function EditClusterDialog({ cluster, workspace, user, globalCredentials, workspaceCredentials, action, onClose, onSaved }: {
  cluster: Cluster
  workspace: Workspace
  user: User | null
  globalCredentials: Credential[]
  workspaceCredentials: Credential[]
  action: ActionRunner
  onClose: () => void
  onSaved: (cluster: Cluster, credentialId: string | null) => void
}) {
  const { saving, track } = useSaving()
  const credential = useWorkspaceCredential(cluster.id, workspace.id)
  const [tab, setTab] = useState<TabId>("general")
  const [attempted, setAttempted] = useState(false)
  const [name, setName] = useState(cluster.name)
  const [apiServer, setApiServer] = useState(cluster.apiServer)
  const [caDataBase64, setCaDataBase64] = useState("")
  const [insecure, setInsecure] = useState(cluster.insecureSkipVerify)
  const [defaultCredentialId, setDefaultCredentialId] = useState(cluster.defaultCredentialId ?? "")
  const [clusterScopeCredentialId, setClusterScopeCredentialId] = useState(cluster.clusterScopeCredentialId ?? "")
  const [maxConcurrent, setMaxConcurrent] = useState(String(cluster.maxConcurrentOperations || 2))
  const [perMinute, setPerMinute] = useState(String(cluster.operationsPerMinute || 30))

  const nameError = name.trim() ? "" : "Enter a cluster name."
  const apiError = !apiServer.trim() ? "Enter the Kubernetes API URL." : isHttpUrl(apiServer) ? "" : "Enter a valid URL, for example https://api.example.com:6443."
  const maxError = intRangeError(maxConcurrent, 1, 20)
  const rateError = intRangeError(perMinute, 1, 1000)
  const generalInvalid = Boolean(nameError || apiError)
  const limitsInvalid = Boolean(maxError || rateError)
  const showInstanceCredentials = !cluster.workspaceId && !!user?.isAdmin && globalCredentials.length > 0

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (generalInvalid || limitsInvalid) {
      setAttempted(true)
      setTab(generalInvalid ? "general" : "limits")
      return
    }
    const ok = await track(action(
      async () => {
        const updated = await api<Cluster>(`/api/v1/clusters/${encodeURIComponent(cluster.id)}`, {
          method: "PUT",
          body: JSON.stringify({
            name,
            apiServer,
            ...(caDataBase64 ? { caDataBase64 } : {}),
            insecureSkipVerify: insecure,
            defaultCredentialId: defaultCredentialId || null,
            clusterScopeCredentialId: clusterScopeCredentialId || null,
            maxConcurrentOperations: Number(maxConcurrent),
            operationsPerMinute: Number(perMinute),
          }),
        })
        const authentication = await api<WorkspaceCredentialResponse>(`/api/v1/clusters/${encodeURIComponent(cluster.id)}/workspace-credential`, {
          method: "PUT",
          body: JSON.stringify({ workspaceId: workspace.id, credentialId: credential.credentialId || null }),
        })
        return { updated, credentialId: authentication.credentialId }
      },
      "Cluster updated. The CA certificate was kept unless you replaced it.",
      (result) => onSaved(result.updated, result.credentialId)
    ))
    if (ok) onClose()
  }

  const errorDot = (visible: boolean) => visible && <span role="img" aria-label="Contains errors" className="size-1.5 rounded-full bg-destructive" />
  return (
    <AppDialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      busy={saving}
      title={`Edit cluster · ${cluster.name}`}
      description="Update the endpoint, authentication and rate limits for this cluster connection."
    >
      <form className="space-y-5" onSubmit={submit} noValidate>
        {credential.error != null && <LoadErrorNotice inline error={credential.error} title="Could not load the default credential" onRetry={credential.retry} />}
        <Tabs value={tab} onValueChange={(value) => setTab(value as TabId)}>
          <TabsList aria-label="Cluster settings">
            <TabsTrigger value="general">General{errorDot(attempted && generalInvalid)}</TabsTrigger>
            <TabsTrigger value="auth">Authentication & TLS</TabsTrigger>
            <TabsTrigger value="limits">Limits{errorDot(attempted && limitsInvalid)}</TabsTrigger>
          </TabsList>
          <TabsContent value="general" className="space-y-5 outline-none sm:min-h-72">
            <FormField label="Cluster name" htmlFor="cluster-name">
              <Input id="cluster-name" placeholder="prod-eu-1" value={name} onChange={(event) => setName(event.target.value)} aria-invalid={attempted && !!nameError} aria-describedby={attempted && nameError ? "cluster-name-error" : undefined} />
              {attempted && <FieldError id="cluster-name-error">{nameError}</FieldError>}
            </FormField>
            <FormField label="Kubernetes API URL" htmlFor="cluster-api">
              <Input id="cluster-api" type="url" placeholder="https://api.example.com:6443" value={apiServer} onChange={(event) => setApiServer(event.target.value)} aria-invalid={attempted && !!apiError} aria-describedby={attempted && apiError ? "cluster-api-error" : undefined} />
              {attempted && <FieldError id="cluster-api-error">{apiError}</FieldError>}
            </FormField>
          </TabsContent>
          <TabsContent value="auth" className="space-y-5 outline-none sm:min-h-72">
            <FormField label="CA certificate (base64)" htmlFor="cluster-ca" hint="Leave blank to keep the current CA certificate.">
              <Textarea id="cluster-ca" className={monoTextareaClass} value={caDataBase64} onChange={(event) => setCaDataBase64(event.target.value)} />
            </FormField>
            <FormField label="Default credential for this workspace" htmlFor="edit-workspace-credential" hint="Used for all namespace access without its own credential. A cluster-wide ServiceAccount token can be selected here.">
              {credential.loaded
                ? <FormSelect id="edit-workspace-credential" value={credential.credentialId} onValueChange={credential.setCredentialId} emptyOption="No default credential" items={workspaceCredentials.map((item) => ({ value: item.id, label: item.name }))} />
                : credential.error != null ? <p className="text-sm text-muted-foreground">Unavailable until the default credential loads.</p> : <FieldsSkeleton label="Loading default credential" />}
            </FormField>
            {showInstanceCredentials && (
              <div className="space-y-3">
                <div>
                  <h3 className="text-sm font-semibold">Instance credentials</h3>
                  <p className="mt-0.5 text-sm text-muted-foreground">Optional. These apply to every workspace; workspace credentials stay private to each workspace.</p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <FormField label="Instance default credential" htmlFor="cluster-default">
                    <FormSelect id="cluster-default" value={defaultCredentialId} onValueChange={setDefaultCredentialId} emptyOption="None" items={globalCredentials.map((item) => ({ value: item.id, label: item.name }))} />
                  </FormField>
                  <FormField label="Cluster-scope credential" htmlFor="cluster-scope" hint="Only used for optional cluster-wide permission checks.">
                    <FormSelect id="cluster-scope" value={clusterScopeCredentialId} onValueChange={setClusterScopeCredentialId} emptyOption="Disabled (recommended)" items={globalCredentials.map((item) => ({ value: item.id, label: item.name }))} />
                  </FormField>
                </div>
              </div>
            )}
            <CheckboxField
              id="cluster-insecure"
              tone="warning"
              checked={insecure}
              onCheckedChange={setInsecure}
              label="Skip TLS certificate verification"
              description="Unsafe: JustCD will not check the cluster's identity, so traffic could be intercepted. Use only for temporary development clusters."
            />
          </TabsContent>
          <TabsContent value="limits" className="space-y-5 outline-none sm:min-h-72">
            <p className="text-sm text-muted-foreground">Limits protect the cluster from too many simultaneous changes from JustCD.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Max concurrent operations" htmlFor="cluster-max-concurrent" hint="Simultaneous operations against this cluster (1–20).">
                <Input id="cluster-max-concurrent" type="number" min={1} max={20} value={maxConcurrent} onChange={(event) => setMaxConcurrent(event.target.value)} aria-invalid={!!maxError} aria-describedby={maxError ? "cluster-max-concurrent-error" : undefined} />
                <FieldError id="cluster-max-concurrent-error">{maxError}</FieldError>
              </FormField>
              <FormField label="Operations per minute" htmlFor="cluster-operations-per-minute" hint="Operation starts are spaced to stay under this rate (1–1000).">
                <Input id="cluster-operations-per-minute" type="number" min={1} max={1000} value={perMinute} onChange={(event) => setPerMinute(event.target.value)} aria-invalid={!!rateError} aria-describedby={rateError ? "cluster-operations-per-minute-error" : undefined} />
                <FieldError id="cluster-operations-per-minute-error">{rateError}</FieldError>
              </FormField>
            </div>
          </TabsContent>
        </Tabs>
        <DialogFooter>
          <DialogCancel disabled={saving} />
          <Button type="submit" loading={saving} loadingText="Saving…" disabled={!credential.loaded}>Save changes</Button>
        </DialogFooter>
      </form>
    </AppDialog>
  )
}
