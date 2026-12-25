"use client"

import { selectedWorkspaceId } from "@/lib/publishing"
import { deliveryWorkspace } from "@/lib/delivery-workspace"
import { ConnectionNotice } from "@/components/applications/connection-notice"

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { HelmChartFields } from "@/components/applications/helm-chart-source"
import { Button } from "@/components/panelui/button"
import { Input } from "@/components/panelui/input"
import { Checkbox } from "@/components/panelui/checkbox"
import { Label } from "@/components/panelui/label"
import { Textarea } from "@/components/panelui/textarea"
import { Disclosure } from "@/components/ui/collapsible"
import { EmptyState, PageHeading } from "@/components/ui-kit"
import { PanelCheckboxCard, PanelField, PanelKustomizeOptions, PanelSelect, PanelCheckboxRow, PanelWizard, PanelWizardFooter, ReviewGroup } from "@/components/applications/panel-wizard"
import { useWizard } from "@/components/applications/wizard"
import { ChoiceCards } from "@/components/panelui/choice-cards"
import { HugeiconsIcon } from "@hugeicons/react"
import { SecurityCheckIcon } from "@hugeicons/core-free-icons"
import { ErrorNotice } from "@/components/workspace-ui"
import { useToast } from "@/components/toast-provider"
import { api, apiPost, errorMessage } from "@/lib/api"
import type { HelmChartSource, Application, Cluster, GitSource, ListResponse, NamespaceBinding, Workspace } from "@/lib/types"

