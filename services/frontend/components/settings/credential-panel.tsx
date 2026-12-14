"use client"

import { useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { PlusSignIcon, SecurityLockIcon } from "@hugeicons/core-free-icons"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { DialogCancel, DialogFooter } from "@/components/app-dialog"
import { ConnectionDialog } from "@/components/connection-dialog"
import { FormSelect } from "@/components/form-select"
import { Input } from "@/components/panelui/input"
import { Textarea } from "@/components/panelui/textarea"
import { RowActions } from "@/components/action-menu"
import { ConnectionRow, FormField } from "@/components/ui-kit"
import { WorkspaceIcon } from "@/components/workspace-ui"
import { useToast } from "@/components/toast-provider"
import { api, apiPost } from "@/lib/api"
import Link from "next/link"
import { Disclosure } from "@/components/ui/collapsible"
import { usesClusterCredential } from "@/lib/connection-usage"
import { useConnections } from "@/components/connections/summary"
import type { Cluster, GitSource, Credential, User, Workspace } from "@/lib/types"
import {
  credentialKindLabels,
  deleteItem,
  InventoryPanel,
  monoTextareaClass,
  SectionEmpty,
  useSaving,
  type ActionRunner,
} from "@/components/settings/shared"
import { SettingsPanel } from "@/components/settings/settings-section"

const secretFields: Record<Credential["kind"], { first: string; firstKey: string; second?: string; secondKey?: string }> = {
  "git-ssh": { first: "Private key", firstKey: "privateKey", second: "Pinned host keys", secondKey: "knownHosts" },
  "git-https": { first: "Access token", firstKey: "token" },
  "helm-registry": { first: "Password or token", firstKey: "password" },
  kubeconfig: { first: "Static kubeconfig content", firstKey: "content" },
  "kubernetes-token": { first: "Bearer token", firstKey: "token" },
}

export function CredentialPanel({
  sources, clusters,
  workspace,
  user,
  credentials,
  busy,
  action,
  createOpen,
  onCreateOpenChange,
  onCreated,
  onUpdated,
  onDeleted,
}: {
  sources: GitSource[]
  clusters: Cluster[]
  workspace: Workspace
  user: User | null
  credentials: Credential[]
  busy: boolean
  action: ActionRunner
  createOpen: boolean
  onCreateOpenChange: (open: boolean) => void
  onCreated: (value: Credential) => void
  onUpdated: (value: Credential) => void
  onDeleted: (id: string) => void
}) {
  const toast = useToast()
  const [editing, setEditing] = useState<Credential | null>(null)
  const { data, refresh } = useConnections()
  const [rotate, setRotate] = useState(false)
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState("all")
  const [target, setTarget] = useState(() => typeof window === "undefined" ? "" : new URLSearchParams(location.search).get("credentialId"))
  const [now] = useState(() => Date.now())
  const isAdmin = user?.isAdmin ?? false
  const isOwner = workspace.role === "owner"
  const canChange = (credential: Credential) => (credential.workspaceId ? isOwner : isAdmin)
  const base = `/workspaces/${workspace.id}/connections/`
  function usage(id: string) {
    const links: { name: string; href: string }[] = []
    for (const profile of data?.profileLinks ?? []) if (profile.credentialId === id) links.push({name: "Publishing · "+profile.name, href: `/workspaces/${workspace.id}/settings/publishing`})
    for (const status of data?.statusLinks ?? []) if (status.credentialId === id) links.push({name: "Commit status · "+(data?.apps.find(app => app.id === status.appId)?.name ?? status.appId), href: `/applications/${status.appId}?tab=pull-requests`})
    for (const source of sources) if (source.credentialId === id) links.push({name: source.name, href: base+"git-sources?sourceId="+source.id})
    for (const cluster of clusters) {
      const info = data?.clusters[cluster.id]
      const href = base+"clusters?clusterId="+cluster.id
      if (info?.defaultId === id || cluster.defaultCredentialId === id) links.push({ name: cluster.name+" · Default", href })
      if (cluster.clusterScopeCredentialId === id) links.push({ name: cluster.name+" · Cluster scope", href })
      for (const binding of info?.bindings ?? []) if (binding.credentialId === id) links.push({ name: cluster.name+" / "+binding.namespace, href })
    }
    for (const app of data?.apps ?? []) {
      const target = clusters.find(c => c.id === app.clusterId)
      if (sources.some(source => source.id === app.sourceId && source.credentialId === id) ||
        (target && usesClusterCredential(id, target, data?.clusters[target.id], app.namespaces ?? [])))
        links.push({name:"Application · "+app.name, href:"/applications/"+app.id})
    }
    return links
  }
  const visible = credentials.filter(c => {
    const expires = c.expiresAt ? Date.parse(c.expiresAt) : Infinity
    return (!target || target === c.id) && [c.name,c.kind,c.endpoint,credentialKindLabels[c.kind]].join(" ").toLowerCase().includes(query.trim().toLowerCase()) &&
      (filter === "all" || (filter === "expired" && expires <= now) || (filter === "soon" && expires > now && expires <= now + 30*86400000) ||
       (filter === "unlinked" && data && !usage(c.id).length && c.kind !== "helm-registry") || filter === c.kind)
  })
  const groups = [
    { title: "Git credentials", items: visible.filter((item) => item.kind.startsWith("git")) },
    { title: "Helm registry credentials", items: visible.filter((item) => item.kind === "helm-registry") },
    { title: "Kubernetes credentials", items: visible.filter((item) => item.kind === "kubeconfig" || item.kind === "kubernetes-token") },
  ]
  return (
    <div className="space-y-6">
      <InventoryPanel
        title="Available credentials"
        description={isOwner ? "Select these credentials when connecting a private repository or configuring cluster access." : "Credentials available to this workspace. Only owners can change workspace credentials; instance credentials require an administrator."}
        count={visible.length}
        toolbar={<div className="flex flex-wrap gap-2">
          <Input className="min-w-0 flex-1 basis-52" placeholder="Search by name, type or endpoint…" aria-label="Search credentials" value={query} onChange={event => { setTarget(null); setQuery(event.target.value) }} />
          <div className="w-52"><FormSelect ariaLabel="Credential filter" value={filter} onValueChange={value => { setTarget(null); setFilter(value) }} items={[
            {value:"all",label:"All credentials"},{value:"expired",label:"Expired"},{value:"soon",label:"Expires in 30 days"},
            ...(data ? [{value:"unlinked",label:"No visible links"}] : []),
            ...Object.entries(credentialKindLabels).map(([value,label]) => ({value,label})),
          ]} /></div>
          {target && <Button variant="outline" onClick={() => setTarget(null)}>Show all</Button>}
        </div>}
      >
        {credentials.length && !visible.length ? <p className="py-4 text-sm text-muted-foreground">No matching credentials.</p> : credentials.length ? (
          <div className="space-y-6">
            {groups.filter((group) => group.items.length > 0).map((group) => <section key={group.title} aria-label={group.title}>
              <h3 className="mb-3 text-sm font-medium">{group.title} <span className="ml-2 text-muted-foreground">{group.items.length}</span></h3>
              <ul className="space-y-3">
            {group.items.map((credential) => {
              const links = usage(credential.id)
              const soon = credential.expiresAt && Date.parse(credential.expiresAt) <= now + 30*86400000
              const expired = credential.expiresAt ? new Date(credential.expiresAt).getTime() < now : false
              return (
                <ConnectionRow
                  key={credential.id}
                  icon={<WorkspaceIcon name={credential.kind.startsWith("git") ? "branch" : "server"} className="size-4" />}
                  title={credential.name}
                  subtitle={credential.endpoint ?? credentialKindLabels[credential.kind]}
                  badges={
                    <>
                      <Badge variant="outline" >{credential.workspaceId ? "Private to this workspace" : "Instance-wide"}</Badge>
                      {credential.expiresAt && (
                        <Badge variant={expired ? "destructive" : soon ? "warning" : "outline"} >
                          {expired ? "Expired" : "Expires"} {new Date(credential.expiresAt).toLocaleDateString()}
                        </Badge>
                      )}
                    </>
                  }
                  meta={credential.kind === "helm-registry" ? "Selected by registry endpoint at render time" : links.length ?
                    <Disclosure summary={`${links.length} workspace link${links.length === 1 ? "" : "s"}`}>
                      <ul className="space-y-2">{links.map(link => <li key={link.href+link.name}><Link className="text-sm text-foreground underline underline-offset-4" href={link.href}>{link.name}</Link></li>)}</ul>
                    </Disclosure> : data ? "No links found in this workspace" : "Usage unavailable"}
                  actions={
                    canChange(credential) ? (
                      <RowActions
                        label={credential.name}
                        items={[
                          { label: "Rotate secret", onSelect: () => { setRotate(true); setEditing(credential) }, disabled: busy },
                          { label: "Edit", onSelect: () => { setRotate(false); setEditing(credential) }, disabled: busy },
                          deleteItem({
                            name: credential.name,
                            description: links.length ? `Switch these connections to another credential first. ${links.map(link => link.name).join(", ")}` : "Permanently delete this credential? Check for use outside this workspace first.",
                            confirmLabel: "Delete credential",
                            endpoint: `/api/v1/credentials/${encodeURIComponent(credential.id)}`,
                            successMessage: `${credential.name} deleted.`,
                            onDeleted: () => onDeleted(credential.id),
                            toast,
                            disabled: busy,
                          }),
                        ]}
                      />
                    ) : undefined
                  }
                />
              )
            })}
              </ul>
            </section>)}
          </div>
        ) : (
          <SectionEmpty
            title="No credentials yet"
            description="Add a credential to connect a private repository, Helm registry, or Kubernetes cluster. Secret values are never shown after saving."
            action={isOwner ? (
              <Button type="button" onClick={() => onCreateOpenChange(true)}>
                <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} aria-hidden="true" />
                Add credential
              </Button>
            ) : undefined}
            hint="Ask a workspace owner to add a credential."
          />
        )}
      </InventoryPanel>
      <SettingsPanel>
        <div className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">Secrets stay on the server</h2>
            <p className="mt-1 max-w-3xl text-sm leading-5 text-muted-foreground">
              Secret values cannot be viewed after saving. Use Rotate secret to replace them.
            </p>
            <p className="mt-1 text-sm text-muted-foreground">Workspace credentials stay private when a Git source or cluster is shared with another workspace.</p>
          </div>
          <Badge variant="success"  size="lg">
            <HugeiconsIcon icon={SecurityLockIcon} strokeWidth={2} aria-hidden="true" />
            Encrypted
          </Badge>
        </div>
      </SettingsPanel>
      {createOpen && (
        <CredentialDialog
          workspace={workspace}
          isAdmin={isAdmin}
          action={action}
          onClose={() => onCreateOpenChange(false)}
          onSaved={onCreated}
        />
      )}
      {editing && (
        <CredentialDialog
          workspace={workspace}
          isAdmin={isAdmin}
          action={action}
          editing={editing}
          rotate={rotate}
          links={usage(editing.id).map(link => link.name)}
          onClose={() => setEditing(null)}
          onSaved={value => { onUpdated(value); refresh() }}
        />
      )}
    </div>
  )
}

