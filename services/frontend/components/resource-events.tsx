"use client"

import { useCallback, useEffect, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon, InformationCircleIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { Alert } from "@/components/panelui/alert"
import { Button } from "@/components/panelui/button"
import { SectionLoading } from "@/components/section-loading"
import { api, errorMessage } from "@/lib/api"
import { conciseKubernetesMessage } from "@/lib/kubernetes-message"
import { ago } from "@/lib/relative-time"
import type { Identity, ResourceEvent, ResourceEvents } from "@/lib/types"

const REFRESH_MS = 20_000

function EventItem({ event, identity }: { event: ResourceEvent; identity: Identity }) {
  const warning = event.type === "Warning"
  // A Deployment's events mostly come from its ReplicaSets and Pods; say which one.
  const other = event.object.kind !== identity.kind || event.object.name !== identity.name
  return <li className="flex gap-2.5 py-2.5">
    <HugeiconsIcon icon={warning ? Alert02Icon : InformationCircleIcon} strokeWidth={1.8} aria-label={warning ? "Warning" : "Normal"} className={`mt-0.5 size-4 shrink-0 ${warning ? "text-warning-foreground dark:text-warning" : "text-muted-foreground"}`} />
    <div className="min-w-0 flex-1 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">{event.reason || "Event"}</span>
        {event.count > 1 && <span className="text-xs text-muted-foreground">{event.count.toLocaleString()}×{event.firstSeen ? ` since ${ago(event.firstSeen)}` : ""}</span>}
        {event.lastSeen && <time className="ms-auto text-xs text-muted-foreground" dateTime={event.lastSeen} title={new Date(event.lastSeen).toLocaleString()}>{ago(event.lastSeen)}</time>}
      </p>
      <p className="mt-0.5 line-clamp-4 break-words text-muted-foreground" title={event.message}>{conciseKubernetesMessage(event.message)}</p>
      {(other || event.source) && <p className="mt-0.5 truncate text-xs text-muted-foreground/80">{[other && `${event.object.kind} ${event.object.name}`, event.source].filter(Boolean).join(" · ")}</p>}
    </div>
  </li>
}

/**
 * The live Kubernetes events of a resource and of what it created, warnings first,
 * refreshed while shown: what `kubectl describe` would add, without a cluster login.
 */
export function ResourceEventList({ applicationId, identity }: { applicationId: string; identity: Identity }) {
  const query = new URLSearchParams({ apiVersion: identity.apiVersion, kind: identity.kind, namespace: identity.namespace ?? "", name: identity.name }).toString()
  const [state, setState] = useState<{ query: string; data?: ResourceEvents; error?: unknown; loading: boolean } | null>(null)
  const [showNormal, setShowNormal] = useState(false)
  const load = useCallback(async (signal?: AbortSignal) => {
    setState((current) => ({ ...(current?.query === query ? current : { query }), loading: true }))
    try {
      const data = await api<ResourceEvents>(`/api/v1/applications/${encodeURIComponent(applicationId)}/resource-events?${query}`, { signal })
      if (!signal?.aborted) setState({ query, data, loading: false })
    } catch (error) {
      if (!signal?.aborted) setState((current) => ({ ...(current?.query === query ? current : { query }), error, loading: false }))
    }
  }, [applicationId, query])
  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(controller.signal) }, REFRESH_MS)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [load])

  const current = state?.query === query ? state : null
  const events = current?.data?.events ?? []
  const warnings = events.filter((event) => event.type === "Warning")
  const normal = events.filter((event) => event.type !== "Warning")
  return <section aria-label="Events" className="space-y-1">
    <div className="flex items-center justify-between gap-2">
      <h4 className="text-sm font-semibold">Events{events.length > 0 && <span className="font-normal text-muted-foreground"> · {warnings.length} {warnings.length === 1 ? "warning" : "warnings"}</span>}</h4>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Refresh events" title="Refresh events" loading={Boolean(current?.loading && current.data)} onClick={() => void load()}><HugeiconsIcon icon={RefreshIcon} strokeWidth={1.8} aria-hidden="true" /></Button>
    </div>
    {!current || (current.loading && !current.data && !current.error) ? <SectionLoading label="Loading events" />
      : current.error && !current.data ? <Alert tone="warning" variant="inline"><Alert.Icon /><Alert.Title>Events unavailable</Alert.Title><Alert.Description>{errorMessage(current.error)}</Alert.Description></Alert>
        : events.length === 0 ? <p className="text-sm text-muted-foreground">No events in the last hour.</p>
          : <>
            <ul className="divide-y">{(showNormal ? events : warnings).map((event, index) => <EventItem key={`${event.object.name}-${event.reason}-${event.lastSeen}-${index}`} event={event} identity={identity} />)}</ul>
            {!showNormal && warnings.length === 0 && <p className="text-sm text-muted-foreground">No warnings in the last hour.</p>}
            {normal.length > 0 && <Button type="button" variant="ghost" size="sm" className="-ms-2" onClick={() => setShowNormal((value) => !value)}>{showNormal ? "Show warnings only" : `Show ${normal.length} normal ${normal.length === 1 ? "event" : "events"}`}</Button>}
          </>}
    <p className="text-xs text-muted-foreground">Live from the cluster, including the ReplicaSets and Pods it created. Kubernetes keeps events for about an hour.{current?.data?.truncated ? " The namespace has more events than were read." : ""}</p>
  </section>
}