export default function NewApplicationPage() {
  const router = useRouter()
  const toast = useToast()
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [loadedWorkspace, setLoadedWorkspace] = useState("")
  const [loadedCluster, setLoadedCluster] = useState("")
  const [clusters, setClusters] = useState<Cluster[]>([])
  const [workspaceId, setWorkspaceId] = useState("")
  const [clusterId, setClusterId] = useState("")
  const [sources, setSources] = useState<GitSource[]>([])
  const [bindings, setBindings] = useState<NamespaceBinding[]>([])
  const [sourceId, setSourceId] = useState("")
  const [namespaces, setNamespaces] = useState<string[]>([])
  const [namespaceHelmValues, setNamespaceHelmValues] = useState<Record<string, { files: string[]; yaml: string }>>({})
  const [namespaceManifestPaths, setNamespaceManifestPaths] = useState<Record<string, string>>({})
  const [name, setName] = useState("")
  const [revision, setRevision] = useState("main")
  const [helmChart, setHelmChart] = useState<HelmChartSource | null>(null)
  const [manifestPath, setManifestPath] = useState("deploy/")
  const [renderer, setRenderer] = useState("yaml")
  const [kustomizeHelmEnabled, setKustomizeHelmEnabled] = useState(false)
  const [kustomizeNamespaceOverride, setKustomizeNamespaceOverride] = useState(false)
  const [targetManifestPath, setTargetManifestPath] = useState("")
  const [helmValuesFiles, setHelmValuesFiles] = useState("")
  const [helmValuesYaml, setHelmValuesYaml] = useState("")
  const [createNamespaces, setCreateNamespaces] = useState(false)
  const [syncPolicy, setSyncPolicy] = useState("manual")
  const [pollSeconds, setPollSeconds] = useState("300")
  const [retryPolicy, setRetryPolicy] = useState({ enabled: true, maxAttempts: 5, initialDelaySeconds: 5, maxDelaySeconds: 300, jitterPercent: 20 })
  const [error, setError] = useState<unknown | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [workspaceNotice, setWorkspaceNotice] = useState("")
  const [clusterNotice, setClusterNotice] = useState("")
  const errorRef = useRef<HTMLDivElement>(null)
  const wizard = useWizard(5, "new-app")

  useEffect(() => { if (error) errorRef.current?.scrollIntoView({ block: "nearest" }) }, [error])

  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    const queryWorkspace = query.get("workspaceId") || selectedWorkspaceId()
    let active = true
    api<ListResponse<Workspace>>("/api/v1/workspaces").then((workspaceResult) => {
      if (!active) return
      if (query.get("revision")) setRevision(query.get("revision")!)
      if (query.get("manifestPath")) setManifestPath(query.get("manifestPath")!)
      if (query.get("name")) setName(query.get("name")!)
      const { writable, id } = deliveryWorkspace(workspaceResult.items, queryWorkspace)
      setWorkspaces(writable)
      if (queryWorkspace && !id) setWorkspaceNotice("The requested workspace is unavailable or read-only. Choose a workspace where you can deploy.")
      setWorkspaceId(id)
    }).catch((cause) => active && setError(cause)).finally(() => active && setLoading(false))
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!workspaceId) return
    let active = true
    Promise.all([
      api<ListResponse<GitSource>>(`/api/v1/git-sources?workspaceId=${encodeURIComponent(workspaceId)}`),
      api<ListResponse<Cluster>>(`/api/v1/clusters?workspaceId=${encodeURIComponent(workspaceId)}`),
    ]).then(([sourceList, clusterList]) => {
      if (!active) return
      setLoadedWorkspace(workspaceId)
      setSources(sourceList.items)
      const preferredSource = new URLSearchParams(window.location.search).get("sourceId")
      setSourceId(sourceList.items.find(source => source.id === preferredSource)?.id ?? sourceList.items[0]?.id ?? "")
      setClusters(clusterList.items)
      setClusterId(clusterList.items[0]?.id ?? "")
      setError(null)
    }).catch((cause) => active && setError(cause))
    return () => { active = false }
  }, [workspaceId])

  useEffect(() => {
    if (!workspaceId || !clusterId) return
    let active = true
    api<ListResponse<NamespaceBinding>>(`/api/v1/clusters/${encodeURIComponent(clusterId)}/bindings?workspaceId=${encodeURIComponent(workspaceId)}`).then((result) => {
      if (!active) return
      setLoadedCluster(clusterId)
      setBindings(result.items)
      setNamespaces((current) => current.filter((namespace) => result.items.some((item) => item.namespace === namespace)))
      setNamespaceHelmValues((current) => Object.fromEntries(Object.entries(current).filter(([namespace]) => result.items.some((item) => item.namespace === namespace))))
      setNamespaceManifestPaths((current) => Object.fromEntries(Object.entries(current).filter(([namespace]) => result.items.some((item) => item.namespace === namespace))))
    }).catch((cause) => active && setError(cause))
    return () => { active = false }
  }, [workspaceId, clusterId])

  const selectedWorkspace = useMemo(() => workspaces.find((workspace) => workspace.id === workspaceId), [workspaces, workspaceId])

  // A namespace not in the list yet: an owner can grant the workspace access to it from here, and it
  // is created on the cluster with the plan when "Create the selected namespaces" is on.
  const [newNamespace, setNewNamespace] = useState("")
  const [addingNamespace, setAddingNamespace] = useState(false)
  const [namespaceAddError, setNamespaceAddError] = useState("")
  async function addNamespace() {
    const namespace = newNamespace.trim()
    if (!/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(namespace)) { setNamespaceAddError("Use lowercase letters, numbers and dashes, up to 63 characters."); return }
    if (bindings.some((binding) => binding.namespace === namespace)) { setNamespaceAddError(""); setNewNamespace(""); if (!namespaces.includes(namespace)) setNamespaces((current) => [...current, namespace]); return }
    setAddingNamespace(true)
    setNamespaceAddError("")
    try {
      const binding = await apiPost<NamespaceBinding>(`/api/v1/clusters/${encodeURIComponent(clusterId)}/bindings`, { workspaceId, namespace })
      setBindings((current) => [...current, binding].sort((a, b) => a.namespace.localeCompare(b.namespace)))
      setNamespaces((current) => [...current, binding.namespace])
      setNamespaceHelmValues((current) => ({ ...current, [binding.namespace]: { files: [], yaml: "" } }))
      setNamespaceManifestPaths((current) => ({ ...current, [binding.namespace]: "" }))
      setCreateNamespaces(true)
      setNewNamespace("")
    } catch (cause) {
      setNamespaceAddError(errorMessage(cause))
    } finally {
      setAddingNamespace(false)
    }
  }

  // A missing choice is shown under the control that needs it, not as a page error, and only while
  // it is still missing: choosing something removes it.
  const [missing, setMissing] = useState<{ field: "workspace" | "source" | "cluster" | "namespaces"; message: string } | null>(null)
  const stillMissing = { workspace: !workspaceId, source: !sourceId, cluster: !clusterId, namespaces: !namespaces.length }
  const missingText = (field: NonNullable<typeof missing>["field"]) => missing?.field === field && stillMissing[field] ? <p role="alert" className="mt-2 text-sm text-destructive">{missing.message}</p> : null

  function missingSelection(step: number) {
    const next = step === 1 ? (!workspaceId ? { field: "workspace" as const, message: "Choose a workspace." } : !sourceId ? { field: "source" as const, message: sources.length ? "Choose a Git source." : "A Git connection is required to continue." } : null)
      : step === 3 ? (!clusterId ? { field: "cluster" as const, message: clusters.length ? "Choose a cluster." : "A cluster connection is required to continue." } : !namespaces.length ? { field: "namespaces" as const, message: "Select at least one namespace to deploy to." } : null) : null
    setMissing(next)
    if (next) window.setTimeout(() => document.getElementById(next.field === "namespaces" ? `new-app-ns-${bindings[0]?.namespace}` : next.field)?.focus(), 0)
    return !next
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!wizard.isLast) { if (wizard.next(missingSelection)) setError(null); return }
    if (!wizard.validateAll()) return
    setError(null)
    if (!workspaceId || !sourceId || !clusterId || !namespaces.length) { setError(new Error("Choose a workspace, Git source, cluster, and at least one namespace.")); return }
    setBusy(true)
    try {
      const app = await apiPost<Application>("/api/v1/applications", {
        workspaceId, name, sourceId, revision, manifestPath, renderer, helmChart: renderer === "helm" ? helmChart : null,
        kustomizeHelmEnabled: renderer === "kustomize" && kustomizeHelmEnabled,
        kustomizeNamespaceOverride: renderer === "kustomize" && kustomizeNamespaceOverride,
        targetManifestPath: renderer === "kustomize" ? targetManifestPath : "",
        namespaceManifestPaths: renderer === "kustomize" ? Object.fromEntries(namespaces.reduce<[string, string][]>((entries, namespace) => {
          const path = namespaceManifestPaths[namespace]?.trim() ?? ""
          if (path) entries.push([namespace, path])
          return entries
        }, [])) : {},
        helmValuesFiles: renderer === "helm" ? helmValuesFiles.split("\n").map((line) => line.trim()).filter(Boolean) : [],
        helmValuesYaml: renderer === "helm" ? helmValuesYaml : "",
        namespaceHelmValues: renderer === "helm" ? Object.fromEntries(namespaces.map((namespace) => [namespace, namespaceHelmValues[namespace] ?? { files: [], yaml: "" }])) : {},
        clusterId, namespaces, createNamespaces, syncPolicy, pollSeconds: Number(pollSeconds), retryPolicy,
      })
      toast.success("Application created.")
      router.push(`/applications/${app.id}`)
    } catch (cause) { setError(cause) } finally { setBusy(false) }
  }

  const clusterName = clusters.find((cluster) => cluster.id === clusterId)?.name ?? clusterId
  const sourceName = sources.find((source) => source.id === sourceId)?.name ?? sourceId
  const rendererLabel = renderer === "helm" ? "Helm template" : renderer === "kustomize" ? "Kustomize build" : "Plain YAML / JSON"

  const policyLabel = syncPolicy === "auto" ? "Auto" : syncPolicy === "auto-safe" ? "Auto-safe" : "Manual"
  const titles = ["Source", "Renderer", "Cluster & namespaces", "Sync policy", "Review"]
  const listHref = workspaceId ? `/applications?workspaceId=${encodeURIComponent(workspaceId)}` : "/applications"

  if (!loading && !error && !workspaces.length) return <EmptyState title="No writable workspace" description="Create a workspace or ask a workspace owner for the deployer role." href="/" action="Back to overview" />

  return <>
    <PageHeading title="New application" description="Point JustCD at a Git revision and choose where it deploys. Nothing changes in the cluster until you review a plan." />
    <form className="min-w-0" onSubmit={submit} noValidate>
      <PanelWizard step={wizard.step} onStepChange={wizard.setStep} idPrefix="new-app" notice={<div ref={errorRef}>{error != null && <ErrorNotice error={error} />}</div>} steps={[
        { title: "Source", description: "The repository and revision this application deploys from.", summary: name ? `${name} @ ${revision}` : sourceName, content: <div className="grid min-w-0 gap-5 sm:grid-cols-2 [&>*]:min-w-0">
          <PanelField label="Workspace" className="sm:col-span-2"><PanelSelect id="workspace" value={workspaceId} onValueChange={(value) => { if (value === workspaceId) return; setWorkspaceNotice(""); if (sourceId || clusterId || namespaces.length) setWorkspaceNotice("Git source, cluster and namespace selections were reset for the new workspace."); setLoadedWorkspace(""); setLoadedCluster(""); setWorkspaceId(value); setSourceId(""); setSources([]); setClusterId(""); setClusters([]); setBindings([]); setNamespaces([]); setNamespaceHelmValues({}); setNamespaceManifestPaths({}); setTargetManifestPath("") }} placeholder="Select workspace" items={workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))} />{missingText("workspace")}</PanelField>
          <PanelField label="Git source" className="sm:col-span-2" hint={sources.find((source) => source.id === sourceId)?.repositoryUrl}><PanelSelect id="source" value={sourceId} onValueChange={(value) => { setSourceId(value); setWorkspaceNotice("") }} placeholder="Select source" items={sources.map((source) => ({ value: source.id, label: source.name, description: source.repositoryUrl }))} />{missingText("source")}</PanelField>
          {workspaceId && loadedWorkspace === workspaceId && !sources.length && selectedWorkspace && <ConnectionNotice workspace={selectedWorkspace} kind="Git source" />}
          {workspaceNotice && <p role="status" className="text-sm text-muted-foreground sm:col-span-2">{workspaceNotice}</p>}
          <PanelField label="Application name" hint="Lowercase letters, numbers, dots and dashes."><Input id="name" placeholder="billing-api" value={name} onChange={(event) => setName(event.target.value)} required pattern="[a-z0-9](?:[a-z0-9.\-]{0,61}[a-z0-9])?" /></PanelField>
          <PanelField label="Git revision" hint="Branch, tag or commit. JustCD pins the reviewed SHA."><Input id="revision" placeholder="main" value={revision} onChange={(event) => setRevision(event.target.value)} required className="font-mono" /></PanelField>
        </div> },
        { title: "Renderer", description: "How the repository path becomes Kubernetes manifests.", summary: rendererLabel, content: <div className="grid min-w-0 gap-5 sm:grid-cols-2 [&>*]:min-w-0">
          <ChoiceCards columns={1} className="sm:col-span-2 sm:grid-cols-3" aria-label="Renderer" value={renderer} onValueChange={(next) => { if (next) setRenderer(next) }}>
            <ChoiceCards.Item value="yaml"><ChoiceCards.Label>Plain YAML</ChoiceCards.Label><ChoiceCards.Description>Apply the manifests in a directory as they are.</ChoiceCards.Description></ChoiceCards.Item>
            <ChoiceCards.Item value="kustomize"><ChoiceCards.Label>Kustomize</ChoiceCards.Label><ChoiceCards.Description>Build a base with overlays per cluster or namespace.</ChoiceCards.Description></ChoiceCards.Item>
            <ChoiceCards.Item value="helm"><ChoiceCards.Label>Helm</ChoiceCards.Label><ChoiceCards.Description>Template a chart from Git or a chart repository.</ChoiceCards.Description></ChoiceCards.Item>
          </ChoiceCards>
          {renderer === "helm" && <HelmChartFields id="applications-chart-source" chart={helmChart} onChange={setHelmChart} />}
          {(renderer !== "helm" || !helmChart) && <PanelField className="sm:col-span-2" label={renderer === "helm" ? "Chart path" : renderer === "kustomize" ? "Shared Kustomize path" : "Manifest path"} hint={renderer === "helm" ? "Repository-relative Helm chart directory." : renderer === "kustomize" ? "Fallback Kustomize entry point. Cluster and namespace paths can select complete overlays." : "Repository-relative directory or file."}><Input id="path" placeholder="deploy/" value={manifestPath} onChange={(event) => setManifestPath(event.target.value)} required className="font-mono" /></PanelField>}
          {renderer === "kustomize" && <div className="sm:col-span-2"><PanelKustomizeOptions idPrefix="new-app-kustomize" namespaceOverride={kustomizeNamespaceOverride} onNamespaceOverrideChange={setKustomizeNamespaceOverride} helmEnabled={kustomizeHelmEnabled} onHelmEnabledChange={setKustomizeHelmEnabled} /></div>}
          {renderer === "helm" && <div className="space-y-4 sm:col-span-2"><PanelField label="Helm values files" hint="One repository-relative YAML path per line. Later files override earlier files."><Textarea id="helm-values-files" value={helmValuesFiles} onChange={(event) => setHelmValuesFiles(event.target.value)} placeholder={"values/common.yaml\nvalues/production.yaml"} className="font-mono text-xs" /></PanelField><PanelField label="Helm values overrides" hint="Optional JustCD values applied after the Git files."><Textarea id="helm-values-yaml" value={helmValuesYaml} onChange={(event) => setHelmValuesYaml(event.target.value)} placeholder={"agent:\n  logLevel: info"} className="min-h-32 font-mono text-xs" spellCheck={false} /></PanelField></div>}
        </div> },
        { title: "Cluster & namespaces", description: "Where it deploys. Only namespaces this workspace may use on the cluster are offered.", summary: clusterName ? `${clusterName}${namespaces.length ? ` · ${namespaces.length} namespace${namespaces.length === 1 ? "" : "s"}` : ""}` : undefined, content: <div className="space-y-5">
          <PanelField label="Cluster"><PanelSelect id="cluster" value={clusterId} onValueChange={(value) => { if (value === clusterId) return; if (namespaces.length) setClusterNotice("Namespace selections were reset for the new cluster."); else setClusterNotice(""); setLoadedCluster(""); setBindings([]); setClusterId(value); setNamespaces([]); setNamespaceHelmValues({}); setNamespaceManifestPaths({}); setTargetManifestPath("") }} placeholder="Select cluster" items={clusters.map((cluster) => ({ value: cluster.id, label: cluster.name, description: cluster.apiServer }))} />{missingText("cluster")}</PanelField>
          {workspaceId && loadedWorkspace === workspaceId && !clusters.length && selectedWorkspace && <ConnectionNotice workspace={selectedWorkspace} kind="cluster" />}
          {clusterNotice && <p role="status" className="text-sm text-muted-foreground">{clusterNotice}</p>}
          <div role="group" aria-labelledby="new-app-namespaces-label" aria-invalid={(missing?.field === "namespaces" && stillMissing.namespaces) || undefined}><div className="mb-2 flex items-baseline justify-between gap-3"><p id="new-app-namespaces-label" className="text-sm font-medium">Namespaces</p>{bindings.length > 0 && <span className="text-xs text-muted-foreground">{namespaces.length} of {bindings.length} selected</span>}</div>{!clusterId ? <p className="text-sm text-muted-foreground">Choose a cluster to see available namespaces.</p> : loadedCluster !== clusterId ? <p role="status" className="text-sm text-muted-foreground">{error ? "Namespace access could not be loaded." : "Loading namespace access…"}</p> : bindings.length ? <div className="grid gap-2 sm:grid-cols-2">{bindings.map((binding) => { const checked = namespaces.includes(binding.namespace); const toggle = (checked: boolean) => {
            if (checked) {
              setNamespaces((current) => [...current, binding.namespace])
              setNamespaceHelmValues((current) => ({ ...current, [binding.namespace]: current[binding.namespace] ?? { files: [], yaml: "" } }))
              setNamespaceManifestPaths((current) => ({ ...current, [binding.namespace]: current[binding.namespace] ?? "" }))
            } else {
              setNamespaces((current) => current.filter((namespace) => namespace !== binding.namespace))
              setNamespaceHelmValues((current) => { const next = { ...current }; delete next[binding.namespace]; return next })
              setNamespaceManifestPaths((current) => { const next = { ...current }; delete next[binding.namespace]; return next })
            }
          }; return <Label key={binding.namespace} htmlFor={`new-app-ns-${binding.namespace}`} className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors hover:bg-muted/40 ${checked ? "border-foreground/30 bg-muted/40" : ""}`}><Checkbox id={`new-app-ns-${binding.namespace}`} checked={checked} onCheckedChange={(next) => toggle(next === true)} /><span className="min-w-0 flex-1 truncate font-mono text-sm">{binding.namespace}</span><span className="shrink-0 text-xs text-muted-foreground">{binding.credentialId ? "own credential" : "default credential"}</span></Label> })}</div> : <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground"><span>This workspace has no namespace access on this cluster yet.{selectedWorkspace?.role === "owner" && " Add one below."}</span>{selectedWorkspace?.role !== "owner" && <Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/workspaces/${workspaceId}/connections/namespaces`} />}>View namespace access</Button>}</div>}{clusterId && loadedCluster === clusterId && (selectedWorkspace?.role === "owner"
            ? <div className="mt-3 space-y-1.5">
              <div className="flex gap-2">
                <Input aria-label="New namespace" placeholder="new-namespace" value={newNamespace} onChange={(event) => { setNewNamespace(event.target.value); setNamespaceAddError("") }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void addNamespace() } }} className="font-mono" aria-invalid={namespaceAddError ? true : undefined} />
                <Button type="button" variant="outline" loading={addingNamespace} disabled={!newNamespace.trim()} onClick={() => void addNamespace()}>Add namespace</Button>
              </div>
              {namespaceAddError ? <p role="alert" className="text-sm text-destructive">{namespaceAddError}</p> : <p className="text-xs text-muted-foreground">Not in the list? Add it here: the workspace gets access to it on this cluster with the cluster&apos;s default credential, and it is selected for you.</p>}
            </div>
            : <p className="mt-3 text-xs text-muted-foreground">Need a namespace that is not listed? A workspace owner can grant access under <Link href={`/workspaces/${workspaceId}/connections/namespaces`} className="underline underline-offset-4 hover:text-foreground">Connections</Link>.</p>)}{missingText("namespaces")}</div>
          <div className="border-t pt-5"><PanelCheckboxCard id="new-app-create-namespaces" checked={createNamespaces} onCheckedChange={setCreateNamespaces} title="Create the selected namespaces if they do not exist" description="An option for the namespaces selected above, not a namespace itself. Needs namespace creation permission and plan approval; created namespaces are kept when the app is removed." /></div>
          {renderer === "kustomize" && <PanelField label="Cluster overlay path" hint="Optional Kustomize path for this cluster; blank uses the shared path. This overlay should include its shared base."><Input id="cluster-overlay-path" value={targetManifestPath} onChange={(event) => setTargetManifestPath(event.target.value)} placeholder="overlays/clusters/prod-eu" /></PanelField>}
          {renderer === "helm" && namespaces.length > 0 && <div className="space-y-3 border-t pt-4"><p className="text-sm font-medium">Namespace Helm overrides</p>{namespaces.map((namespace) => {
            const override = namespaceHelmValues[namespace] ?? { files: [], yaml: "" }
            return <Disclosure key={namespace} className="py-2.5" summary={<>{namespace} <span className="font-normal text-muted-foreground">· optional overrides</span></>}><div className="space-y-3"><PanelField label="Namespace values files" hint="Repository-relative paths, applied after shared values."><Textarea id={`new-ns-files-${namespace}`} value={override.files.join("\n")} onChange={(event) => setNamespaceHelmValues((current) => ({ ...current, [namespace]: { ...override, files: event.target.value.split("\n").map((line) => line.trim()).filter(Boolean) } }))} className="min-h-14 font-mono text-xs" /></PanelField><PanelField label="Namespace JustCD overrides" hint="Applied after namespace Git files. Use Kubernetes Secret references for sensitive values."><Textarea id={`new-ns-yaml-${namespace}`} value={override.yaml} onChange={(event) => setNamespaceHelmValues((current) => ({ ...current, [namespace]: { ...override, yaml: event.target.value } }))} className="min-h-20 font-mono text-xs" spellCheck={false} /></PanelField></div></Disclosure>
          })}</div>}
          {renderer === "kustomize" && namespaces.length > 0 && <div className="space-y-3 border-t pt-4"><p className="text-sm font-medium">Namespace overlays</p>{namespaces.map((namespace) => <PanelField key={namespace} label={`${namespace} overlay path`} hint="Optional Kustomize path; blank uses the cluster path. Include the base and any cluster overlay this namespace needs."><Input id={`new-ns-overlay-${namespace}`} value={namespaceManifestPaths[namespace] ?? ""} onChange={(event) => setNamespaceManifestPaths((current) => ({ ...current, [namespace]: event.target.value }))} placeholder={`overlays/namespaces/${namespace}`} /></PanelField>)}</div>}
        </div> },
        { title: "Sync policy", description: "How often JustCD checks Git, and what it may apply without asking.", summary: `${policyLabel} · every ${pollSeconds}s`, content: <div className="space-y-5">
          <ChoiceCards columns={1} className="sm:grid-cols-3" aria-label="Sync policy" value={syncPolicy} onValueChange={(next) => { if (next) setSyncPolicy(next) }}>
            <ChoiceCards.Item value="manual"><ChoiceCards.Label>Manual</ChoiceCards.Label><ChoiceCards.Description>You review and apply every plan.</ChoiceCards.Description></ChoiceCards.Item>
            <ChoiceCards.Item value="auto-safe"><ChoiceCards.Label>Auto-safe</ChoiceCards.Label><ChoiceCards.Description>Applies additions and updates; deletions wait for you.</ChoiceCards.Description></ChoiceCards.Item>
            <ChoiceCards.Item value="auto"><ChoiceCards.Label>Auto</ChoiceCards.Label><ChoiceCards.Description>Applies everything except deletions, which need approval.</ChoiceCards.Description></ChoiceCards.Item>
          </ChoiceCards>
          <PanelField label="Poll interval" hint="Seconds between Git checks, 30 to 86400." className="max-w-xs"><Input id="poll" type="number" min={30} max={86400} value={pollSeconds} onChange={(event) => setPollSeconds(event.target.value)} /></PanelField>
          <Disclosure summary="Advanced: retry policy" className="py-3">
            <div className="space-y-3">
              <PanelCheckboxRow id="new-app-retry-enabled" checked={retryPolicy.enabled} onCheckedChange={(enabled) => setRetryPolicy({ ...retryPolicy, enabled })} label="Retry transient reconciliation failures automatically" description="Only transient failures are retried. Each attempt recalculates the plan from live cluster state; authorization, validation, approval, and interrupted operations require review." />
              <div className="grid gap-3 sm:grid-cols-2">
                <PanelField label="Maximum attempts"><Input id="retry-attempts" type="number" min={1} max={20} value={retryPolicy.maxAttempts} onChange={(event) => setRetryPolicy({ ...retryPolicy, maxAttempts: Number(event.target.value) })} disabled={!retryPolicy.enabled} /></PanelField>
                <PanelField label="Initial backoff (seconds)"><Input id="retry-initial" type="number" min={1} max={3600} value={retryPolicy.initialDelaySeconds} onChange={(event) => setRetryPolicy({ ...retryPolicy, initialDelaySeconds: Number(event.target.value) })} disabled={!retryPolicy.enabled} /></PanelField>
                <PanelField label="Maximum backoff (seconds)"><Input id="retry-max" type="number" min={1} max={86400} value={retryPolicy.maxDelaySeconds} onChange={(event) => setRetryPolicy({ ...retryPolicy, maxDelaySeconds: Number(event.target.value) })} disabled={!retryPolicy.enabled} /></PanelField>
                <PanelField label="Jitter (%)"><Input id="retry-jitter" type="number" min={0} max={50} value={retryPolicy.jitterPercent} onChange={(event) => setRetryPolicy({ ...retryPolicy, jitterPercent: Number(event.target.value) })} disabled={!retryPolicy.enabled} /></PanelField>
              </div>
            </div>
          </Disclosure>
          <p className="flex items-start gap-2 text-sm text-muted-foreground"><HugeiconsIcon icon={SecurityCheckIcon} strokeWidth={1.8} aria-hidden="true" className="mt-0.5 size-4 shrink-0" /><span>Cluster-scoped changes always need explicit approval, and workspace approval rules decide who signs off syncs and deletions.</span></p>
        </div> },
        { title: "Review", description: "Creating the application changes nothing in the cluster. JustCD stores the configuration and waits for you to build a plan.", content: <div className="space-y-4">
          <ReviewGroup title="Source" onEdit={() => wizard.setStep(1)} items={[
            { label: "Workspace", value: selectedWorkspace?.name ?? "—" },
            { label: "Git source", value: sourceName || "—" },
            { label: "Name", value: name || "—" },
            { label: "Revision", value: <span className="font-mono">{revision || "—"}</span> },
          ]} />
          <ReviewGroup title="Renderer" onEdit={() => wizard.setStep(2)} items={[
            { label: "Renderer", value: rendererLabel },
            { label: renderer === "helm" && helmChart ? "Chart" : "Path", value: <span className="font-mono">{renderer === "helm" && helmChart ? `${helmChart.repository} · ${helmChart.chart} ${helmChart.version}` : manifestPath || "—"}</span> },
          ]} />
          <ReviewGroup title="Target" onEdit={() => wizard.setStep(3)} items={[
            { label: "Cluster", value: clusterName || "—" },
            { label: "Namespaces", value: namespaces.length ? namespaces.join(", ") : "—" },
            { label: "Create missing", value: createNamespaces ? "Yes" : "No" },
          ]} />
          <ReviewGroup title="Sync" onEdit={() => wizard.setStep(4)} items={[
            { label: "Policy", value: policyLabel },
            { label: "Poll interval", value: `${pollSeconds} seconds` },
            { label: "Retries", value: retryPolicy.enabled ? `Up to ${retryPolicy.maxAttempts} attempts` : "Off" },
          ]} />
          {selectedWorkspace?.role === "viewer" && <p className="text-sm text-destructive">Your role cannot create applications.</p>}
        </div> },
      ]} footer={<PanelWizardFooter cancelHref={listHref} nextTitle={titles[wizard.step]} step={wizard.step} isLast={wizard.isLast} onBack={wizard.back} onNext={() => { if (wizard.next(missingSelection)) setError(null) }} submit={<Button type="submit" loading={busy} disabled={loading || !workspaceId || !sourceId || !clusterId || !namespaces.length || selectedWorkspace?.role === "viewer"}>{busy ? "Creating application…" : "Create application"}</Button>} />} />
    </form>
  </>
}
