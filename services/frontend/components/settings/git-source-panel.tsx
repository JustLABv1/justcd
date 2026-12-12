"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { PlusSignIcon, SourceCodeIcon } from "@hugeicons/core-free-icons"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { AppDialog, DialogCancel, DialogFooter } from "@/components/app-dialog"
import { FormSelect } from "@/components/form-select"
import { Input } from "@/components/panelui/input"
import { RowActions } from "@/components/action-menu"
import { ConnectionRow, FormField, InlineLink } from "@/components/ui-kit"
import { RepositoryConfigurations } from "@/components/repository-configurations"
import { useToast } from "@/components/toast-provider"
import { api, apiPost } from "@/lib/api"
import { useWorkspace } from "@/hooks/use-workspace"
import { Disclosure } from "@/components/ui/collapsible"
import { LinkedApps, useConnections } from "@/components/connections/summary"
import { gitSourceHealth } from "@/lib/connection-health"
import type { Credential, GitSource, Workspace } from "@/lib/types"
import {
  credentialKindLabels,
  CopyCode,
  deleteItem,
  FieldError,
  FieldsSkeleton,
  InventoryPanel,
  LoadErrorNotice,
  SectionEmpty,
  useSaving,
  type ActionRunner,
} from "@/components/settings/shared"

type WebhookInfo = { configured: boolean; webhookUrl: string; managedByOwner?: boolean }
type TestResult = { status: "ok"; commit: string; testedAt: string } | { status: "failed"; testedAt: string }

