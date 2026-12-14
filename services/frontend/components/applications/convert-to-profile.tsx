"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/panelui/button"
import { AppDialog, DialogCancel, DialogFooter } from "@/components/app-dialog"
import { ChangeComparison } from "@/components/change-comparison"
import { FormSelect } from "@/components/form-select"
import { FormField } from "@/components/ui-kit"
import { ErrorNotice } from "@/components/workspace-ui"
import { api } from "@/lib/api"
import type { ApprovedPublishingProfile } from "@/lib/publishing"
import type { ListResponse } from "@/lib/types"
import { useToast } from "@/components/toast-provider"

type Difference = { field: string; app: string; profile: string }
type Check = {
  profileName: string
  compatible: boolean
  applied: boolean
  differences: Difference[]
}

/**
 * Binds a manually published application to a publishing profile. It only works
 * when the app already sits where the profile would put it, because profile
 * updates keep the destination locked. The profile's build settings are adopted
 * afterwards through the reviewed profile update.
 */
export function ConvertToProfileDialog({
  open,
  onOpenChange,
  applicationId,
  workspaceId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  applicationId: string
  workspaceId: string
}) {
  const router = useRouter()
  const toast = useToast()
  const base = `/api/v1/applications/${encodeURIComponent(applicationId)}`
  const [profiles, setProfiles] = useState<ApprovedPublishingProfile[]>([])
  const [policy, setPolicy] = useState("")
  const [templateId, setTemplateId] = useState("")
  const [profileId, setProfileId] = useState("")
  const [check, setCheck] = useState<Check | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    if (!open) return
    let active = true
    Promise.all([
      api<ListResponse<ApprovedPublishingProfile>>(
        `/api/v1/publishing/profiles?workspaceId=${encodeURIComponent(workspaceId)}`
      ),
      api<{ publication: { config: { templateId?: string; packagePolicy?: string } } }>(`${base}/publication`),
    ])
      .then(([list, publication]) => {
        if (!active) return
        setProfiles(list.items)
        setPolicy(publication.publication.config.packagePolicy ?? "")
        setTemplateId(publication.publication.config.templateId ?? "")
      })
      .catch((cause) => active && setError(cause))
    return () => {
      active = false
    }
  }, [open, workspaceId, base])

  const choices = profiles.filter(
    (p) => !templateId || p.templateId === templateId
  )

  const selected = choices.find(profile => profile.id === profileId)

  async function run(dryRun: boolean) {
    if (!profileId || busy) return
    if (dryRun) setCheck(null)
    setBusy(true)
    setError(null)
    try {
      const result = await api<Check>(`${base}/adopt-profile`, {
        method: "POST",
        body: JSON.stringify({ profileId, dryRun }),
      })
      setCheck(result)
      if (result.applied) {
        onOpenChange(false)
        toast.success("Publishing profile adopted.")
        router.push(`/applications/${applicationId}/profile-update`)
      }
    } catch (cause) {
      setError(cause)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) {
          setCheck(null)
          setError(null)
        }
      }}
      busy={busy}
      size="lg"
      title="Convert to a publishing profile"
      description="Source and destination stay fixed. Future build updates follow the profile."
    >
      <div className="space-y-4">
        <FormField
          label="Publishing profile"
          htmlFor="convert-profile"
          hint="Only profiles for this app's template are listed."
        >
          <FormSelect
            id="convert-profile"
            disabled={busy}
            value={profileId}
            placeholder={
              choices.length ? "Choose a profile" : "No matching profile"
            }
            items={choices.map((p) => ({ value: p.id, label: p.name }))}
            onValueChange={(next) => {
              setProfileId(next)
              setCheck(null)
            }}
          />
        </FormField>
        {selected && <ChangeComparison before="Current app" after="Selected profile" rows={[
          { label: "Build settings", from: "Managed manually", to: selected.name },
          { label: "Package policy", from: policy || "Not specified", to: selected.packagePolicy || "Not specified" },
        ]} />}
        {check && (check.compatible ? (
          <p role="status" className="text-sm"><strong className="text-success-foreground dark:text-success">Destination matches.</strong> Review build file changes after conversion. No commit is made until approval.</p>
        ) : (
          <div role="alert" className="space-y-2 text-sm">
            <p className="font-medium text-destructive">Destination mismatch</p>
            <p>Choose or edit a profile to match the current app.</p>
            <ChangeComparison before="Current app" after="Required by profile" rows={check.differences.map(({ field, app, profile }) => ({
              label: field, from: app || "Empty", to: profile || "Empty",
            }))} />
          </div>
        ))}
        {error != null && <ErrorNotice inline error={error} />}
        <DialogFooter>
          <DialogCancel disabled={busy} />
          <Button
            type="button"
            variant="outline"
            disabled={!profileId || busy}
            onClick={() => void run(true)}
          >
            Check compatibility
          </Button>
          <Button
            type="button"
            disabled={!profileId || busy || !check?.compatible}
            loading={busy}

            onClick={() => void run(false)}
          >
            Convert
          </Button>
        </DialogFooter>
      </div>
    </AppDialog>
  )
}
