"use client"

import { useEffect, useState, type ReactNode } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowLeft01Icon } from "@hugeicons/core-free-icons"
import { usePublishingDraft } from "@/hooks/use-publishing-draft"
import { PublishingDraftNotice } from "./publishing-draft-notice"
import { api } from "@/lib/api"
import type {
  Cluster,
  GitSource,
  ListResponse,
  NamespaceBinding,
} from "@/lib/types"
import type { ApprovedPublishingProfile } from "@/lib/publishing"
import type { ApplicationTemplate } from "./template-catalog"
import {
  PublishingCard,
  PublishingField,
  PublishingCheckbox,
} from "./publishing-fields"
import { Button } from "@/components/panelui/button"
import { PanelWizard } from "@/components/applications/panel-wizard"
import { Input } from "@/components/panelui/input"
import { FormSelect } from "@/components/form-select"
import { Disclosure } from "@/components/ui/collapsible"
import { ErrorNotice } from "@/components/workspace-ui"
import { useToast } from "@/components/toast-provider"

type Inspection = {
  sha: string
  hasDockerfile: boolean
  hasPipeline: boolean
  manifestPaths: string[]
}
type Plan = Inspection & {
  hash: string
  needsImage: boolean
  files: { file_path: string; content: string }[]
  manifestPath: string
  notes: string[]
}
type Result = {
  applicationId: string
  mergeRequestUrl: string
  notes: string[]
}

