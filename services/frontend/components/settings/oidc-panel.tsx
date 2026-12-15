"use client"

import { useEffect, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Delete02Icon, PlusSignIcon } from "@hugeicons/core-free-icons"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { AppDialog, DialogCancel, DialogFooter } from "@/components/app-dialog"
import { FormSelect } from "@/components/form-select"
import { Input } from "@/components/panelui/input"
import { RowActions } from "@/components/action-menu"
import { ConnectionRow, FormField, CheckboxField } from "@/components/ui-kit"
import { WorkspaceIcon } from "@/components/workspace-ui"
import { useToast } from "@/components/toast-provider"
import { api, apiDelete, apiPost } from "@/lib/api"
import type { ListResponse, OIDCGroupRole, OIDCProvider, Workspace } from "@/lib/types"
import {
  CopyCode,
  deleteItem,
  FieldError,
  InventoryPanel,
  LoadErrorNotice,
  SectionEmpty,
  SectionSkeleton,
  useSaving,
  type ActionRunner,
} from "@/components/settings/shared"

function isHttpUrl(value: string) {
  try {
    const url = new URL(value.trim())
    return url.protocol === "https:" || url.protocol === "http:"
  } catch {
    return false
  }
}

export function OIDCPanel({
  providers,
  workspaces,
  busy,
  action,
  onCreated,
  onDeleted,
}: {
  providers: OIDCProvider[]
  workspaces: Workspace[]
  busy: boolean
  action: ActionRunner
  onCreated: (value: OIDCProvider) => void
  onDeleted: (id: string) => void
}) {
  const toast = useToast()
  const [providerDialog, setProviderDialog] = useState<{ editing: OIDCProvider | null } | null>(null)
  const [groupProviderId, setGroupProviderId] = useState<string | null>(null)
  const addButton = (
    <Button type="button" size="sm" onClick={() => setProviderDialog({ editing: null })}>
      <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} aria-hidden="true" />
      Add OIDC provider
    </Button>
  )
  return (
    <div className="space-y-6">
      <InventoryPanel
        title="Identity providers"
        description="Groups or roles from the identity provider, such as Keycloak realm roles, can grant workspace roles."
        count={providers.length}
        action={addButton}
      >
        {providers.length ? (
          <ul className="space-y-3">
            {providers.map((provider) => (
              <ConnectionRow
                key={provider.id}
                icon={<WorkspaceIcon name="shield" className="size-4" />}
                title={provider.name}
                subtitle={provider.redirectUrl ? `Callback URL: ${provider.redirectUrl}` : undefined}
                badges={<Badge variant={provider.enabled ? "success" : "outline"} >{provider.enabled ? "Enabled" : "Disabled"}</Badge>}
                actions={
                  <RowActions
                    label={provider.name}
                    items={[
                      { label: "Edit", onSelect: () => setProviderDialog({ editing: provider }), disabled: busy },
                      ...(workspaces.length ? [{ label: "Group and role access", onSelect: () => setGroupProviderId(provider.id), disabled: busy }] : []),
                      deleteItem({
                        name: provider.name,
                        description: "Sign-in through this provider will stop. Its identity links, pending logins, group mappings, and granted workspace access will be removed. User accounts and existing sessions remain.",
                        confirmLabel: "Delete provider",
                        endpoint: `/api/v1/admin/oidc-providers/${encodeURIComponent(provider.id)}`,
                        successMessage: `${provider.name} deleted.`,
                        onDeleted: () => onDeleted(provider.id),
                        toast,
                        disabled: busy,
                      }),
                    ]}
                  />
                }
              />
            ))}
          </ul>
        ) : (
          <SectionEmpty
            title="No identity providers yet"
            description="Add a provider to let people sign in with your organization's account."
            action={addButton}
          />
        )}
      </InventoryPanel>
      {providerDialog && (
        <ProviderDialog editing={providerDialog.editing} action={action} onClose={() => setProviderDialog(null)} onSaved={onCreated} />
      )}
      {groupProviderId && (
        <GroupAccessDialog providers={providers} workspaces={workspaces} initialProviderId={groupProviderId} action={action} onClose={() => setGroupProviderId(null)} />
      )}
    </div>
  )
}