export function GitSourcePanel({
  workspace,
  credentials,
  sources,
  busy,
  action,
  onUpdated,
  onDeleted,
}: {
  workspace: Workspace
  credentials: Credential[]
  sources: GitSource[]
  busy: boolean
  action: ActionRunner
  onUpdated: (value: GitSource) => void
  onDeleted: (id: string) => void
}) {
  const toast = useToast()
  const isOwner = workspace.role === "owner"
  const [editing, setEditing] = useState<GitSource | null>(null)
  const [webhookSource, setWebhookSource] = useState<GitSource | null>(null)
  const [testingSourceId, setTestingSourceId] = useState("")
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({})
  const { applications } = useWorkspace()
  const { data, refresh } = useConnections()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState("all")
  const [target, setTarget] = useState(() => typeof window === "undefined" ? "" : new URLSearchParams(location.search).get("sourceId"))
  function lastTest(id: string) {
    const saved = data?.git[id]?.tests[0]
    const local = testResults[id]
    return saved && (!local || Date.parse(saved.testedAt) >= Date.parse(local.testedAt)) ? saved : local
  }
  const visible = sources.filter(source => {
    const match = [source.name, source.repositoryUrl, source.ownerWorkspaceName, credentials.find(c => c.id === source.credentialId)?.name].join(" ").toLowerCase().includes(query.trim().toLowerCase())
    return match && (!target || target === source.id) && (filter === "all" || (filter === "failed"
      ? lastTest(source.id)?.status === "failed" || gitSourceHealth(source, applications).level === "critical"
      : filter === "shared" ? source.shared : !source.shared))
  })

  async function test(source: GitSource) {
    setTestingSourceId(source.id)
    try {
      const ok = await action(
        () => apiPost<{ status: string; commit: string }>(`/api/v1/git-sources/${encodeURIComponent(source.id)}/test?workspaceId=${encodeURIComponent(workspace.id)}`),
        (result) => `${source.name}: HEAD ${result.commit.slice(0, 12)} reachable`,
        (result) => setTestResults((current) => ({ ...current, [source.id]: { status: "ok", commit: result.commit, testedAt: new Date().toISOString() } })),
        `Testing ${source.name}…`
      )
      if (!ok) setTestResults((current) => ({ ...current, [source.id]: { status: "failed", testedAt: new Date().toISOString() } }))
    } finally {
      refresh()
      setTestingSourceId("")
    }
  }

  return (
    <div className="space-y-6">
      <InventoryPanel
        title="Connected repositories"
        description={isOwner ? "Repositories available to this workspace. Configure branch discovery below to manage applications from Git." : "Repositories available to this workspace. Only workspace owners can change these connections."}
        count={visible.length}
        toolbar={<div className="flex flex-wrap gap-2">
          <Input className="min-w-0 flex-1 basis-52" aria-label="Search repositories" placeholder="Search repositories or credentials…" value={query} onChange={event => { setTarget(null); setQuery(event.target.value) }} />
          <div className="w-44"><FormSelect ariaLabel="Repository filter" value={filter} onValueChange={value => { setTarget(null); setFilter(value) }} items={[{value:"all",label:"All repositories"},{value:"failed",label:"Needs attention"},{value:"shared",label:"Shared"},{value:"private",label:"Private"}]} /></div>
          {target && <Button variant="outline" onClick={() => setTarget(null)}>Show all</Button>}
        </div>}
      >
        {sources.length && !visible.length ? <p className="py-4 text-sm text-muted-foreground">No matching repositories.</p> : sources.length ? (
          <ul className="space-y-3">
            {visible.map((source) => {
              const result = lastTest(source.id)
              const info = data?.git[source.id]
              const own = !source.shared && source.workspaceId === workspace.id
              // A HEAD test and the revision used by an app can have different outcomes.
              const health = gitSourceHealth(source, applications)
              const unreachable = health.level === "critical"
              const properties = [
                source.shared ? `Shared by ${source.ownerWorkspaceName ?? "another workspace"}` : "Private to this workspace",
                source.credentialId ? credentials.find(c => c.id === source.credentialId)?.name ?? "Credential configured" : "No credential",
                ...(info?.webhook == null ? [] : [info.webhook ? "Push webhook configured" : "No dedicated push webhook"]),
              ].join(" · ")
              return (
                <ConnectionRow
                  key={source.id}
                  icon={<HugeiconsIcon icon={SourceCodeIcon} strokeWidth={1.8} className="size-4" />}
                  title={source.name}
                  subtitle={source.repositoryUrl}
                  badges={
                    <>
                      {result?.status === "ok" && <Badge size="sm" variant="success" dot>Test passed · HEAD {result.commit.slice(0, 8)}</Badge>}
                      {result?.status === "failed" && <Badge size="sm" variant="destructive" dot>Last test failed</Badge>}
                      {!result && unreachable && <Badge size="sm" variant="destructive" dot>Unreachable</Badge>}
                    </>
                  }
                  meta={<>
                    <span>{properties}</span>
                    {result && <span> · Last tested {new Date(result.testedAt).toLocaleString()}</span>}
                    {unreachable && <p role="alert" className="mt-1 break-words text-sm text-destructive">{health.detail.charAt(0).toUpperCase() + health.detail.slice(1).replace(/\.$/, "")} · {health.affectedApplications.length} application{health.affectedApplications.length === 1 ? "" : "s"} affected</p>}
                  </>}
                  actions={
                    <RowActions
                      label={source.name}
                      primary={
                        <Button
                          size="sm"
                          variant="outline"
                          type="button"
                          aria-label={`Test ${source.name}`}
                          loading={testingSourceId === source.id}
                          loadingText="Testing…"
                          disabled={busy}
                          onClick={() => void test(source)}
                        >
                          Test connection
                        </Button>
                      }
                      items={[
                        ...(isOwner && own ? [{ label: "Edit", onSelect: () => setEditing(source), disabled: busy }] : []),
                        ...(isOwner && !source.shared ? [{ label: "Push webhook", onSelect: () => setWebhookSource(source), disabled: busy }] : []),
                        ...(isOwner && own
                          ? [deleteItem({
                              name: source.name,
                              description: "This removes the Git source from JustCD. The repository itself is untouched. Applications, repository configurations, and active shares must be removed first.",
                              confirmLabel: "Delete Git source",
                              endpoint: `/api/v1/git-sources/${encodeURIComponent(source.id)}`,
                              successMessage: `${source.name} deleted.`,
                              onDeleted: () => {
                                if (editing?.id === source.id) setEditing(null)
                                if (webhookSource?.id === source.id) setWebhookSource(null)
                                onDeleted(source.id)
                              },
                              toast,
                              disabled: busy,
                            })]
                          : []),
                      ]}
                    />
                  }
                >
                  <div className="space-y-2">
                    <LinkedApps apps={data?.apps.filter(app => app.sourceId === source.id)} />
                    {!!info?.tests.length && <Disclosure summary={`Recent checks (${info.tests.length})`}>
                      <ol className="max-h-56 divide-y overflow-auto">{info.tests.map(test =>
                        <li key={test.testedAt} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                          <Badge variant={test.status === "ok" ? "success" : "destructive"}>{test.status === "ok" ? "HEAD " + test.commit.slice(0,8) : "Failed"}</Badge>
                          <time dateTime={test.testedAt}>{new Date(test.testedAt).toLocaleString()}</time>
                        </li>)}</ol>
                    </Disclosure>}
                  </div>
                </ConnectionRow>
              )
            })}
          </ul>
        ) : (
          <SectionEmpty
            title="No Git sources connected yet"
            description="Connect a repository to deploy from, or reuse one that another workspace shared with you."
            action={isOwner ? (
              <Button nativeButton={false} render={<Link href={`/workspaces/${workspace.id}/git-sources/new`} />}>
                <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} aria-hidden="true" />
                Connect Git source
              </Button>
            ) : undefined}
            hint="Ask a workspace owner to connect a Git source."
          />
        )}
      </InventoryPanel>
      <RepositoryConfigurations key={workspace.id} workspace={workspace} sources={sources} />
      {webhookSource && <PushWebhookDialog source={webhookSource} workspace={workspace} action={action} onClose={() => { setWebhookSource(null); refresh() }} />}
      {editing && <EditGitSourceDialog source={editing} workspace={workspace} credentials={credentials} action={action} onClose={() => setEditing(null)} onSaved={value => { onUpdated(value); setTestResults({}); refresh() }} />}
    </div>
  )
}