export function ExistingProject({
  workspaceId,
  owner,
  template,
  profiles,
  onBack,
  onPublished,
  embedded = false,
  prefix = [],
}: {
  workspaceId: string
  owner: boolean
  template: ApplicationTemplate
  profiles: ApprovedPublishingProfile[]
  onBack: () => void
  onPublished: () => void
  /** Inside the publish wizard: the page owns the header, and "Method" leads the step rail. */
  embedded?: boolean
  /** Finished steps owned by the publish page (template, method) that lead the rail. */
  prefix?: { title: string; summary?: ReactNode; onSelect: () => void }[]
}) {
  const [sources, setSources] = useState<GitSource[]>([])
  const [sourceId, setSourceId] = useState("")
  const [profileId, setProfileId] = useState(
    profiles[0]?.id ?? (owner ? "manual" : "")
  )
  const [revision, setRevision] = useState("main")
  const [appDir, setAppDir] = useState(".")
  const [name, setName] = useState("")
  const [entryPoint, setEntryPoint] = useState(template.entryPoint)
  const [buildCommand, setBuildCommand] = useState("python build_html.py")
  const [outputDir, setOutputDir] = useState("dist")
  const [gitlabToken, setGitlabToken] = useState("")
  const [clusters, setClusters] = useState<Cluster[]>([])
  const [clusterId, setClusterId] = useState("")
  const [bindings, setBindings] = useState<NamespaceBinding[]>([])
  const [namespace, setNamespace] = useState("")
  const [createNamespace, setCreateNamespace] = useState(false)
  const [newNamespace, setNewNamespace] = useState("")
  const [baseImage, setBaseImage] = useState("")
  const [gitImage, setGitImage] = useState("")
  const [buildEngine, setBuildEngine] = useState("buildkit")
  const [builderImage, setBuilderImage] = useState("")
  const [registryImage, setRegistryImage] = useState("")
  const [webServerImage, setWebServerImage] = useState("")
  const [host, setHost] = useState("")
  const [pullSecret, setPullSecret] = useState("")
  const [runnerTag, setRunnerTag] = useState("")
  const [image, setImage] = useState("")
  const [manifestPath, setManifestPath] = useState("deploy")
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [view, setView] = useState(1)
  const [result, setResult] = useState<Result | null>(null)
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const manual = profileId === "manual"
  const draft = usePublishingDraft(
    `repository:${workspaceId}:${template.id}`,
    {
      sourceId,
      profileId,
      revision,
      appDir,
      name,
      entryPoint,
      buildCommand,
      outputDir,
      clusterId,
      namespace,
      createNamespace,
      newNamespace,
      baseImage,
      gitImage,
      buildEngine,
      builderImage,
      registryImage,
      webServerImage,
      host,
      pullSecret,
      runnerTag,
      image,
      manifestPath,
    },
    (data) => {
      setSourceId(data.sourceId)
      setProfileId(data.profileId)
      setRevision(data.revision)
      setAppDir(data.appDir)
      setName(data.name)
      setEntryPoint(data.entryPoint)
      setBuildCommand(data.buildCommand)
      setOutputDir(data.outputDir)
      setClusterId(data.clusterId)
      setNamespace(data.namespace)
      setCreateNamespace(data.createNamespace)
      setNewNamespace(data.newNamespace)
      setBaseImage(data.baseImage)
      setGitImage(data.gitImage || "")
      setBuildEngine(data.buildEngine || "buildkit")
      setBuilderImage(data.builderImage)
      setRegistryImage(data.registryImage)
      setWebServerImage(data.webServerImage)
      setHost(data.host)
      setPullSecret(data.pullSecret)
      setRunnerTag(data.runnerTag)
      setImage(data.image)
      setManifestPath(data.manifestPath)
    }
  )

  useEffect(() => {
    let active = true
    api<ListResponse<GitSource>>(
      `/api/v1/git-sources?workspaceId=${encodeURIComponent(workspaceId)}`
    )
      .then(({ items }) => {
        if (active) {
          const owned = items.filter(
            (s) => s.workspaceId === workspaceId && !s.shared
          )
          setSources(owned)
          setSourceId((current) => current || owned[0]?.id || "")
        }
      })
      .catch((e) => active && setError(e))
    if (owner)
      api<ListResponse<Cluster>>(
        `/api/v1/clusters?workspaceId=${encodeURIComponent(workspaceId)}`
      )
        .then(({ items }) => {
          if (active) {
            setClusters(items)
            setClusterId((current) => current || items[0]?.id || "")
          }
        })
        .catch((e) => active && setError(e))
    return () => {
      active = false
    }
  }, [workspaceId, owner])
  useEffect(() => {
    if (!clusterId || !manual) return
    let active = true
    api<ListResponse<NamespaceBinding>>(
      `/api/v1/clusters/${encodeURIComponent(clusterId)}/bindings?workspaceId=${encodeURIComponent(workspaceId)}`
    )
      .then(({ items }) => {
        if (active) {
          setBindings(items)
          setNamespace((current) => current || items[0]?.namespace || "")
        }
      })
      .catch((e) => active && setError(e))
    return () => {
      active = false
    }
  }, [workspaceId, clusterId, manual])

  function metadata() {
    return {
      workspaceId,
      sourceId,
      revision,
      appDir,
      image,
      ...(manual
        ? {
            gitlabToken,
            clusterId,
            config: {
              templateId: template.id,
              runtime: template.runtime,
              name,
              entryPoint,
              baseImage,
              gitImage,
              buildEngine,
              builderImage,
              registryImage,
              namespace: createNamespace ? newNamespace : namespace,
              createNamespace,
              host,
              pullSecret,
              runnerTag,
              secretMode: "variables",
              ...(template.runtime === "python-static"
                ? { buildCommand, outputDir, webServerImage }
                : template.runtime === "static"
                  ? { webServerImage }
                  : {}),
            },
          }
        : {
            profileId,
            name,
            entryPoint,
            ...(template.runtime === "python-static"
              ? { buildCommand, outputDir }
              : {}),
          }),
    }
  }
  async function run(action: "inspect" | "plan" | "publish") {
    setBusy(true)
    setError(null)
    try {
      if (action === "inspect") {
        setPlan(null)
        setInspection(
          await api<Inspection>("/api/v1/publishing/repository/inspect", {
            method: "POST",
            body: JSON.stringify(metadata()),
          })
        )
        setView(2)
      } else if (action === "plan") {
        setPlan(
          await api<Plan>("/api/v1/publishing/repository/plan", {
            method: "POST",
            body: JSON.stringify(metadata()),
          })
        )
        setView(3)
      } else {
        setResult(
          await toast.promise(
            api<Result>("/api/v1/publishing/repository", {
              method: "POST",
              body: JSON.stringify({ ...metadata(), planHash: plan?.hash }),
            }),
            { loading: "Publishing to your repository…", success: "Repository published.", error: null }
          )
        )
        draft.clear()
        onPublished()
        setGitlabToken("")
      }
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  function text(
    label: string,
    value: string,
    change: (s: string) => void,
    hint?: string,
    required = true,
    type = "text"
  ) {
    const id = `existing-${label.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`
    return (
      <PublishingField label={label} htmlFor={id} hint={hint}>
        <Input
          id={id}
          value={value}
          onChange={(e) => {
            change(e.target.value)
            setPlan(null)
          }}
          required={required}
          type={type}
        />
      </PublishingField>
    )
  }
  const importURL = `/applications/new?${new URLSearchParams({ workspaceId, sourceId, revision, manifestPath, name })}`
  if (result)
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-medium">Merge request ready</h1>
        <PublishingCard contentClassName="space-y-3">
          <p className="text-sm leading-6">
            Your existing Git source is connected to a new JustCD application
            with manual deployment. Review and merge the proposal, complete the
            CI prerequisites, and let the first build finish before planning a
            deployment.
          </p>
          {result.notes.map((note) => (
            <p key={note} className="text-sm text-muted-foreground">
              {note}
            </p>
          ))}
          <div className="flex flex-wrap gap-3">
            <Button
              nativeButton={false}
              render={
                <a
                  href={result.mergeRequestUrl}
                  target="_blank"
                  rel="noreferrer"
                />
              }
            >
              Review merge request
            </Button>
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href={`/applications/${result.applicationId}`} />}
            >
              Open application
            </Button>
          </div>
        </PublishingCard>
      </div>
    )
  const reachable = plan ? 3 : inspection ? 2 : 1
  const step = Math.min(view, reachable)
  const canInspect = Boolean(sourceId && name && (manual ? gitlabToken : profiles.length))
  return (
    <form
      className="space-y-5 pb-5"
      onSubmit={(e) => {
        e.preventDefault()
        void run(step === 1 ? "inspect" : step === 2 ? "plan" : "publish")
      }}
    >
      {!embedded && <>
        <Button type="button" variant="ghost" onClick={onBack} className="-ml-3 gap-2 text-muted-foreground">
          <HugeiconsIcon icon={ArrowLeft01Icon} />
          Publishing options
        </Button>
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">Use an existing {template.name} project</h1>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            Inspect your GitLab repository, reuse what is there, and review the missing files before JustCD opens a merge request.
          </p>
        </header>
      </>}
      <fieldset disabled={busy || !draft.ready} className="min-w-0" onChange={() => setPlan(null)}>
        <PanelWizard step={step} onStepChange={setView} idPrefix="existing" aside={<PublishingDraftNotice draft={draft} needsArchive={false} compact />} prefix={prefix} notice={error != null ? <ErrorNotice error={error} /> : null} steps={[
          { title: "Repository", heading: "Which repository?", description: "Choose the Git repository to inspect and how it should be published.", summary: sources.find((source) => source.id === sourceId)?.name, content: <div className="space-y-5">
        <div className="grid gap-4 md:grid-cols-2">
          <PublishingField
            label="Git source"
            htmlFor="existing-source"
            hint="Use a connection owned by this workspace. Shared repositories are available through the existing manifest import."
          >
            <FormSelect
              id="existing-source"
              value={sourceId}
              onValueChange={(v) => {
                setSourceId(v)
                setInspection(null)
                setPlan(null)
              }}
              items={sources.map((s) => ({
                value: s.id,
                label: `${s.name} · ${s.repositoryUrl}`,
              }))}
              placeholder="Select repository"
            />
            {owner && (
              <Link
                className="mt-2 inline-block text-xs text-primary underline"
                href={`/workspaces/${workspaceId}/git-sources/new`}
              >
                Connect a repository
              </Link>
            )}
          </PublishingField>
          {text(
            "Branch",
            revision,
            (v) => {
              setRevision(v)
              setInspection(null)
            },
            "Existing branch to inspect and target with the merge request."
          )}
          {text(
            "Application directory",
            appDir,
            (v) => {
              setAppDir(v)
              setInspection(null)
            },
            "Build context relative to the repository root, for example . or apps/report."
          )}
          {text(
            "Application name",
            name,
            setName,
            "Lowercase letters, numbers and hyphens."
          )}
          <PublishingField
            label="Publishing settings"
            htmlFor="existing-profile"
            hint="Profiles supply approved defaults. Existing Git projects retain ownership of their CI settings and secrets."
          >
            <FormSelect
              id="existing-profile"
              value={profileId}
              onValueChange={(v) => {
                setProfileId(v)
                setInspection(null)
                setPlan(null)
              }}
              items={[
                ...profiles.map((p) => ({ value: p.id, label: p.name })),
                ...(owner
                  ? [{ value: "manual", label: "Configure manually" }]
                  : []),
              ]}
              placeholder="Select profile"
            />
            {!manual &&
              profiles.find((p) => p.id === profileId)?.namespaceMode ===
                "per-application" && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Namespace:{" "}
                  {profiles.find((p) => p.id === profileId)?.namespacePrefix}
                  {name || "<app-name>"} · create if missing
                </p>
              )}
          </PublishingField>
          {manual &&
            text(
              "GitLab API token",
              gitlabToken,
              setGitlabToken,
              "Used for inspection and the merge request only. Your Git source keeps its existing read credential.",
              true,
              "password"
            )}
        </div>
            {!owner && !profiles.length && <p className="text-sm text-muted-foreground">Ask your workspace administrator to configure a publishing profile for this template, or to connect existing deployment manifests for you.</p>}
            {!sources.length && <p className="text-sm text-muted-foreground">Connect your existing GitLab repository first. This flow never creates a repository.</p>}
            {owner && (
              <section className="space-y-3 border-t pt-5">
                <div>
                  <h3 className="text-sm font-medium">Already have deployment manifests?</h3>
                  <p className="mt-1 text-sm text-muted-foreground">Connect them directly with the application wizard. No merge request or build changes are needed.</p>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <PublishingField label="Manifest directory" htmlFor="existing-manifests" className="min-w-60 flex-1">
                    <Input id="existing-manifests" value={manifestPath} onChange={(e) => setManifestPath(e.target.value)} className="font-mono" />
                  </PublishingField>
                  <Button type="button" disabled={!sourceId || !manifestPath} variant="outline" nativeButton={false} render={<Link href={importURL} />}>Use existing manifests</Button>
                </div>
              </section>
            )}
          </div> },
          { title: "Setup", heading: "What JustCD will add", description: "Based on what the repository already has. Fill in what is needed for the missing files.", summary: inspection ? [inspection.hasDockerfile ? "Dockerfile kept" : "Dockerfile added", inspection.hasPipeline ? "pipeline kept" : "pipeline added"].join(" · ") : undefined, content: inspection ? <div className="space-y-5">
            <dl className="grid gap-4 sm:grid-cols-3">
              {([
                ["Dockerfile", inspection.hasDockerfile ? "Reuse the existing Dockerfile" : inspection.hasPipeline ? "Owned by your existing build" : "Generate from the template"],
                ["GitLab pipeline", inspection.hasPipeline ? "Keep the existing pipeline" : "Add a build and publish pipeline"],
                ["Deployment files", inspection.manifestPaths.length ? `${inspection.manifestPaths.length} possible manifest file${inspection.manifestPaths.length === 1 ? "" : "s"} found` : "Generate deployment files"],
              ] as const).map(([label, value]) => <div key={label} className="space-y-0.5"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm">{value}</dd></div>)}
            </dl>
            {inspection.manifestPaths.length > 0 && <p className="text-xs break-words text-muted-foreground">Found: <span className="font-mono">{inspection.manifestPaths.slice(0, 8).join(", ")}</span></p>}
            <div className="border-t pt-5">
            <div className="grid gap-4 md:grid-cols-2">
              {!inspection.hasDockerfile &&
                !inspection.hasPipeline &&
                (template.runtime === "python-static" ? (
                  <>
                    {text("Build command", buildCommand, setBuildCommand)}
                    {text(
                      "Output directory",
                      outputDir,
                      setOutputDir,
                      "Must contain index.html after the build."
                    )}
                  </>
                ) : (
                  text(
                    template.runtime === "static"
                      ? "Website directory"
                      : template.runtime === "shiny"
                        ? "Shiny app directory"
                        : template.runtime === "server"
                          ? "Entry file or directory"
                          : "Python entry file",
                    entryPoint,
                    setEntryPoint,
                    template.runtime === "static"
                      ? "Relative to the application directory; must contain index.html."
                      : "Relative to the application directory."
                  )
                ))}
              {inspection.hasPipeline &&
                text(
                  "Published image digest",
                  image,
                  setImage,
                  "Full immutable image reference from your pipeline: registry/repository/image@sha256:…"
                )}
              {manual && (
                <>
                  <div className="md:col-span-2">
                    <PublishingCheckbox
                      id="existing-create-namespace"
                      checked={createNamespace}
                      onCheckedChange={(checked) => {
                        setCreateNamespace(checked)
                        setNewNamespace(name)
                        setPlan(null)
                      }}
                      title="Create namespace if missing"
                      description="Registers a workspace binding with the application. Namespace or OpenShift project creation uses JustCD’s deployment flow and cluster permissions."
                    />
                  </div>
                  <PublishingField label="Cluster" htmlFor="existing-cluster">
                    <FormSelect
                      id="existing-cluster"
                      value={clusterId}
                      onValueChange={(v) => {
                        setClusterId(v)
                        setNamespace("")
                        setBindings([])
                        setPlan(null)
                      }}
                      items={clusters.map((c) => ({
                        value: c.id,
                        label: c.name,
                      }))}
                    />
                  </PublishingField>

                  <PublishingField
                    label="Namespace"
                    htmlFor="existing-namespace"
                  >
                    {createNamespace ? (
                      <Input
                        id="existing-namespace"
                        required
                        value={newNamespace}
                        maxLength={63}
                        onChange={(event) => {
                          setNewNamespace(event.target.value)
                          setPlan(null)
                        }}
                      />
                    ) : (
                      <FormSelect
                        id="existing-namespace"
                        value={namespace}
                        onValueChange={(v) => {
                          setNamespace(v)
                          setPlan(null)
                        }}
                        items={bindings.map((b) => ({
                          value: b.namespace,
                          label: b.namespace,
                        }))}
                      />
                    )}
                  </PublishingField>
                  {template.runtime !== "static" &&
                    !inspection.hasDockerfile &&
                    !inspection.hasPipeline &&
                    text(
                      "Base image",
                      baseImage,
                      setBaseImage,
                      "Approved R/Shiny or Python image."
                    )}
                  {!inspection.hasPipeline && (
                    <PublishingField
                      label="Build engine"
                      htmlFor="existing-build-engine"
                    >
                      <FormSelect
                        id="existing-build-engine"
                        value={buildEngine}
                        onValueChange={setBuildEngine}
                        items={[
                          { value: "buildkit", label: "BuildKit" },
                          { value: "podman", label: "Podman" },
                        ]}
                      />
                    </PublishingField>
                  )}
                  {!inspection.hasPipeline &&
                    text(
                      "CI builder image",
                      builderImage,
                      setBuilderImage,
                      "Podman and shell tools, or rootless BuildKit with jq. Git runs in the deployment update job."
                    )}
                  {!inspection.hasPipeline &&
                    text(
                      "Deployment update image",
                      gitImage,
                      setGitImage,
                      "Git, sed, grep, shell and CA certificates. Blank reuses the builder image."
                    )}
                  {!inspection.hasPipeline &&
                    text(
                      "Registry destination",
                      registryImage,
                      setRegistryImage,
                      "Registry/repository/image without tag."
                    )}
                  {(template.runtime === "python-static" ||
                    template.runtime === "static") &&
                    !inspection.hasDockerfile &&
                    !inspection.hasPipeline &&
                    text(
                      "Static web server image",
                      webServerImage,
                      setWebServerImage,
                      "Unprivileged NGINX-compatible server, port 8080, /usr/share/nginx/html."
                    )}
                  {text(
                    "Hostname",
                    host,
                    setHost,
                    "Optional OpenShift route hostname.",
                    false
                  )}
                  {text(
                    "Image pull secret",
                    pullSecret,
                    setPullSecret,
                    "Optional existing namespace secret.",
                    false
                  )}
                  {text(
                    "Runner tag",
                    runnerTag,
                    setRunnerTag,
                    "Optional GitLab runner tag.",
                    false
                  )}
                </>
              )}
            </div>
            </div>
            <p className="text-sm text-muted-foreground">The proposal only adds files. Existing secrets, repository settings, Dockerfiles and pipelines stay under your control.</p>
          </div> : null },
          { title: "Review", heading: "Review the merge request", description: plan ? `Based on commit ${plan.sha.slice(0, 12)}. Changing the repository or settings needs a fresh review.` : undefined, content: plan ? <div className="space-y-4">
            {plan.notes.map((note) => <p key={note} className="text-sm leading-6 text-muted-foreground">{note}</p>)}
            <ul className="divide-y rounded-lg border">
              {plan.files.map((file) => (
                <li key={file.file_path} className="px-3 py-2.5">
                  <Disclosure summary={<span className="font-mono text-sm">+ {file.file_path}</span>}>
                    <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs"><code>{file.content}</code></pre>
                  </Disclosure>
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted-foreground">Opens a merge request and registers an application with manual deployment. Merge it and let the first build finish before deploying.</p>
          </div> : null },
        ]} footer={<>
          {step === 1
            ? <Button type="button" variant="outline" onClick={onBack}>Back</Button>
            : <Button type="button" variant="outline" onClick={() => setView(step - 1)}>Back</Button>}
          {step === 1
            ? <Button type="submit" loading={busy} disabled={!canInspect}>Inspect repository</Button>
            : step === 2
              ? <Button type="submit" loading={busy} disabled={!sourceId || (!manual && !profiles.length)}>Review proposed files</Button>
              : <Button type="submit" loading={busy} disabled={!plan || plan.needsImage}>{busy ? "Creating…" : "Create merge request"}</Button>}
        </>} />
      </fieldset>
    </form>
  )
}