function CredentialDialog({ rotate, links, workspace, isAdmin, action, editing, onClose, onSaved }: {
  workspace: Workspace
  isAdmin: boolean
  action: ActionRunner
  rotate?: boolean
  links?: string[]
  editing?: Credential
  onClose: () => void
  onSaved: (value: Credential) => void
}) {
  const { saving, track } = useSaving()
  const [name, setName] = useState(editing?.name ?? "")
  const [kind, setKind] = useState<Credential["kind"]>(editing?.kind ?? "kubernetes-token")
  const [openedAt] = useState(() => Date.now())
  const originalExpiry = editing?.expiresAt ? new Date(editing.expiresAt).toISOString().slice(0,16) : ""
  const [expiry, setExpiry] = useState(originalExpiry)
  const [secretOne, setSecretOne] = useState("")
  const [secretTwo, setSecretTwo] = useState("")
  const [username, setUsername] = useState(editing?.username ?? "")
  const [endpoint, setEndpoint] = useState(editing?.endpoint ?? "")
  const registry = kind === "helm-registry"
  const hasUsername = registry || kind === "git-https"
  const fields = secretFields[kind]
  const allowed = editing ? (editing.workspaceId ? workspace.role === "owner" : isAdmin) : workspace.role === "owner"
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const ok = await track(action(
      async () => {
        const expiresAt = expiry === originalExpiry ? undefined : expiry ? new Date(expiry+"Z").toISOString() : ""
        const secret = {
          [fields.firstKey]: secretOne,
          ...(fields.secondKey ? { [fields.secondKey]: secretTwo } : {}),
          ...(hasUsername ? { username } : {}),
          ...(registry && secretTwo ? { caData: secretTwo } : {}),
        }
        return editing
          ? await api<Credential>(`/api/v1/credentials/${encodeURIComponent(editing.id)}`, {
              method: "PUT",
              body: JSON.stringify({
                name, expiresAt,
                ...(registry && isAdmin ? { endpoint } : {}),
                ...(hasUsername ? { username } : {}),
                ...(secretOne ? { secret } : {}),
              }),
            })
          : await apiPost<Credential>("/api/v1/credentials", { workspaceId: workspace.id, name, kind, secret, expiresAt, ...(registry ? { endpoint } : {}) })
      },
      editing ? "Credential updated. The stored secret was kept unless you entered a replacement." : "Encrypted credential added.",
      onSaved
    ))
    if (ok) onClose()
  }
  return (
    <ConnectionDialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      busy={saving}
      title={rotate ? `Rotate secret · ${editing?.name}` : editing ? "Edit credential" : "Add credential"}
      description={rotate ? "The replacement takes effect for all consumers, including any outside this workspace." : editing && !editing.workspaceId ? "This credential is available across the instance. Secret values remain encrypted; leave secret fields blank to keep them." : "This credential belongs to this workspace. Its secret values are encrypted and cannot be viewed after saving."}
    >
      <form className="space-y-5" onSubmit={submit}>
        {rotate && !!links?.length && <div className="space-y-1 text-sm"><strong>Linked in this workspace</strong><p className="text-muted-foreground [overflow-wrap:anywhere]">{links.join(" · ")}</p></div>}
        {!rotate && <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Name" htmlFor="credential-name">
            <Input id="credential-name" placeholder="production deploy token" value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} />
          </FormField>
          <FormField label="Credential type" htmlFor="credential-kind" hint={editing ? "The type cannot be changed after creation." : undefined}>
            <FormSelect
              id="credential-kind"
              value={kind}
              onValueChange={(value) => setKind(value as Credential["kind"])}
              disabled={!!editing}
              items={Object.entries(credentialKindLabels).filter(([value]) => value !== "helm-registry" || isAdmin || registry).map(([value, label]) => ({ value, label }))}
            />
          </FormField>
        </div>}
        {registry && !rotate && (
          <FormField label="Registry endpoint" htmlFor="credential-endpoint" hint="Use an oci:// or https:// URL. Include the repository path to scope where JustCD uses this credential.">
            <Input id="credential-endpoint" value={endpoint} onChange={(event) => setEndpoint(event.target.value)} placeholder="oci://registry.example.com/charts" required disabled={!isAdmin} />
          </FormField>
        )}
        {hasUsername && (
          <FormField label={registry ? "Registry username" : "Git username"} htmlFor="git-username" hint={registry ? undefined : "Use the username required by your Git provider; the token is sent as the password."}>
            <Input id="git-username" value={username} onChange={(event) => setUsername(event.target.value)} required />
          </FormField>
        )}
        <FormField
          label={fields.first}
          htmlFor="credential-secret"
          hint={rotate ? "Enter the new secret." : editing ? "Leave blank to keep the stored secret. To rotate it, enter all secret fields again." : kind === "kubeconfig" ? "Exec plugins, auth-provider plugins, and token files are rejected." : undefined}
        >
          {(registry || kind === "git-https" || kind === "kubernetes-token") ? <Input id="credential-secret" type="password" autoComplete="new-password" value={secretOne} onChange={(event) => setSecretOne(event.target.value)} required={rotate || !editing || !!secretTwo} /> : <Textarea id="credential-secret" className={monoTextareaClass} value={secretOne} onChange={(event) => setSecretOne(event.target.value)} required={rotate || !editing || !!secretTwo} />}
        </FormField>
        {registry && (
          <FormField label="TLS CA certificate (optional)" htmlFor="registry-ca" hint={editing ? "To replace or remove the stored CA, enter the password or token again. Include a PEM bundle to keep using a custom CA." : "Paste a PEM certificate bundle for a registry using a private CA."}>
            <Textarea id="registry-ca" className={monoTextareaClass} value={secretTwo} onChange={(event) => setSecretTwo(event.target.value)} spellCheck={false} />
          </FormField>
        )}
        {fields.second && (
          <FormField label={fields.second} htmlFor="credential-secret-two" hint="Paste the server's host keys (known_hosts format). Unknown hosts are rejected.">
            <Textarea id="credential-secret-two" className={monoTextareaClass} value={secretTwo} onChange={(event) => setSecretTwo(event.target.value)} required={!editing || !!secretOne} />
          </FormField>
        )}
        <FormField label="Expires at (UTC)" htmlFor="credential-expiry" hint="Leave empty for no expiry in JustCD. Provider expiry still applies.">
          <Input id="credential-expiry" type="datetime-local" value={expiry} onChange={event => setExpiry(event.target.value)} />
        </FormField>
        {rotate && expiry && Date.parse(expiry+"Z") <= openedAt && <p role="alert" className="text-sm text-destructive">Choose a future expiry or clear the date.</p>}
        <DialogFooter>
          <DialogCancel disabled={saving} />
          <Button type="submit" loading={saving} loadingText={editing ? "Saving…" : "Adding…"} disabled={!allowed || !!(rotate && expiry && Date.parse(expiry+"Z") <= openedAt)}>
            {rotate ? "Rotate secret" : editing ? "Save changes" : "Add credential"}
          </Button>
        </DialogFooter>
      </form>
    </ConnectionDialog>
  )
}
