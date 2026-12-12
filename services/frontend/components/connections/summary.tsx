"use client"

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react"
import Link from "next/link"
import type {
  Cluster,
  GitSource,
  KubernetesPermissionTest,
  NamespaceBinding,
  ListResponse,
} from "@/lib/types"
import { api, APIError } from "@/lib/api"
import { Button } from "@/components/panelui/button"
import { Disclosure } from "@/components/ui/collapsible"

type GitCheck = { status: "ok" | "failed"; testedAt: string; commit: string }
type App = {
  id: string
  name: string
  sourceId: string
  clusterId: string
  revision: string
  namespaces?: NamespaceBinding[]
}
export type Summary = {
  legacy?: boolean
  profileLinks?: { credentialId: string; name: string }[]
  statusLinks?: { credentialId: string; appId: string }[]
  apps: App[]
  git: Record<string, { webhook: boolean | null; tests: GitCheck[] }>
  clusters: Record<
    string,
    {
      defaultId?: string
      online: boolean | null
      checks?: { namespace: string; result: string; checkedAt: string }[]
      bindings: {
        namespace: string
        credentialId?: string
        result?: string
        checkedAt?: string
      }[]
    }
  >
}
const Context = createContext<{ data?: Summary; refresh: () => void }>({
  refresh: () => {},
})
export const useConnections = () => useContext(Context)

// During a rolling upgrade the previous server exposes only individual inventories.
async function loadSummary(
  workspaceId: string,
  signal: AbortSignal
): Promise<Summary> {
  const request = <T,>(path: string) =>
    api<T>(`/api/v1/${path}?workspaceId=${encodeURIComponent(workspaceId)}`, {
      signal,
    })
  try {
    return await request<Summary>("connection-summary")
  } catch (error) {
    if (!(error instanceof APIError) || error.status !== 404) throw error
  }
  const [apps, sources, targets] = await Promise.all([
    request<ListResponse<App>>("applications"),
    request<ListResponse<GitSource>>("git-sources"),
    request<ListResponse<Cluster>>("clusters"),
  ])
  const result: Summary = {
    apps: apps.items,
    git: {},
    clusters: {},
    legacy: true,
  }
  await Promise.all(
    sources.items.map(async (source) => {
      const webhook = await request<{ configured: boolean }>(
        `git-sources/${source.id}/push-webhook`
      ).catch(() => null)
      result.git[source.id] = {
        tests: [],
        webhook: webhook?.configured ?? null,
      }
    })
  )
  for (const cluster of targets.items) {
    const path = "clusters/" + cluster.id + "/"
    const [bindings, tests, credential, agent] = await Promise.all([
      request<ListResponse<NamespaceBinding>>(path + "bindings"),
      request<ListResponse<KubernetesPermissionTest>>(path + "tests"),
      request<{ credentialId?: string }>(path + "workspace-credential"),
      cluster.connectionMode === "agent"
        ? request<{ online: boolean }>(path + "agent").catch(() => null)
        : null,
    ])
    result.clusters[cluster.id] = {
      defaultId: credential.credentialId,
      online: agent?.online ?? null,
      checks: tests.items.map((t) => ({
        namespace: t.namespace,
        result: t.report.status,
        checkedAt: t.checkedAt,
      })),
      bindings: bindings.items,
    }
  }
  return result
}

export function ConnectionProvider({
  workspaceId,
  section,
  children,
}: {
  workspaceId: string
  section: string
  children: ReactNode
}) {
  const [data, setData] = useState<Summary>()
  const [failed, setFailed] = useState(false)
  const [version, setVersion] = useState(0)
  const refresh = () => setVersion((n) => n + 1)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      try {
        const next = await loadSummary(workspaceId, signal)
        for (const target of Object.values(next.clusters)) {
          const checks = new Map(
            target.checks?.map((test) => [test.namespace, test])
          )
          target.bindings = target.bindings.map((binding) => ({
            ...binding,
            ...checks.get(binding.namespace),
          }))
        }
        if (!signal.aborted) {
          setData(next)
          setFailed(false)
        }
      } catch {
        if (!signal.aborted) {
          setData(undefined)
          setFailed(true)
        }
      }
    }
    void load()
    const timer = setInterval(() => {
      if (!document.hidden && section === "overview") void load()
    }, 60000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [workspaceId, version, section])
  return (
    <Context.Provider value={{ data, refresh }}>
      {failed && (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        >
          Usage and test history unavailable.
          <Button size="sm" variant="outline" onClick={refresh}>
            Retry
          </Button>
        </div>
      )}
      {children}
    </Context.Provider>
  )
}

export function LinkedApps({ apps }: { apps?: App[] }) {
  if (!apps?.length) return null
  return (
    <Disclosure
      summary={`${apps.length} linked application${apps.length === 1 ? "" : "s"}`}
    >
      <ul className="divide-y">
        {apps.map((app) => (
          <li
            key={app.id}
            className="flex flex-wrap justify-between gap-2 py-2 text-sm [overflow-wrap:anywhere]"
          >
            <Link
              href={`/applications/${app.id}`}
              className="font-medium hover:underline"
            >
              {app.name}
            </Link>
            <code className="text-xs text-muted-foreground">
              {app.revision}
            </code>
          </li>
        ))}
      </ul>
    </Disclosure>
  )
}