function ProviderDialog({ editing, action, onClose, onSaved }: {
  editing: OIDCProvider | null
  action: ActionRunner
  onClose: () => void
  onSaved: (value: OIDCProvider) => void
}) {
  const { saving, track } = useSaving()
  const [name, setName] = useState(editing?.name ?? "")
  const [issuer, setIssuer] = useState(editing?.issuer ?? "")
  const [clientId, setClientId] = useState(editing?.clientId ?? "")
  const [clientSecret, setClientSecret] = useState("")
  const [groupsClaim, setGroupsClaim] = useState(editing?.groupsClaim ?? "groups")
  const [enabled, setEnabled] = useState(editing?.enabled ?? true)
  const [attempted, setAttempted] = useState(false)
  const errors = {
    name: name.trim() ? "" : "Enter a display name.",
    issuer: !issuer.trim() ? "Enter the issuer URL." : isHttpUrl(issuer) ? "" : "Enter a valid URL, for example https://id.example.com.",
    clientId: clientId.trim() ? "" : "Enter the client ID.",
    clientSecret: editing || clientSecret ? "" : "Enter the client secret.",
  }
  const invalid = Object.values(errors).some(Boolean)
  const field = (key: keyof typeof errors) => ({
    "aria-invalid": attempted && !!errors[key],
    "aria-describedby": attempted && errors[key] ? `oidc-${key}-error` : undefined,
  })
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (invalid) {
      setAttempted(true)
      const first = (Object.keys(errors) as (keyof typeof errors)[]).find((key) => errors[key])
      const fieldIds = { name: "oidc-name", issuer: "oidc-issuer", clientId: "oidc-client", clientSecret: "oidc-secret" }
      if (first) document.getElementById(fieldIds[first])?.focus()
      return
    }
    const values = { name, issuer, clientId, clientSecret, groupsClaim, enabled }
    const ok = await track(action(
      () => editing
        ? api<OIDCProvider>(`/api/v1/admin/oidc-providers/${encodeURIComponent(editing.id)}`, { method: "PUT", body: JSON.stringify(values) })
        : apiPost<OIDCProvider>("/api/v1/admin/oidc-providers", values),
      editing ? "OIDC provider updated." : "OIDC provider added. Verify the callback URL in your identity provider.",
      onSaved
    ))
    if (ok) onClose()
  }
  return (
    <AppDialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      busy={saving}
      title={editing ? `Edit OIDC provider · ${editing.name}` : "Add OIDC provider"}
      description="Configure organization sign-in and workspace group claims."
    >
      <form className="space-y-5" onSubmit={submit} noValidate>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="Display name" htmlFor="oidc-name">
            <Input id="oidc-name" placeholder="Company SSO" value={name} onChange={(event) => setName(event.target.value)} {...field("name")} />
            {attempted && <FieldError id="oidc-name-error">{errors.name}</FieldError>}
          </FormField>
          <FormField label="Issuer URL" htmlFor="oidc-issuer">
            <Input id="oidc-issuer" type="url" placeholder="https://id.example.com" value={issuer} onChange={(event) => setIssuer(event.target.value)} {...field("issuer")} />
            {attempted && <FieldError id="oidc-issuer-error">{errors.issuer}</FieldError>}
          </FormField>
          <FormField label="Client ID" htmlFor="oidc-client">
            <Input id="oidc-client" value={clientId} onChange={(event) => setClientId(event.target.value)} {...field("clientId")} />
            {attempted && <FieldError id="oidc-clientId-error">{errors.clientId}</FieldError>}
          </FormField>
          <FormField label="Groups or roles claim" htmlFor="oidc-groups" hint="Claim name or dot path. Keycloak realm roles: realm_access.roles; client roles: resource_access.<client-id>.roles.">
            <Input id="oidc-groups" className="font-mono" placeholder="groups" value={groupsClaim} onChange={(event) => setGroupsClaim(event.target.value)} />
          </FormField>
        </div>
        <FormField label="Client secret" htmlFor="oidc-secret">
          <Input
            id="oidc-secret"
            type="password"
            autoComplete="new-password"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
            placeholder={editing ? "Leave empty to keep the existing secret" : undefined}
            {...field("clientSecret")}
          />
          {attempted && <FieldError id="oidc-clientSecret-error">{errors.clientSecret}</FieldError>}
        </FormField>
        {editing?.redirectUrl ? (
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Callback URL</p>
            <CopyCode value={editing.redirectUrl} label="callback URL" />
            <p className="text-sm text-muted-foreground">Register this URL in your identity provider.</p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Callback URL: the JustCD public URL plus <code className="font-mono">/api/v1/auth/oidc/&lt;provider-id&gt;/callback</code>. It is shown here once the provider is created.
          </p>
        )}
        <CheckboxField id="oidc-enabled" checked={enabled} onCheckedChange={setEnabled} label="Enabled" description="Allow people to sign in with this provider." />
        <DialogFooter>
          <DialogCancel disabled={saving} />
          <Button type="submit" loading={saving} loadingText={editing ? "Saving…" : "Adding…"}>
            {editing ? "Save changes" : "Add provider"}
          </Button>
        </DialogFooter>
      </form>
    </AppDialog>
  )
}

const roleItems = [
  { value: "viewer", label: "Viewer" },
  { value: "deployer", label: "Deployer" },
  { value: "owner", label: "Owner" },
]

