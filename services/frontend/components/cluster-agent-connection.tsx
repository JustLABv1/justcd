"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { Copy01Icon, Delete02Icon, Tick02Icon, ViewIcon, ViewOffIcon } from "@hugeicons/core-free-icons"
import { Disclosure } from "@/components/ui/collapsible"
import { AppDialog } from "@/components/app-dialog"
import { ActionMenu } from "@/components/action-menu"
import { Badge } from "@/components/panelui/badge"
import { ConfirmDisclosure } from "@/components/confirm-disclosure"
import { Button } from "@/components/panelui/button"
import { Input } from "@/components/panelui/input"
import { FormField } from "@/components/ui-kit"
import { ErrorDetailsButton } from "@/components/error-details"
import { api, apiDelete, apiPost, errorMessage } from "@/lib/api"
import type { Cluster, Workspace } from "@/lib/types"
import { useToast } from "@/components/toast-provider"

type Status = { mode: "direct" | "agent"; online?: boolean; environments?: { namespace: string; applicationId?: string; status: { phase: string; shared: boolean; managed: boolean; failedPhase?: string; reason?: string; resources?: string[] } }[]; agent?: { defaultProfile: string; clusterProfile: string; clusterUid: string; version: string; revoked: boolean; lastSeenAt?: string; profiles: { name: string; namespaces: string[]; clusterScope: boolean; deploymentCredentials?: { lifetimeSeconds: number; audience?: string; provisioning?: { platform?: string; deploymentClusterRole: string; deleteNamespaces: boolean } } }[] } }

