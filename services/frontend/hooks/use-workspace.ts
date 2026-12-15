"use client"

import { useCallback, useEffect, useState } from "react"
import { api } from "@/lib/api"
import type { Application, ListResponse, Workspace } from "@/lib/types"
import { useWorkspaceSelection } from "@/hooks/workspace-selection"

export type WorkspaceApplication = Application & { workspaceName?: string }

export { needsAttention, isApplicationHealthy } from "@/lib/application-status"

export function useWorkspace({ includeAllApplications = false }: { includeAllApplications?: boolean } = {}) {
  const { workspaceId } = useWorkspaceSelection()
  const scope = includeAllApplications ? "*" : workspaceId
  const [loadedScope, setLoadedScope] = useState<string | null>(null)
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [applications, setApplications] = useState<WorkspaceApplication[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown | null>(null)
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => {
    setLoading(true)
    setVersion((value) => value + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const loadApplications = (id: string) =>
          api<ListResponse<Application>>(
            `/api/v1/applications?workspaceId=${encodeURIComponent(id)}`,
            { signal: controller.signal }
          ).then((response) => response.items)
        // The selected workspace is known up front, so its applications load
        // alongside the workspace list instead of waiting for it.
        const early = !includeAllApplications && workspaceId ? loadApplications(workspaceId) : null
        early?.catch(() => {})
        const result = await api<ListResponse<Workspace>>("/api/v1/workspaces", {
          signal: controller.signal,
        })
        const selected = includeAllApplications
          ? result.items
          : result.items.filter((workspace) => workspace.id === workspaceId)
        const grouped = await Promise.all(
          selected.map(async (workspace) => {
            const items = early && workspace.id === workspaceId ? await early : await loadApplications(workspace.id)
            return items.map((app) => ({
              ...app,
              workspaceName: workspace.name,
            }))
          })
        )
        if (!controller.signal.aborted) {
          setWorkspaces(result.items)
          setApplications(grouped.flat())
          setError(null)
          setLoadedScope(scope)
        }
      } catch (cause) {
        if (!controller.signal.aborted) { setError(cause); setApplications([]); setLoadedScope(scope) }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    let refreshing = false
    void load()
    const timer = window.setInterval(() => {
      if (refreshing || document.visibilityState === "hidden") return
      refreshing = true
      void load().finally(() => { refreshing = false })
    }, 5000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [version, workspaceId, includeAllApplications, scope])
  const updateApplication = useCallback((app: WorkspaceApplication) => { setApplications(current => current.map(item => item.id === app.id ? { ...item, ...app } : item)) }, [])
  return { workspaces, applications: includeAllApplications ? applications : applications.filter(app => app.workspaceId === workspaceId), loading: loading || loadedScope !== scope, error: loadedScope === scope ? error : null, refresh, updateApplication }
}