function GroupAccessDialog({ providers, workspaces, initialProviderId, action, onClose }: {
  providers: OIDCProvider[]
  workspaces: Workspace[]
  initialProviderId: string
  action: ActionRunner
  onClose: () => void
}) {
  const { saving, track } = useSaving()
  const [providerId, setProviderId] = useState(initialProviderId)
  const [mappings, setMappings] = useState<{ providerId: string; items: OIDCGroupRole[] } | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [version, setVersion] = useState(0)
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id ?? "")
  const [groupName, setGroupName] = useState("")
  const [groupRole, setGroupRole] = useState("viewer")
  const [attempted, setAttempted] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const provider = providers.find((item) => item.id === providerId)
  const groupError = groupName.trim() ? "" : "Enter the group or role name."
  const endpoint = `/api/v1/admin/oidc-providers/${encodeURIComponent(providerId)}/groups`

  useEffect(() => {
    let active = true
    api<ListResponse<OIDCGroupRole>>(endpoint)
      .then((result) => { if (active) { setMappings({ providerId, items: result.items }); setLoadError(null) } })
      .catch((cause) => { if (active) setLoadError(cause) })
    return () => { active = false }
  }, [endpoint, providerId, version])
  const items = mappings?.providerId === providerId ? mappings.items : null

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (groupError) {
      setAttempted(true)
      document.getElementById("mapping-group")?.focus()
      return
    }
    if (!providerId || !workspaceId) return
    const ok = await track(action(
      () => apiPost(endpoint, { group: groupName.trim(), workspaceId, role: groupRole }),
      "Access mapping saved."
    ))
    if (ok) {
      setGroupName("")
      setAttempted(false)
      setVersion((value) => value + 1)
    }
  }

  async function remove(mapping: OIDCGroupRole) {
    const key = `${mapping.group}\u0000${mapping.workspaceId}`
    setRemoving(key)
    await action(
      () => apiDelete(`${endpoint}?group=${encodeURIComponent(mapping.group)}&workspaceId=${encodeURIComponent(mapping.workspaceId)}`),
      `${mapping.group} no longer grants access to ${mapping.workspaceName}.`,
      () => setVersion((value) => value + 1)
    )
    setRemoving(null)
  }

  return (
    <AppDialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      busy={saving}
      title="Group and role access"
      description="Each group or role in the provider's claim grants a workspace role. People get the highest role that applies. Changes apply right away to anyone who has signed in since this was set up, and to everyone else at their next sign-in."
    >
      <div className="space-y-6">
        {providers.length > 1 && (
          <FormField label="Provider" htmlFor="mapping-provider">
            <FormSelect id="mapping-provider" value={providerId} onValueChange={setProviderId} placeholder="Choose provider" items={providers.map((item) => ({ value: item.id, label: item.name }))} />
          </FormField>
        )}
        <section aria-labelledby="mapping-list-title" className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <h3 id="mapping-list-title" className="text-sm font-medium">Current mappings</h3>
            {provider?.groupsClaim && <span className="text-xs text-muted-foreground">Claim <code className="font-mono">{provider.groupsClaim}</code></span>}
          </div>
          {loadError ? (
            <LoadErrorNotice inline error={loadError} title="Mappings could not be loaded" onRetry={() => setVersion((value) => value + 1)} />
          ) : !items ? (
            <SectionSkeleton rows={2} label="Loading mappings" />
          ) : items.length ? (
            <ul className="divide-y border-y text-sm">
              {items.map((mapping) => {
                const key = `${mapping.group}\u0000${mapping.workspaceId}`
                return (
                  <li key={key} className="flex min-w-0 items-center gap-3 py-2">
                    <code className="min-w-0 truncate font-mono" title={mapping.group}>{mapping.group}</code>
                    <span className="text-muted-foreground" aria-hidden="true">→</span>
                    <span className="min-w-0 flex-1 truncate">{mapping.workspaceName}</span>
                    <Badge variant={mapping.role === "owner" ? "warning" : mapping.role === "deployer" ? "info" : "secondary"}>{roleItems.find((item) => item.value === mapping.role)?.label ?? mapping.role}</Badge>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${mapping.group} access to ${mapping.workspaceName}`}
                      loading={removing === key}
                      disabled={removing !== null}
                      onClick={() => void remove(mapping)}
                    >
                      <HugeiconsIcon icon={Delete02Icon} strokeWidth={1.8} aria-hidden="true" />
                    </Button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No mappings yet. Members of this provider get no workspace access until you add one.</p>
          )}
        </section>
        <form className="space-y-4" onSubmit={submit} noValidate aria-labelledby="mapping-add-title">
          <h3 id="mapping-add-title" className="text-sm font-medium">Add mapping</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FormField label="Group or role" htmlFor="mapping-group">
              <Input id="mapping-group" placeholder="justcd-deployers" value={groupName} onChange={(event) => setGroupName(event.target.value)} aria-invalid={attempted && !!groupError} aria-describedby={attempted && groupError ? "mapping-group-error" : undefined} />
              {attempted && <FieldError id="mapping-group-error">{groupError}</FieldError>}
            </FormField>
            <FormField label="Workspace" htmlFor="mapping-workspace">
              <FormSelect id="mapping-workspace" value={workspaceId} onValueChange={setWorkspaceId} placeholder="Choose workspace" items={workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))} />
            </FormField>
            <FormField label="Role" htmlFor="mapping-role">
              <FormSelect id="mapping-role" value={groupRole} onValueChange={setGroupRole} items={roleItems} />
            </FormField>
          </div>
          <DialogFooter>
            <DialogCancel disabled={saving}>Close</DialogCancel>
            <Button type="submit" loading={saving} loadingText="Adding…" disabled={!providerId || !workspaceId}>Add mapping</Button>
          </DialogFooter>
        </form>
      </div>
    </AppDialog>
  )
}
