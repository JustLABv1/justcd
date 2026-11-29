"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { HelmChartFields } from "@/components/applications/helm-chart-source"
import { Button } from "@/components/panelui/button"
import { Input } from "@/components/panelui/input"
import { Textarea } from "@/components/panelui/textarea"
import { Disclosure } from "@/components/ui/collapsible"
import { Card } from "@/components/panelui/card"
import { PageHeading } from "@/components/ui-kit"
import { PanelCheckboxCard, PanelField, PanelKustomizeOptions, PanelSelect, PanelStep, PanelCheckboxRow, PanelWizard, PanelWizardFooter } from "@/components/applications/panel-wizard"
import { SummaryList, useWizard } from "@/components/applications/wizard"
import { ErrorNotice } from "@/components/workspace-ui"
import { useToast } from "@/components/toast-provider"
import { api, apiPost } from "@/lib/api"
import type { HelmChartSource, Application, Cluster, GitSource, ListResponse, NamespaceBinding, Workspace } from "@/lib/types"

export default function NewApplicationPage() {
  const router = useRouter()
  const toast = useToast()
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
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
    const queryWorkspace = query.get("workspaceId") ?? ""
    let active = true
    api<ListResponse<Workspace>>("/api/v1/workspaces").then((workspaceResult) => {
      if (!active) return
      if (query.get("revision")) setRevision(query.get("revision")!)
      if (query.get("manifestPath")) setManifestPath(query.get("manifestPath")!)
      if (query.get("name")) setName(query.get("name")!)
      const writable = workspaceResult.items.filter((workspace) => workspace.role !== "viewer")
      setWorkspaces(writable)
      setWorkspaceId(writable.find((workspace) => workspace.id === queryWorkspace)?.id ?? writable[0]?.id ?? "")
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
      setBindings(result.items)
      setNamespaces((current) => current.filter((namespace) => result.items.some((item) => item.namespace === namespace)))
      setNamespaceHelmValues((current) => Object.fromEntries(Object.entries(current).filter(([namespace]) => result.items.some((item) => item.namespace === namespace))))
      setNamespaceManifestPaths((current) => Object.fromEntries(Object.entries(current).filter(([namespace]) => result.items.some((item) => item.namespace === namespace))))
    }).catch((cause) => active && setError(cause))
    return () => { active = false }
  }, [workspaceId, clusterId])

  const selectedWorkspace = useMemo(() => workspaces.find((workspace) => workspace.id === workspaceId), [workspaces, workspaceId])

  function missingSelection(step: number) {
    const missing = step === 1 ? (!workspaceId ? "Choose a workspace." : !sourceId ? "Choose a Git source." : "")
      : step === 3 ? (!clusterId ? "Choose a cluster." : !namespaces.length ? "Select at least one namespace." : "") : ""
    if (missing) setError(new Error(missing))
    return !missing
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

  return <>
    <PageHeading title="New application" description="Connect a Git source and review how it will deploy to Kubernetes." />
    <div ref={errorRef}>{error != null && <ErrorNotice error={error} />}</div>
    <Card className="max-w-[960px]"><Card.Content>
    <form className="w-full max-w-[960px] space-y-6" onSubmit={submit} noValidate>
      <PanelWizard step={wizard.step} onStepChange={wizard.setStep} idPrefix="new-app" steps={[
        { title: "Source", content: <PanelStep title="Connect a Git source"><div className="grid min-w-0 gap-4 sm:grid-cols-2 [&>*]:min-w-0">
          <div className="space-y-2 sm:col-span-2">
            <PanelField label="Workspace"><PanelSelect id="workspace" value={workspaceId} onValueChange={(value) => { if (value !== workspaceId && (sourceId || clusterId || namespaces.length)) setWorkspaceNotice("Git source, cluster and namespace selections were reset for the new workspace."); setWorkspaceId(value); setSourceId(""); setSources([]); setClusterId(""); setClusters([]); setBindings([]); setNamespaces([]); setNamespaceHelmValues({}); setNamespaceManifestPaths({}); setTargetManifestPath("") }} placeholder="Select workspace" items={workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))} /></PanelField>
          </div>
          <PanelField label="Git source" className="sm:col-span-2"><PanelSelect id="source" value={sourceId} onValueChange={(value) => { setSourceId(value); setWorkspaceNotice("") }} placeholder="Select source" items={sources.map((source) => ({ value: source.id, label: `${source.name} · ${source.repositoryUrl}` }))} /></PanelField>
          {workspaceNotice && <p role="status" className="text-sm text-muted-foreground sm:col-span-2">{workspaceNotice}</p>}
          <PanelField label="Application name" hint="Lowercase letters, numbers, dots, and dashes."><Input id="name" placeholder="billing-api" value={name} onChange={(event) => setName(event.target.value)} required pattern="[a-z0-9](?:[a-z0-9.\-]{0,61}[a-z0-9])?" /></PanelField>
          <PanelField label="Git revision" hint="Branch, tag, or commit; JustCD pins the reviewed commit SHA."><Input id="revision" placeholder="main" value={revision} onChange={(event) => setRevision(event.target.value)} required /></PanelField>
        </div></PanelStep> },
        { title: "Renderer", content: <PanelStep title="Renderer" description="Choose how the repository path is turned into Kubernetes manifests."><div className="grid min-w-0 gap-4 sm:grid-cols-2 [&>*]:min-w-0">
          <PanelField label="Renderer"><PanelSelect id="renderer" value={renderer} onValueChange={setRenderer} items={[{ value: "yaml", label: "Plain YAML / JSON" }, { value: "kustomize", label: "Kustomize build" }, { value: "helm", label: "Helm template" }]} /></PanelField>
          {renderer === "helm" && <HelmChartFields id="applications-chart-source" chart={helmChart} onChange={setHelmChart} />}
          {(renderer !== "helm" || !helmChart) && <PanelField label={renderer === "helm" ? "Chart path" : renderer === "kustomize" ? "Shared Kustomize path" : "Manifest path"} hint={renderer === "helm" ? "Repository-relative Helm chart directory." : renderer === "kustomize" ? "Fallback Kustomize entry point. Cluster and namespace paths can select complete overlays." : "Repository-relative directory or file."}><Input id="path" placeholder="deploy/" value={manifestPath} onChange={(event) => setManifestPath(event.target.value)} required /></PanelField>}
          {renderer === "kustomize" && <div className="sm:col-span-2"><PanelKustomizeOptions idPrefix="new-app-kustomize" namespaceOverride={kustomizeNamespaceOverride} onNamespaceOverrideChange={setKustomizeNamespaceOverride} helmEnabled={kustomizeHelmEnabled} onHelmEnabledChange={setKustomizeHelmEnabled} /></div>}
          {renderer === "helm" && <div className="space-y-4 sm:col-span-2"><PanelField label="Helm values files" hint="One repository-relative YAML path per line. Later files override earlier files."><Textarea id="helm-values-files" value={helmValuesFiles} onChange={(event) => setHelmValuesFiles(event.target.value)} placeholder={"values/common.yaml\nvalues/production.yaml"} className="font-mono text-xs" /></PanelField><PanelField label="Helm values overrides" hint="Optional JustCD values applied after the Git files."><Textarea id="helm-values-yaml" value={helmValuesYaml} onChange={(event) => setHelmValuesYaml(event.target.value)} placeholder={"agent:\n  logLevel: info"} className="min-h-32 font-mono text-xs" spellCheck={false} /></PanelField></div>}
        </div></PanelStep> },
        { title: "Cluster & namespaces", content: <PanelStep title="Cluster & namespaces" description="Applications are restricted to the namespaces this workspace has access to on the cluster."><div className="space-y-5">
          <PanelField label="Cluster"><PanelSelect id="cluster" value={clusterId} onValueChange={(value) => { if (value !== clusterId && namespaces.length) setClusterNotice("Namespace selections were reset for the new cluster."); else setClusterNotice(""); setClusterId(value); setNamespaces([]); setNamespaceHelmValues({}); setNamespaceManifestPaths({}); setTargetManifestPath("") }} placeholder="Select cluster" items={clusters.map((cluster) => ({ value: cluster.id, label: `${cluster.name} · ${cluster.apiServer}` }))} /></PanelField>
          {clusterNotice && <p role="status" className="text-sm text-muted-foreground">{clusterNotice}</p>}
          <div><p className="mb-2 text-sm font-medium">Namespaces</p>{bindings.length ? <div className="grid gap-2 sm:grid-cols-2">{bindings.map((binding) => <PanelCheckboxCard key={binding.namespace} id={`new-app-ns-${binding.namespace}`} checked={namespaces.includes(binding.namespace)} title={binding.namespace} description={binding.credentialId ? "namespace credential" : "default credential"} onCheckedChange={(checked) => {
            if (checked) {
              setNamespaces((current) => [...current, binding.namespace])
              setNamespaceHelmValues((current) => ({ ...current, [binding.namespace]: current[binding.namespace] ?? { files: [], yaml: "" } }))
              setNamespaceManifestPaths((current) => ({ ...current, [binding.namespace]: current[binding.namespace] ?? "" }))
            } else {
              setNamespaces((current) => current.filter((namespace) => namespace !== binding.namespace))
              setNamespaceHelmValues((current) => { const next = { ...current }; delete next[binding.namespace]; return next })
              setNamespaceManifestPaths((current) => { const next = { ...current }; delete next[binding.namespace]; return next })
            }
          }} />)}</div> : <div className="py-3 text-sm text-muted-foreground">This workspace has no namespace access on this cluster. <Link href={`/workspaces/${workspaceId}/connections/namespaces`} className="font-medium text-primary hover:underline">Grant namespace access</Link></div>}</div>
          <PanelCheckboxCard id="new-app-create-namespaces" checked={createNamespaces} onCheckedChange={setCreateNamespaces} title="Create missing namespaces" description="Create selected target namespaces before deploying workloads. Requires namespace creation permissions and plan approval. Namespaces are retained when the app is removed." />
          {renderer === "kustomize" && <PanelField label="Cluster overlay path" hint="Optional Kustomize path for this cluster; blank uses the shared path. This overlay should include its shared base."><Input id="cluster-overlay-path" value={targetManifestPath} onChange={(event) => setTargetManifestPath(event.target.value)} placeholder="overlays/clusters/prod-eu" /></PanelField>}
          {renderer === "helm" && namespaces.length > 0 && <div className="space-y-3 border-t pt-4"><p className="text-sm font-medium">Namespace Helm overrides</p>{namespaces.map((namespace) => {
            const override = namespaceHelmValues[namespace] ?? { files: [], yaml: "" }
            return <Disclosure key={namespace} className="py-2.5" summary={<>{namespace} <span className="font-normal text-muted-foreground">· optional overrides</span></>}><div className="space-y-3"><PanelField label="Namespace values files" hint="Repository-relative paths, applied after shared values."><Textarea id={`new-ns-files-${namespace}`} value={override.files.join("\n")} onChange={(event) => setNamespaceHelmValues((current) => ({ ...current, [namespace]: { ...override, files: event.target.value.split("\n").map((line) => line.trim()).filter(Boolean) } }))} className="min-h-14 font-mono text-xs" /></PanelField><PanelField label="Namespace JustCD overrides" hint="Applied after namespace Git files. Use Kubernetes Secret references for sensitive values."><Textarea id={`new-ns-yaml-${namespace}`} value={override.yaml} onChange={(event) => setNamespaceHelmValues((current) => ({ ...current, [namespace]: { ...override, yaml: event.target.value } }))} className="min-h-20 font-mono text-xs" spellCheck={false} /></PanelField></div></Disclosure>
          })}</div>}
          {renderer === "kustomize" && namespaces.length > 0 && <div className="space-y-3 border-t pt-4"><p className="text-sm font-medium">Namespace overlays</p>{namespaces.map((namespace) => <PanelField key={namespace} label={`${namespace} overlay path`} hint="Optional Kustomize path; blank uses the cluster path. Include the base and any cluster overlay this namespace needs."><Input id={`new-ns-overlay-${namespace}`} value={namespaceManifestPaths[namespace] ?? ""} onChange={(event) => setNamespaceManifestPaths((current) => ({ ...current, [namespace]: event.target.value }))} placeholder={`overlays/namespaces/${namespace}`} /></PanelField>)}</div>}
        </div></PanelStep> },
        { title: "Sync policy", content: <PanelStep title="Sync policy" description="Choose how often to check Git for changes and what may be applied automatically."><div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <PanelField label="Sync policy"><PanelSelect id="policy" value={syncPolicy} onValueChange={setSyncPolicy} items={[{ value: "manual", label: "Manual · review each sync" }, { value: "auto-safe", label: "Auto-safe · apply non-destructive changes" }, { value: "auto", label: "Auto · approve deletions only" }]} /></PanelField>
            <PanelField label="Poll interval (seconds)" hint="Auto-safe still pauses for every deletion and cluster-wide change."><Input id="poll" type="number" min={30} max={86400} value={pollSeconds} onChange={(event) => setPollSeconds(event.target.value)} /></PanelField>
          </div>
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
          <div className="rounded-lg bg-muted/50 p-3 text-sm leading-5 text-muted-foreground"><span className="font-medium text-foreground">Safe by default.</span> Review a plan before syncing. Workspace or application approval rules determine who must approve syncs and deletions; cluster-scoped changes always require explicit approval.</div>
        </div></PanelStep> },
        { title: "Review", content: <PanelStep title="Review" description="Creating the application will not make cluster changes. JustCD stores the configuration and waits for you to calculate a diff."><div className="space-y-4">
          <SummaryList items={[
            { label: "Workspace", value: selectedWorkspace?.name ?? "—" },
            { label: "Git source", value: sourceName || "—" },
            { label: "Application name", value: name || "—" },
            { label: "Git revision", value: revision || "—" },
            { label: "Renderer", value: rendererLabel },
            { label: "Path", value: <span className="font-mono">{renderer === "helm" && helmChart ? `${helmChart.repository} · ${helmChart.chart} ${helmChart.version}` : manifestPath || "—"}</span> },
            { label: "Cluster", value: clusterName || "—" },
            { label: "Namespaces", value: namespaces.length ? namespaces.join(", ") : "—" },
            { label: "Create missing namespaces", value: createNamespaces ? "Yes" : "No" },
            { label: "Sync policy", value: syncPolicy === "auto" ? "Auto" : syncPolicy === "auto-safe" ? "Auto-safe" : "Manual" },
            { label: "Poll interval (seconds)", value: pollSeconds },
            { label: "Retry policy", value: retryPolicy.enabled ? `Up to ${retryPolicy.maxAttempts} attempts` : "Disabled" },
          ]} />
          {selectedWorkspace?.role === "viewer" && <p className="text-sm text-destructive">Your role cannot create applications.</p>}
        </div></PanelStep> },
      ]} />
      <PanelWizardFooter nextTitle={["Source", "Renderer", "Cluster & namespaces", "Sync policy", "Review"][wizard.step]} step={wizard.step} isLast={wizard.isLast} onBack={wizard.back} onNext={() => { if (wizard.next(missingSelection)) setError(null) }} submit={<Button type="submit" loading={busy} disabled={loading || !workspaceId || !sourceId || !clusterId || !namespaces.length || selectedWorkspace?.role === "viewer"}>{busy ? "Creating application…" : "Create application"}</Button>} />
    </form>
    </Card.Content></Card>
  </>
}
