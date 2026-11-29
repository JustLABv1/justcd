"use client"

import type { ReactNode } from "react"
import { Button } from "@/components/panelui/button"
import { Alert } from "@/components/panelui/alert"
import { HugeiconsIcon } from "@hugeicons/react"
import { Tick02Icon } from "@hugeicons/core-free-icons"
export function PublishingDraftNotice({
  draft,
  needsArchive = true,
  inline = false,
  compact = false,
  note,
  children,
}: {
  draft: {
    ready: boolean
    savedAt: number | null
    restored: boolean
    error: string
    clear: () => boolean
  }
  needsArchive?: boolean
  /** Render as a plain row for use inside another card, such as a form footer. */
  inline?: boolean
  /** A quiet status under the wizard's step rail. Errors still show as an alert. */
  compact?: boolean
  /** An extra line under the draft text, such as what publishing will do. */
  note?: ReactNode
  /** Actions placed after the discard button, such as the form's submit button. */
  children?: ReactNode
}) {
  const title = draft.error ||
    (!draft.ready
      ? "Loading your draft…"
      : draft.restored
        ? "Draft restored · changes saved automatically"
        : "Changes saved automatically")
  const detail = (
    <>
      Saved in this browser for 30 days. Credential fields
      {needsArchive ? " and ZIP files are" : " are"} not saved.
      {draft.restored
        ? needsArchive
          ? " Reselect your ZIP and re-enter credentials before publishing."
          : " Re-enter credentials and inspect the repository again before continuing."
        : ""}
    </>
  )
  const discard = draft.ready && (draft.savedAt || draft.error) ? (
    <Button type="button" variant={inline ? "ghost" : "outline"} size="sm" onClick={() => { if (draft.clear()) window.location.reload() }}>
      Discard draft
    </Button>
  ) : null
  const reload = !draft.ready && draft.error ? (
    <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>
      Reload
    </Button>
  ) : null
  if (compact && !draft.error) {
    // Nothing to say until something is saved; afterwards a status line, not a banner.
    if (!draft.ready || (!draft.savedAt && !draft.restored)) return null
    return (
      <div role="status" className="space-y-1 text-xs leading-5 text-muted-foreground">
        <p className="flex items-center gap-1.5 font-medium text-foreground/80">
          <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} aria-hidden="true" className="size-3.5" />
          {draft.restored ? "Draft restored" : "Draft saved"}
        </p>
        <p>
          Kept in this browser for 30 days. {needsArchive ? "ZIP files and credentials are" : "Credentials are"} not saved
          {draft.restored ? (needsArchive ? ", so reselect the ZIP and re-enter them." : ", so re-enter them.") : "."}
        </p>
        <Button type="button" variant="ghost" size="sm" className="-ms-2 h-7 px-2 text-xs" onClick={() => { if (draft.clear()) window.location.reload() }}>Discard draft</Button>
      </div>
    )
  }
  // On its own the notice is a message, not a card: an alert, so nothing on the page looks like something to open.
  if (!inline) {
    return (
      <Alert tone={draft.error ? "destructive" : "info"} variant="plain" role="status">
        <Alert.Icon />
        <Alert.Title>{title}</Alert.Title>
        <Alert.Description>{detail}</Alert.Description>
        {(discard || reload) && <Alert.Actions>{discard}{reload}</Alert.Actions>}
      </Alert>
    )
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-medium" role="status">{title}</p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{detail}</p>
        {note && <p className="mt-1 text-xs leading-5 text-muted-foreground">{note}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-end">
        {discard}
        {reload}
        {children}
      </div>
    </div>
  )
}
