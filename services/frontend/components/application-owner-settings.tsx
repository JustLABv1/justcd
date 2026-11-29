"use client"

import { useEffect, useState } from "react"
import { Alert } from "@/components/panelui/alert"
import { Avatar } from "@/components/panelui/avatar"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Combobox } from "@/components/panelui/combobox"
import { AppDialog, DialogCancel, DialogFooter } from "@/components/app-dialog"
import { SettingsGroup, SettingsRow, SettingsSection } from "@/components/settings/settings-section"
import { FormField } from "@/components/ui-kit"
import { useToast } from "@/components/toast-provider"
import { api, apiPost, errorMessage } from "@/lib/api"
import type { ApplicationOwner, ApplicationOwnership, ListResponse, WorkspaceMember } from "@/lib/types"

function ownerName(owner: ApplicationOwner) {
  return owner.displayName || owner.email || "Former workspace member"
}

function OwnerRow({ owner }: { owner: ApplicationOwner }) {
  return <SettingsRow
    label={<span className="flex min-w-0 items-center gap-3"><Avatar size="sm" name={ownerName(owner)} aria-hidden="true" /><span className="min-w-0 truncate">{ownerName(owner)}</span></span>}
    description={owner.email && owner.displayName ? owner.email : undefined}
    value={owner.role ? <Badge variant="secondary" className="capitalize">{owner.role}</Badge> : undefined}
  />
}