/** Pass `open`/`onOpenChange` to control the dialog from a menu item; the built-in trigger button is then hidden. */
export function ClusterAgentConnection({ cluster, workspace, canManage, onModeChange, open: controlledOpen, onOpenChange }: { cluster: Cluster; workspace: Workspace; canManage: boolean; onModeChange: (mode: "direct" | "agent") => void; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [localOpen, setLocalOpen] = useState(false)
  const controlled = controlledOpen !== undefined
  const open = controlled ? controlledOpen : localOpen
  const setOpen = (next: boolean) => { if (!controlled) setLocalOpen(next); onOpenChange?.(next) }
  const [status, setStatus] = useState<Status | null>(null)
  const [defaultProfile, setDefaultProfile] = useState("default")
  const [clusterProfile, setClusterProfile] = useState("")
  const [token, setToken] = useState("")
  const [expiresAt, setExpiresAt] = useState("")
  const [error, setError] = useState<unknown>(null)
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [copied, setCopied] = useState(false)
  const managedProfile = status?.agent?.profiles.find((profile) => profile.name === defaultProfile)?.deploymentCredentials
  const endpoint = `/api/v1/clusters/${encodeURIComponent(cluster.id)}/agent`
  const refresh = useCallback(async () => {
    const next = await api<Status>(`${endpoint}?workspaceId=${encodeURIComponent(workspace.id)}`)
    return next
  }, [endpoint, workspace.id])
  useEffect(() => {
    if (!open) return
    let active = true
    refresh().then((next) => { if (active) { setStatus(next); setDefaultProfile(next.agent?.defaultProfile ?? "default"); setClusterProfile(next.agent?.clusterProfile ?? "") } }).catch((cause) => active && setError(cause))
    const interval = setInterval(() => void refresh().then((next) => active && setStatus(next)).catch((cause) => active && setError(cause)), 10000)
    return () => { active = false; clearInterval(interval) }
  }, [open, refresh])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  async function copyToken() {
    try { await navigator.clipboard.writeText(token); setCopied(true); toast.success("Enrollment token copied.") } catch (cause) { setError(cause) }
  }
  async function enroll() {
    setBusy(true); setError(null)
    try {
      const result = await apiPost<{ enrollmentToken: string; expiresAt: string }>(`${endpoint}/enrollment`, { defaultProfile, clusterProfile: managedProfile ? "" : clusterProfile })
      setToken(result.enrollmentToken); setExpiresAt(result.expiresAt); onModeChange("agent"); setStatus(await refresh())
      toast.success("Enrollment token created.")
    } catch (cause) { setError(cause) }
    finally { setBusy(false) }
  }
  async function revoke(direct = false) {
    await apiDelete(`${endpoint}${direct ? "?mode=direct" : ""}`)
    setToken(""); setShowToken(false); onModeChange(direct ? "direct" : "agent"); setStatus(await refresh())
    toast.success(direct ? "Switched to a direct API connection." : "Agent connection revoked.")
  }
  return <>
    {!controlled && <Button size="sm" type="button" variant="outline" onClick={() => { setError(null); setOpen(true) }}>{cluster.connectionMode === "agent" ? "Agent connection" : "Set up agent connection"}</Button>}
    <AppDialog variant="info" open={open} onOpenChange={(next) => { setOpen(next); if (!next) { setToken(""); setShowToken(false); setCopied(false); setError(null) } }} busy={busy} title={`Agent connection · ${cluster.name}`}>
      <div className="space-y-5">
        {error != null && <div role="alert" className="flex items-start justify-between gap-3 text-sm text-destructive"><span>{errorMessage(error)}</span><ErrorDetailsButton error={error} /></div>}
        {status && <div role="status" className="space-y-2 rounded-xl border p-3 text-sm [overflow-wrap:anywhere]"><div className="flex flex-wrap items-center gap-2"><p className="font-medium">{status.mode === "direct" ? "Direct API connection" : "Agent connection"}</p>{status.mode === "agent" && <Badge size="sm"  variant={status.agent?.revoked ? "destructive" : status.online ? "success" : "warning"}>{status.agent?.revoked ? "Revoked" : status.online ? "Online" : "Offline · waiting for connection"}</Badge>}</div>{status.agent?.lastSeenAt && <p className="mt-1 text-sm text-muted-foreground">Last seen {new Date(status.agent.lastSeenAt).toLocaleString()} · v{status.agent.version}</p>}
          {status.mode === "agent" && !status.online && <p>{status.agent?.revoked ? "A new enrollment is required." : "Check the agent pod and its HTTPS connection to JustCD."}</p>}
          {status.mode === "direct" && <p className="text-muted-foreground">An agent connects outbound over HTTPS using local Kubernetes credentials.</p>}
        </div>}
        {!status && !error && <p role="status">Checking connection…</p>}
        {canManage && status && !token && <Disclosure key={status.mode} defaultOpen={status.mode === "direct" || !!status.agent?.revoked} summary={status.mode === "direct" ? "Set up an agent" : "Enroll a replacement agent"}>
          <div className="space-y-3">
          <h3 className="text-sm font-medium">1. Choose access profiles</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="Namespace access profile" htmlFor={`agent-default-${cluster.id}`} hint="Must match a locally configured profile."><Input id={`agent-default-${cluster.id}`} value={defaultProfile} onChange={(event) => setDefaultProfile(event.target.value)} maxLength={64} /></FormField>
            <FormField label="Cluster-scope profile (optional)" htmlFor={`agent-cluster-${cluster.id}`} hint={managedProfile ? "Provisioning uses the local lifecycle. Cluster-scope workload access is disabled." : "Needed to create preview namespaces or manage cluster resources."}><Input id={`agent-cluster-${cluster.id}`} disabled={!!managedProfile} value={clusterProfile} onChange={(event) => setClusterProfile(event.target.value)} maxLength={64} /></FormField>
          </div>
          <ConfirmDisclosure trigger={status?.mode === "agent" ? "Create new enrollment token" : "Enable agent connection"} title={status.mode === "agent" ? "Replace agent identity?" : "Enable agent connection?"} description="This switches Kubernetes requests to the agent and invalidates existing plans. A new token revokes the previous agent identity. Deployments will wait until the agent is connected." confirmLabel="Create enrollment token" triggerVariant="default" confirmVariant="default" disabled={busy || !defaultProfile} onConfirm={enroll} />
          </div>
        </Disclosure>}
        {token && <div className="space-y-3">
          <h3 className="text-sm font-medium">2. Save the enrollment token before closing</h3>
          <FormField label="One-use enrollment token" htmlFor={`agent-token-${cluster.id}`} hint={`Expires ${new Date(expiresAt).toLocaleTimeString()}. Copy it now; it disappears when this dialog closes.`}>
            <div className="flex items-center gap-2">
              <Input id={`agent-token-${cluster.id}`} type={showToken ? "text" : "password"} value={token} readOnly autoComplete="off" className="font-mono" />
              <Button type="button" size="icon" variant="outline" aria-pressed={showToken} aria-label={showToken ? "Hide enrollment token" : "Show enrollment token"} onClick={() => setShowToken((value) => !value)}><HugeiconsIcon icon={showToken ? ViewOffIcon : ViewIcon} strokeWidth={1.8} aria-hidden="true" /></Button>
              <Button type="button" variant="outline" onClick={() => void copyToken()}><HugeiconsIcon icon={copied ? Tick02Icon : Copy01Icon} strokeWidth={1.8} aria-hidden="true" />{copied ? "Copied" : "Copy"}</Button>
            </div>
            <span role="status" aria-live="polite" className="sr-only">{copied ? "Enrollment token copied to clipboard" : ""}</span>
          </FormField>
          <h3 className="text-sm font-medium">3. Install the agent</h3>
          <p className="text-sm">Create a Secret with key <code>enrollmentToken</code>, then install <code>charts/justcd-agent</code> with your HTTPS JustCD URL and that Secret’s name.</p>
          <dl className="text-sm"><dt className="text-muted-foreground">Local profile workspace ID</dt><dd className="break-all font-mono">{workspace.id}</dd></dl>
          <p className="text-sm text-muted-foreground">Set the profile’s namespaces locally. The agent enforces this allowlist and Kubernetes RBAC. Keep the identity volume when restarting or upgrading.</p>
        </div>}
        {(status?.agent?.clusterUid || !!status?.agent?.profiles.length) && <Disclosure summary="Cluster identity and access profiles">
          {status.agent?.clusterUid && <p className="break-all text-xs text-muted-foreground">Cluster UID · {status.agent.clusterUid}</p>}
        {!!status?.agent?.profiles.length && <div className="space-y-3"><h3 className="text-sm font-medium">Reported local profiles</h3>{status.agent.profiles.map((profile) => <div key={profile.name} className="space-y-1 break-words text-sm text-muted-foreground"><p><span className="font-medium text-foreground">{profile.name}</span> · {profile.clusterScope ? "Cluster scope" : profile.namespaces.join(", ") || "No namespaces"}</p>{profile.deploymentCredentials ? <><p>Short-lived namespace credentials · justcd-deployer · requested lifetime {profile.deploymentCredentials.lifetimeSeconds} seconds</p><p>Provisioning: {profile.deploymentCredentials.provisioning ? `automatic (${profile.deploymentCredentials.provisioning.platform || "kubernetes"}) · deployment role ${profile.deploymentCredentials.provisioning.deploymentClusterRole}` : "administrator-prepared namespaces and deployment RBAC"}. Namespace deletion: {profile.deploymentCredentials.provisioning?.deleteNamespaces ? "exclusively owned namespaces after application cleanup" : "disabled"}. Tokens remain inside the agent.</p><p>Audience: {profile.deploymentCredentials.audience || "Kubernetes API default"}. Run namespace verification to check credential availability and deployment access.</p></> : <p>Credentials: local service account or configured token file.</p>}</div>)}<p className="text-xs text-muted-foreground">Policy is configured by the cluster operator. Re-enroll after changing local profiles to update this report.</p></div>}
        </Disclosure>}
        {!!status?.environments?.length && <div className="space-y-3"><h3 className="text-sm font-medium">Namespace environments</h3>{status.environments.map((environment) => <div key={environment.namespace} className="space-y-1 text-sm"><p className="flex flex-wrap items-center gap-2"><span className="break-all font-medium">{environment.namespace}</span><Badge size="sm" variant={environment.status.phase === "failed" ? "destructive" : environment.status.phase === "ready" ? "success" : "warning"}>{environment.status.phase}</Badge></p><p className="text-muted-foreground">{environment.status.shared ? "Shared namespace · preserved on deletion" : environment.status.managed ? "Managed namespace with recorded ownership" : "Administrator-prepared namespace"}</p>{environment.status.failedPhase && <p>Phase requiring attention: {environment.status.failedPhase}</p>}{environment.status.reason && <p className="break-words text-muted-foreground">{environment.status.reason}</p>}{!!environment.status.resources?.length && <p className="text-muted-foreground">Created resources: {environment.status.resources.join(", ")}</p>}{environment.applicationId && <><p className="text-muted-foreground">Refresh the application plan to retry provisioning. Retry application deletion to complete pending cleanup.</p><Button variant="outline" size="sm" nativeButton={false} render={<Link href={`/applications/${encodeURIComponent(environment.applicationId)}`} />}>View application</Button></>}</div>)}</div>}
        {canManage && status?.mode === "agent" && <div className="flex flex-wrap items-center justify-end gap-2 pt-4">
          <ConfirmDisclosure trigger="Use direct connection" title="Switch to direct API access" description="Revoke the agent and use this connection’s Kubernetes API endpoint and stored credentials. Existing plans must be refreshed." confirmLabel="Use direct connection" triggerVariant="secondary" confirmVariant="default" disabled={busy} onConfirm={() => revoke(true)} />
          <ActionMenu label="More actions" items={[{ label: "Revoke agent", icon: Delete02Icon, destructive: true, disabled: busy, confirm: { title: `Revoke agent for ${cluster.name}?`, description: "Block new tasks for this agent. In-flight requests may finish. Agent connection stays enabled and deployments will fail until you enroll again.", confirmLabel: "Revoke agent", onConfirm: () => revoke() } }]} />
        </div>}
      </div>
    </AppDialog>
  </>
}