function PushWebhookDialog({ source, workspace, action, onClose }: {
  source: GitSource
  workspace: Workspace
  action: ActionRunner
  onClose: () => void
}) {
  const { saving, track } = useSaving()
  const [info, setInfo] = useState<WebhookInfo | null>(null)
  const [loadError, setLoadError] = useState<unknown | null>(null)
  const [tick, setTick] = useState(0)
  const [secret, setSecret] = useState("")
  const [attempted, setAttempted] = useState(false)
  useEffect(() => {
    let active = true
    api<WebhookInfo>(`/api/v1/git-sources/${encodeURIComponent(source.id)}/push-webhook?workspaceId=${encodeURIComponent(workspace.id)}`)
      .then((result) => { if (active) setInfo(result) })
      .catch((cause) => { if (active) setLoadError(cause) })
    return () => { active = false }
  }, [source.id, workspace.id, tick])
  const secretError = secret.length >= 16 ? "" : "Use at least 16 characters."
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (secretError) {
      setAttempted(true)
      return
    }
    const ok = await track(action(
      () => api<WebhookInfo>(`/api/v1/git-sources/${encodeURIComponent(source.id)}/push-webhook`, { method: "PUT", body: JSON.stringify({ secret }) }),
      "Push webhook configured.",
      (value) => setInfo(value)
    ))
    if (ok) onClose()
  }
  return (
    <AppDialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      busy={saving}
      title={`Push webhook · ${source.name}`}
      description="Configure push events for this Git source. An existing pull request webhook already accepts pushes too."
    >
      <form className="space-y-5" onSubmit={submit} noValidate>
        {loadError != null
          ? <LoadErrorNotice inline error={loadError} title="Could not load webhook settings" onRetry={() => { setLoadError(null); setTick((value) => value + 1) }} />
          : !info
            ? <FieldsSkeleton label="Loading webhook settings" />
            : (
              <div className="space-y-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">Status</span>
                  <Badge variant={info.configured ? "success" : "outline"} >{info.configured ? "Configured" : "Not configured"}</Badge>
                </div>
                <CopyCode value={info.webhookUrl} label="webhook URL" />
                <p className="text-muted-foreground">
                  For GitHub or GitLab, enable push events and use this URL with the secret below. For other senders, POST JSON with <code className="font-mono">ref</code> and <code className="font-mono">after</code> (commit SHA), sign the raw body with HMAC-SHA256 in <code className="font-mono">X-JustCD-Signature-256</code>, and send a unique <code className="font-mono">X-JustCD-Delivery</code> ID.
                </p>
              </div>
            )}
        <FormField label={info?.configured ? "New webhook secret" : "Webhook secret"} htmlFor="generic-push-secret" hint={info?.configured ? "Replaces the current secret. At least 16 characters; never shown again." : "At least 16 characters. The value is never shown again."}>
          <Input id="generic-push-secret" type="password" value={secret} onChange={(event) => setSecret(event.target.value)} autoComplete="new-password" aria-invalid={attempted && !!secretError} aria-describedby={attempted && secretError ? "generic-push-secret-error" : undefined} />
          {attempted && <FieldError id="generic-push-secret-error">{secretError}</FieldError>}
        </FormField>
        <DialogFooter>
          <DialogCancel disabled={saving} />
          <Button type="submit" loading={saving} loadingText="Saving…" disabled={!info}>Save webhook</Button>
        </DialogFooter>
      </form>
    </AppDialog>
  )
}