/** Who is responsible for an application, and the justcd.yaml owner proposals waiting for a decision. */
export function ApplicationOwnerSettings({ applicationId, workspaceId, onChanged }: {
  applicationId: string
  workspaceId: string
  /** Called after owners changed, so the page can reload plans and the application. */
  onChanged?: () => void
}) {
  const toast = useToast()
  const base = `/api/v1/applications/${encodeURIComponent(applicationId)}`
  const [data, setData] = useState<ApplicationOwnership | null>(null)
  const [members, setMembers] = useState<WorkspaceMember[]>([])
  const [error, setError] = useState("")
  const [retry, setRetry] = useState(0)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string[]>([])
  const [busy, setBusy] = useState<"" | "save" | "approve" | "reject">("")
  const [dialogError, setDialogError] = useState("")

  useEffect(() => {
    let active = true
    Promise.all([
      api<ApplicationOwnership>(`${base}/owners`),
      api<ListResponse<WorkspaceMember>>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members`),
    ]).then(([ownership, memberList]) => {
      if (!active) return
      setData(ownership)
      setMembers(memberList.items)
      setError("")
    }).catch((cause) => { if (active) setError(errorMessage(cause)) })
    return () => { active = false }
  }, [base, workspaceId, retry])

  function edit() {
    if (!data) return
    setDraft(data.owners.map((owner) => owner.id))
    setDialogError("")
    setOpen(true)
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setBusy("save")
    setDialogError("")
    try {
      await api(`${base}/owners`, { method: "PUT", body: JSON.stringify({ userIds: draft }) })
      setOpen(false)
      toast.success("Application owners saved. Current plans need a fresh review.")
      setRetry((value) => value + 1)
      onChanged?.()
    } catch (cause) {
      setDialogError(errorMessage(cause))
    } finally {
      setBusy("")
    }
  }

  async function decide(approve: boolean) {
    if (!data?.proposal) return
    setBusy(approve ? "approve" : "reject")
    try {
      await apiPost(`${base}/owner-proposal/${approve ? "approve" : "reject"}`, { userIds: data.proposal.userIds })
      toast.success(approve ? "Owners from justcd.yaml applied." : "Owner change rejected. The current owners stay.")
      setRetry((value) => value + 1)
      if (approve) onChanged?.()
    } catch (cause) {
      toast.error(errorMessage(cause), cause)
      setRetry((value) => value + 1)
    } finally {
      setBusy("")
    }
  }

  const repository = data?.source === "repository"
  const proposal = data?.proposal
  const pending = proposal?.status === "pending"
  const activeMembers = members.filter((member) => !member.disabled)

  return <>
    <SettingsSection
      title="Owners"
      description="Owners are responsible for this application. Approval rules can let them approve or require their approval, and their applications come first on the overview."
      action={data?.canManage && !repository ? <Button variant="outline" size="sm" onClick={edit} disabled={Boolean(busy)}>Edit owners</Button> : undefined}
    >
      <div className="space-y-3">
        {repository && <Alert variant="inline" tone="info" role="note">
          <Alert.Icon />
          <Alert.Title>Defined in justcd.yaml</Alert.Title>
          <Alert.Description>
            Owners are read-only here. Edit <code className="font-mono text-xs">spec.owners</code> in <code className="font-mono text-xs">justcd.yaml</code>. Each change waits for a workspace owner or a current owner to approve it.
          </Alert.Description>
        </Alert>}

        {pending && proposal && <Alert tone="warning" role="alert" aria-labelledby="owner-proposal-title">
          <Alert.Icon />
          <Alert.Title id="owner-proposal-title">justcd.yaml proposes new owners</Alert.Title>
          <Alert.Description>
            {proposal.owners.length ? proposal.owners.map(ownerName).join(", ") : "No owners"}
            {proposal.configurationCommit && <> · commit <span className="font-mono text-xs">{proposal.configurationCommit.slice(0, 12)}</span></>}
            {!data?.canManage && " · A workspace owner or a current owner must decide."}
          </Alert.Description>
          {data?.canManage && <Alert.Actions>
            <Button size="sm" variant="outline" loading={busy === "reject"} disabled={Boolean(busy)} onClick={() => void decide(false)}>Keep current owners</Button>
            <Button size="sm" loading={busy === "approve"} disabled={Boolean(busy)} onClick={() => void decide(true)}>Apply owners</Button>
          </Alert.Actions>}
        </Alert>}

        {error ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {error}
          <Button variant="ghost" size="sm" onClick={() => setRetry((value) => value + 1)}>Retry</Button>
        </div> : !data ? <p role="status" className="text-sm text-muted-foreground">Loading owners…</p> : <SettingsGroup>
          {data.owners.length ? data.owners.map((owner) => <OwnerRow key={owner.id} owner={owner} />) : <SettingsRow
            label="No owners yet"
            description={repository ? "Owners appear here once a proposal from justcd.yaml is applied." : "Without owners, owner approval rules fall back to workspace owners."}
          />}
        </SettingsGroup>}

        {data && data.unresolved.length > 0 && <p role="status" className="text-sm text-muted-foreground">
          Not matched to an active workspace member: {data.unresolved.join(", ")}. Use a member’s email address or user ID.
        </p>}
        {proposal?.status === "rejected" && <p className="text-sm text-muted-foreground">
          The owners proposed in commit <span className="font-mono text-xs">{proposal.configurationCommit.slice(0, 12)}</span> were rejected. Change <code className="font-mono text-xs">spec.owners</code> to propose again.
        </p>}
      </div>
    </SettingsSection>

    <AppDialog open={open} onOpenChange={setOpen} busy={busy === "save"} title="Edit owners" description="Choose active workspace members. Ownership does not change workspace roles. Current plans become stale.">
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={save}>
        <FormField label="Owners" htmlFor="application-owners">
          <Combobox
            id="application-owners"
            mode="multiple"
            value={draft}
            onValueChange={setDraft}
            placeholder="Search members by name or email"
            emptyMessage="No matching members"
            openOnFocus
            disabled={busy === "save"}
          >
            {activeMembers.map((member) => <Combobox.Item
              key={member.id}
              value={member.id}
              label={member.displayName || member.email}
              description={member.displayName ? `${member.email} · ${member.role}` : member.role}
              start={<Avatar size="sm" name={member.displayName || member.email} aria-hidden="true" />}
            />)}
          </Combobox>
        </FormField>
        {draft.length > 20 && <p role="alert" className="mt-2 text-sm text-destructive">An application can have at most 20 owners.</p>}
        {dialogError && <p role="alert" className="mt-2 text-sm text-destructive">{dialogError}</p>}
        <DialogFooter><DialogCancel disabled={busy === "save"} /><Button type="submit" loading={busy === "save"} disabled={draft.length > 20}>Save owners</Button></DialogFooter>
      </form>
    </AppDialog>
  </>
}
