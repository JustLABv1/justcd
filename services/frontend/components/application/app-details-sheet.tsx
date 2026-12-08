"use client"

import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowRight01Icon, InformationCircleIcon } from "@hugeicons/core-free-icons"
import { ProfileVersionNotice } from "@/components/applications/profile-version-notice"
import { EnvironmentSummary } from "@/components/application/environment-summary"
import { HealthGateSummary } from "@/components/application/health-gate-summary"
import { Button } from "@/components/panelui/button"
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/panelui/sheet"
import { Disclosure } from "@/components/ui/collapsible"
import type { Application } from "@/lib/types"

const rendererLabels: Record<string, string> = { yaml: "YAML", kustomize: "Kustomize", helm: "Helm" }
const syncPolicyLabels: Record<string, string> = { auto: "Auto", "auto-safe": "Auto-safe", manual: "Manual" }

/** Source, destination and policy of the application, opened from the page header. */
export function AppDetailsSheet({ application, open, onOpenChange, canUpgradeProfile, onConfigure, onOpenHistory }: {
  application: Application
  open: boolean
  onOpenChange: (open: boolean) => void
  canUpgradeProfile: boolean
  onConfigure: () => void
  onOpenHistory: () => void
}) {
  const rows: [string, React.ReactNode][] = [
    ["Revision", <span key="r" className="font-medium">{application.revision}</span>],
    ["Deployed commit", application.lastSyncedRevision ? <span key="c" className="font-mono" title={application.lastSyncedRevision}>{application.lastSyncedRevision.slice(0, 12)}</span> : <span key="c" className="text-muted-foreground">Not synced yet</span>],
    ["Path", <span key="p" className="break-all font-mono text-xs">{application.manifestPath || "/"}</span>],
    ["Renderer", rendererLabels[application.renderer] ?? application.renderer],
    ...(application.renderer === "helm" && application.helmReleaseName ? [["Helm release", application.helmReleaseName] as [string, string]] : []),
    ["Cluster", application.clusterName || application.clusterId],
    [application.namespaces.length === 1 ? "Namespace" : "Namespaces", application.namespaces.map((binding) => binding.namespace).join(", ") || "none"],
    ["Sync policy", <>{syncPolicyLabels[application.syncPolicy] ?? application.syncPolicy}{application.autoSyncPaused ? <span className="text-muted-foreground"> · paused</span> : null}</>],
    ["Retry", application.retryPolicy.enabled ? `Up to ${application.retryPolicy.maxAttempts} attempts` : "Off"],
    ...(application.repositoryConfigurationId ? [["Managed by", `Git${application.configurationCommit ? ` · ${application.configurationCommit.slice(0, 7)}` : ""}`] as [string, string]] : []),
    ["Created", new Date(application.createdAt).toLocaleString()],
  ]
  return <Sheet side="right" open={open} onOpenChange={onOpenChange}>
    <SheetContent className="flex w-full max-w-lg flex-col">
      <SheetHeader className="shrink-0 px-5 pt-5 pb-3">
        <SheetTitle className="flex items-center gap-2"><HugeiconsIcon icon={InformationCircleIcon} strokeWidth={1.8} className="size-4 text-muted-foreground" aria-hidden="true" />Application details</SheetTitle>
        <SheetDescription>Where {application.name} comes from, where it is deployed, and how it is synced.</SheetDescription>
      </SheetHeader>
      <SheetBody className="space-y-6 px-5 pt-3 pb-6">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
          {rows.map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="break-words">{value}</dd></div>)}
        </dl>
        {application.publishingProfile && <div className="border-t pt-4"><ProfileVersionNotice application={application} canUpgrade={canUpgradeProfile} compact /></div>}
        {application.repositoryConfigurationId && <>
          <HealthGateSummary applicationId={application.id} onOpenActivity={() => { onOpenChange(false); onOpenHistory() }} />
          <EnvironmentSummary applicationId={application.id} />
          <Disclosure summary="Application definition">
            <p className="text-sm break-all text-muted-foreground">{application.configurationPath}</p>
            <Button variant="outline" size="sm" className="mt-2" nativeButton={false} render={<Link href={`/workspaces/${application.workspaceId}/connections/git-sources`} />}>Repository discovery settings</Button>
          </Disclosure>
        </>}
        <Button variant="outline" onClick={() => { onOpenChange(false); onConfigure() }}>Configure<HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} data-icon="inline-end" aria-hidden="true" /></Button>
      </SheetBody>
    </SheetContent>
  </Sheet>
}