function EditGitSourceDialog({ source, workspace, credentials, action, onClose, onSaved }: {
  source: GitSource
  workspace: Workspace
  credentials: Credential[]
  action: ActionRunner
  onClose: () => void
  onSaved: (value: GitSource) => void
}) {
  const { saving, track } = useSaving()
  const [name, setName] = useState(source.name)
  const [repositoryUrl, setRepositoryUrl] = useState(source.repositoryUrl)
  const [credentialId, setCredentialId] = useState(source.credentialId ?? "")
  const [attempted, setAttempted] = useState(false)
  const nameError = name.trim() ? "" : "Enter a source name."
  const urlError = repositoryUrl.trim() ? "" : "Enter the repository URL."
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (nameError || urlError) {
      setAttempted(true)
      return
    }
    const ok = await track(action(
      () => api<GitSource>(`/api/v1/git-sources/${encodeURIComponent(source.id)}`, {
        method: "PUT",
        body: JSON.stringify({ name, repositoryUrl, credentialId: credentialId || null }),
      }),
      "Git source updated.",
      onSaved
    ))
    if (ok) onClose()
  }
  return (
    <AppDialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      busy={saving}
      title={`Edit Git source · ${source.name}`}
      description="Update this repository and the credential used to access it."
    >
      <form className="space-y-5" onSubmit={submit} noValidate>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Source name" htmlFor="source-name">
            <Input id="source-name" placeholder="platform-config" value={name} onChange={(event) => setName(event.target.value)} aria-invalid={attempted && !!nameError} aria-describedby={attempted && nameError ? "source-name-error" : undefined} />
            {attempted && <FieldError id="source-name-error">{nameError}</FieldError>}
          </FormField>
          <FormField label="Repository URL" htmlFor="source-url">
            <Input id="source-url" placeholder="https://github.com/org/repo.git" value={repositoryUrl} onChange={(event) => setRepositoryUrl(event.target.value)} aria-invalid={attempted && !!urlError} aria-describedby={attempted && urlError ? "source-url-error" : undefined} />
            {attempted && <FieldError id="source-url-error">{urlError}</FieldError>}
          </FormField>
        </div>
        <FormField label="Git credential" htmlFor="source-credential">
          <FormSelect
            id="source-credential"
            value={credentialId}
            onValueChange={setCredentialId}
            emptyOption="No credential (public repository)"
            items={credentials.map((credential) => ({ value: credential.id, label: `${credential.name} · ${credentialKindLabels[credential.kind]}` }))}
          />
        </FormField>
        {!credentials.length && <InlineLink href={`/workspaces/${workspace.id}/connections/credentials`}>Add a credential for a private repository</InlineLink>}
        <DialogFooter>
          <DialogCancel disabled={saving} />
          <Button type="submit" loading={saving} loadingText="Saving…" disabled={workspace.role !== "owner"}>Save changes</Button>
        </DialogFooter>
      </form>
    </AppDialog>
  )
}
