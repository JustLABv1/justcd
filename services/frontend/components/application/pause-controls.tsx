"use client"

import { useState } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { PauseIcon } from "@hugeicons/core-free-icons"
import { Alert } from "@/components/panelui/alert"
import { Button } from "@/components/panelui/button"
import { Textarea } from "@/components/panelui/textarea"
import { AppDialog, DialogCancel, DialogFooter } from "@/components/app-dialog"
import { FormField } from "@/components/ui-kit"
import { useToast } from "@/components/toast-provider"
import { api, errorMessage } from "@/lib/api"
import type { Application } from "@/lib/types"

function pauseUrl(application: Pick<Application, "id">) {
  return `/api/v1/applications/${encodeURIComponent(application.id)}/pause-state`
}

function withPeriod(text: string) {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

/** Asks for an optional reason, then pauses the application. */
export function PauseApplicationDialog({ application, open, onOpenChange, onPaused }: {
  application: Application
  open: boolean
  onOpenChange: (open: boolean) => void
  onPaused: (application: Application) => void
}) {
  const toast = useToast()
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    try {
      const updated = await api<Application>(pauseUrl(application), { method: "PUT", body: JSON.stringify({ paused: true, reason: reason.trim() }) })
      onPaused(updated)
      toast.success(`${application.name} paused.`)
      setReason("")
      onOpenChange(false)
    } catch (cause) {
      toast.error(errorMessage(cause), cause)
    } finally {
      setSaving(false)
    }
  }
  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      busy={saving}
      size="md"
      title={`Pause ${application.name}`}
      description={`Deployments are held until you resume, including emergency overrides. Running syncs finish. The application is left out of health statistics and triage, and its sync settings stay unchanged.${application.repositoryConfigurationId ? " The pause is not part of justcd.yaml: changes in Git still update the application, and their syncs wait until you resume." : ""}`}
    >
      <form className="space-y-5" onSubmit={submit}>
        <FormField label="Reason" htmlFor="application-pause-reason" hint="Optional. Shown on the application and in the audit log.">
          <Textarea id="application-pause-reason" value={reason} maxLength={1000} placeholder="Load test, migration, waiting for a dependency…" onChange={(event) => setReason(event.target.value)} />
        </FormField>
        <DialogFooter>
          <DialogCancel disabled={saving} />
          <Button type="submit" loading={saving} loadingText="Pausing…">Pause application</Button>
        </DialogFooter>
      </form>
    </AppDialog>
  )
}

/** States that the application, or its whole cluster, is deliberately paused. */
export function PausedNotice({ application, canManage, onResumed }: {
  application: Application
  canManage: boolean
  onResumed: (application: Application) => void
}) {
  const toast = useToast()
  const [resuming, setResuming] = useState(false)
  if (!application.pausedAt && !application.clusterSyncPaused) return null

  async function resume() {
    setResuming(true)
    try {
      const updated = await api<Application>(pauseUrl(application), { method: "PUT", body: JSON.stringify({ paused: false }) })
      onResumed({ ...updated, pausedAt: undefined, pausedByName: undefined, pauseReason: undefined })
      toast.success(`${application.name} resumed. Waiting syncs continue.`)
    } catch (cause) {
      toast.error(errorMessage(cause), cause)
    } finally {
      setResuming(false)
    }
  }

  const clusterName = application.clusterName || "its cluster"
  const own = Boolean(application.pausedAt)
  const who = own ? [application.pausedByName && `by ${application.pausedByName}`, `on ${new Date(application.pausedAt!).toLocaleString()}`].filter(Boolean).join(" ") : ""
  return (
    <Alert tone="info" className="mb-5" aria-label="Paused">
      <Alert.Icon><HugeiconsIcon icon={PauseIcon} strokeWidth={1.8} aria-hidden="true" /></Alert.Icon>
      <Alert.Title>{own ? "Application paused" : `Paused with cluster ${clusterName}`}</Alert.Title>
      <Alert.Description>
        {own
          ? `Paused ${who}${application.pauseReason ? `: ${withPeriod(application.pauseReason)}` : "."} `
          : "A cluster owner paused every deployment to this cluster. "}
        Syncs wait until {own ? "it is" : "the cluster is"} resumed. The application is left out of health statistics.
        {own && application.clusterSyncPaused && ` Its cluster ${clusterName} is paused as well.`}
        {own && application.repositoryConfigurationId && " Changes in justcd.yaml are still picked up; they do not end the pause."}
      </Alert.Description>
      <Alert.Actions>
        {own && canManage && <Button size="sm" variant="outline" loading={resuming} loadingText="Resuming…" onClick={() => void resume()}>Resume</Button>}
        {!own && <Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/workspaces/${application.workspaceId}/connections/clusters?clusterId=${encodeURIComponent(application.clusterId)}`} />}>View cluster</Button>}
      </Alert.Actions>
    </Alert>
  )
}
