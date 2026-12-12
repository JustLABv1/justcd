"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { Card } from "@/components/panelui/card"
import { Badge } from "@/components/panelui/badge"
import { SettingsSection } from "@/components/settings/settings-section"
import { BarChart } from "@/components/charts/bar-chart"
import { Bar } from "@/components/charts/bar"
import { BarXAxis } from "@/components/charts/bar-x-axis"
import { ChartTooltip, TooltipContent } from "@/components/charts/tooltip"
import { api } from "@/lib/api"
import type {
  Cluster,
  Credential,
  GitSource,
  WorkspaceConnectionShare,
  ListResponse,
} from "@/lib/types"
import { useConnections } from "./summary"

export function ConnectionsOverview({
  workspaceId,
  sources,
  clusters,
  credentials,
}: {
  workspaceId: string
  sources: GitSource[]
  clusters: Cluster[]
  credentials: Credential[]
}) {
  const { data } = useConnections()
  const [shares, setShares] = useState<WorkspaceConnectionShare[] | null>()
  const [now] = useState(() => Date.now())
  useEffect(() => {
    const controller = new AbortController()
    api<ListResponse<WorkspaceConnectionShare>>(
      `/api/v1/workspace-connection-shares?workspaceId=${workspaceId}`,
      { signal: controller.signal }
    )
      .then((result) => setShares(result.items))
      .catch(() => {
        if (!controller.signal.aborted) setShares(null)
      })
    return () => controller.abort()
  }, [workspaceId])
  const base = `/workspaces/${workspaceId}/connections/`
  const pending =
    shares?.filter(
      (s) => s.targetWorkspaceId === workspaceId && s.status === "pending"
    ) ?? []
  const issues: { name: string; reason: string; path: string }[] = []
  const events: { name: string; at: string; label: string; path: string }[] = []
  for (const source of sources) {
    const tests = data?.git[source.id]?.tests ?? []
    const path = "git-sources?sourceId=" + source.id
    if (tests[0]?.status === "failed")
      issues.push({ name: source.name, reason: "Git test failed", path })
    for (const test of tests)
      events.push({
        name: source.name,
        at: test.testedAt,
        label: test.status === "ok" ? "Git reachable" : "Git test failed",
        path,
      })
  }
  for (const cluster of clusters) {
    const status = data?.clusters[cluster.id]
    const path = "clusters?clusterId=" + cluster.id
    if (!status) continue
    const checks = status.checks ?? status.bindings
    const problems = checks.filter((b) => b.result && b.result !== "passed")
    if (status.online === false)
      issues.push({ name: cluster.name, reason: "Agent offline", path })
    if (!status.bindings.length)
      issues.push({ name: cluster.name, reason: "No namespace access", path })
    if (problems.length)
      issues.push({
        name: cluster.name,
        reason:
          problems.length === 1
            ? `Review permissions · ${problems[0].namespace}`
            : `${problems.length} checks need review`,
        path,
      })
    for (const binding of checks)
      if (binding.checkedAt)
        events.push({
          name: cluster.name + " / " + binding.namespace,
          at: binding.checkedAt,
          label:
            binding.result === "partial"
              ? "Some permissions missing"
              : (binding.result ?? "Checked"),
          path,
        })
  }
  const due = credentials.filter(
    (c) => c.expiresAt && Date.parse(c.expiresAt) <= now + 30 * 86400000
  )
  for (const c of due)
    issues.push({
      name: c.name,
      reason:
        Date.parse(c.expiresAt!) <= now ? "Expired" : "Expires within 30 days",
      path: "credentials?credentialId=" + c.id,
    })
  for (const share of shares ?? []) {
    const incoming = share.targetWorkspaceId === workspaceId
    events.push({
      name: share.resourceName,
      at: share.createdAt,
      label: incoming ? "Offer received" : "Offer sent",
      path: "shares",
    })
    if (share.acceptedAt)
      events.push({
        name: share.resourceName,
        at: share.acceptedAt,
        label: "Access accepted",
        path: "shares",
      })
  }
  for (const offer of pending)
    issues.push({
      name: offer.resourceName,
      reason: "Incoming offer",
      path: "shares",
    })
  const cards = [
    [
      "Git sources",
      sources.length,
      data?.legacy
        ? "Open to test access"
        : data
          ? sources.filter((s) => data.git[s.id]?.tests.length).length +
            " tested"
          : "Test history pending",
      "git-sources",
    ],
    [
      "Kubernetes",
      clusters.length,
      data
        ? Object.values(data.clusters).reduce(
            (n, c) => n + c.bindings.length,
            0
          ) + " namespaces"
        : "Access details pending",
      "clusters",
    ],
    [
      "Credentials",
      credentials.length,
      due.length + " expired or due soon",
      "credentials",
    ],
    [
      "Sharing",
      shares?.filter((s) => s.status === "accepted").length ?? "—",
      shares
        ? pending.length + " incoming offers"
        : shares === null
          ? "Offers unavailable"
          : "Loading offers…",
      "shares",
    ],
  ] as const
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(now)
    date.setDate(date.getDate() - 6 + i)
    const day = date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    })
    const tests = events.filter(
      (e) =>
        e.label.startsWith("Git ") &&
        new Date(e.at).toDateString() === date.toDateString()
    )
    const passed = tests.filter((e) => e.label === "Git reachable").length
    return { day, passed, failed: tests.length - passed }
  })
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([label, count, detail, path]) => (
          <Card
            key={path}
            size="sm"
            render={<Link href={base + path} />}
            className="transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Card.Content className="space-y-1">
              <h3 className="text-sm font-medium">{label}</h3>
              <p className="text-2xl font-semibold tabular-nums">{count}</p>
              <p className="text-xs text-muted-foreground">{detail}</p>
            </Card.Content>
          </Card>
        ))}
      </div>
      {issues.length > 0 && (
        <SettingsSection title="Needs attention">
          <ul className="divide-y">
            {issues.map((item) => (
              <li key={item.path + item.name + item.reason}>
                <Link
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm [overflow-wrap:anywhere] hover:underline"
                  href={base + item.path}
                >
                  {item.name}
                  <Badge variant="warning" className="max-w-full whitespace-normal text-left">{item.reason}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        </SettingsSection>
      )}
      {days.some((d) => d.passed + d.failed) && (
        <SettingsSection
          title="Git checks · Last 7 days"
          description="Up to 30 checks per repository since its last configuration change."
        >
          <div className="flex flex-wrap gap-2 px-4 pt-4">
            <Badge variant="success">
              {days.reduce((n, d) => n + d.passed, 0)} passed
            </Badge>
            <Badge variant="destructive">
              {days.reduce((n, d) => n + d.failed, 0)} failed
            </Badge>
          </div>
          <div className="h-40 px-4 pb-3">
            <BarChart
              data={days}
              xDataKey="day"
              stacked
              className="h-full"
              aspectRatio="auto"
              animationDuration={0}
              margin={{ top: 12, bottom: 32, left: 12, right: 12 }}
            >
              <Bar
                dataKey="passed"
                fill="var(--success)"
                lineCap={2}
                animate={false}
              />
              <Bar
                dataKey="failed"
                fill="var(--destructive)"
                lineCap={2}
                animate={false}
              />
              <BarXAxis maxLabels={{ base: 3, sm: 7 }} />
              <ChartTooltip
                showDots={false}
                content={({ point }) => (
                  <TooltipContent
                    title={String(point.day)}
                    rows={["passed", "failed"].map((key) => ({
                      label: key,
                      value: String(point[key]),
                      color:
                        key === "passed"
                          ? "var(--success)"
                          : "var(--destructive)",
                    }))}
                  />
                )}
              />
            </BarChart>
          </div>
        </SettingsSection>
      )}
      <SettingsSection title="Recent activity">
        {events.length ? (
          <ul className="divide-y">
            {events
              .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
              .slice(0, 8)
              .map((e) => (
                <li key={e.path + e.at + e.name + e.label}>
                  <Link
                    href={base + e.path}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm [overflow-wrap:anywhere] hover:underline"
                  >
                    {e.name}
                    <span className="text-xs text-muted-foreground">
                      {e.label} · {new Date(e.at).toLocaleString()}
                    </span>
                  </Link>
                </li>
              ))}
          </ul>
        ) : (
          <p className="p-4 text-sm text-muted-foreground">
            {data
              ? "Run a Git or namespace test to see results here."
              : "Waiting for check history."}
          </p>
        )}
      </SettingsSection>
    </div>
  )
}
