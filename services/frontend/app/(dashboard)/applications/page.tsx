"use client"

import { Suspense, useMemo, type ReactNode } from "react"
import { useSyncHistory } from "@/hooks/use-sync-history"
import { useSearchParams } from "next/navigation"
import { ApplicationCollection } from "@/components/application-collection"
import { Add01Icon, GitBranchIcon, Layers01Icon, PackageIcon } from "@hugeicons/core-free-icons"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { TapMenu } from "@/components/panelui/tap-menu"
import { PageHeading } from "@/components/ui-kit"
import {
  CollectionSkeleton,
  LoadError,
} from "@/components/workspace-ui"
import { useClusterStatuses } from "@/hooks/use-cluster-statuses"
import { useWorkspace } from "@/hooks/use-workspace"
import { useWorkspaceSelection } from "@/hooks/workspace-selection"

export default function ApplicationsPage() {
  return (
    <Suspense fallback={<CollectionSkeleton />}>
      <ApplicationsContent />
    </Suspense>
  )
}

function ApplicationsContent() {
  const { workspaces, applications, loading, error, refresh, updateApplication } = useWorkspace()
  const { workspaceId, workspace } = useWorkspaceSelection()
  const canCreate = Boolean(workspace && workspace.role !== "viewer")
  const createHref = `/applications/new?workspaceId=${encodeURIComponent(workspaceId)}`
  const syncHistory = useSyncHistory("workspaces", workspaceId)
  const activity = useMemo(() => Object.fromEntries((syncHistory.result.history?.applications ?? []).map((item) => [item.applicationId, item])), [syncHistory.result.history])
  const clusterStatuses = useClusterStatuses(workspaces.filter((workspace) => workspace.id === workspaceId).map((workspace) => workspace.id))
  const searchParams = useSearchParams()
  const initialFilter = ["attention", "down", "waiting", "check", "synced", "other", "paused"].includes(
    searchParams.get("status") ?? ""
  )
    ? searchParams.get("status")!
    : "all"
  const renderHeader = (viewMenu?: ReactNode) => (
      <PageHeading
        title="Applications"
        description="Deployments in the selected workspace, from Git revision to running workload."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {viewMenu}
            {canCreate && <TapMenu variant="stack">
              <TapMenu.Trigger appearance="button">
                <HugeiconsIcon icon={Add01Icon} strokeWidth={2} data-slot="tap-menu-glyph" aria-hidden="true" />
                New
              </TapMenu.Trigger>
              <TapMenu.Content side="bottom" align="end" className="max-w-[calc(100dvw-2rem)]">
                <TapMenu.Item icon={<HugeiconsIcon icon={PackageIcon} aria-hidden="true" />} description="Publish a ready-made profile" render={<Link href={workspaceId ? `/applications/publish?workspaceId=${encodeURIComponent(workspaceId)}` : "/applications/publish"} />}>
                  From a template
                </TapMenu.Item>
                <TapMenu.Item icon={<HugeiconsIcon icon={GitBranchIcon} aria-hidden="true" />} description="Manifests from a repository" render={<Link href={workspaceId ? `/applications/new?workspaceId=${encodeURIComponent(workspaceId)}` : "/workspaces"} />}>
                  From Git
                </TapMenu.Item>
                <TapMenu.Item icon={<HugeiconsIcon icon={Layers01Icon} aria-hidden="true" />} description="One config, many targets" render={<Link href={workspaceId ? `/application-groups/new?workspaceId=${encodeURIComponent(workspaceId)}` : "/workspaces"} />}>
                  Deployment group
                </TapMenu.Item>
              </TapMenu.Content>
            </TapMenu>}
          </div>
        }
      />
  )
  return (
    <>
      {error ? (
        <>{renderHeader()}<LoadError error={error} retry={refresh} /></>
      ) : loading ? (
        <>{renderHeader()}<CollectionSkeleton /></>
      ) : (
        <ApplicationCollection
          key={`${workspaceId}:${initialFilter}`}
          renderHeader={renderHeader}
          canCreate={canCreate}
          createHref={createHref}
          activity={activity}
          initialFilter={initialFilter}
          applications={applications}
          onApplicationUpdated={updateApplication}
          workspaces={workspaces}
          clusterStatuses={clusterStatuses}
        />
      )}
    </>
  )
}
