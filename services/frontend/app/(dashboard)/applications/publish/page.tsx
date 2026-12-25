"use client"

import { deliveryWorkspace } from "@/lib/delivery-workspace"
import { EmptyState } from "@/components/ui-kit"
import { Card } from "@/components/panelui/card"
import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowRight01Icon, LinkSquare02Icon, Settings02Icon } from "@hugeicons/core-free-icons"
import {
  TemplatePicker,
  TemplateGlyph,
  entryLabel,
  layoutSummary,
  type ApplicationTemplate,
} from "@/components/applications/template-catalog"
import { PublishingFlow } from "@/components/applications/publishing-flow"
import { ExistingProject } from "@/components/applications/existing-project"
import { ManualPublish } from "@/components/applications/manual-publish"
import { PublishingServicesPicker, servicesProblem } from "@/components/applications/publishing-services"
import type { ServiceSelection } from "@/lib/publishing"
import { ArchiveUpload } from "@/components/applications/archive-upload"
import {
  PublishingField,
} from "@/components/applications/publishing-fields"
import { Button } from "@/components/panelui/button"
import { Input } from "@/components/panelui/input"
import { PanelSelect, PanelWizard, ReviewGroup, type PanelWizardStep } from "@/components/applications/panel-wizard"
import { ChoiceCards } from "@/components/panelui/choice-cards"
import { Disclosure } from "@/components/ui/collapsible"
import { ErrorNotice } from "@/components/workspace-ui"
import { usePublishingDraft } from "@/hooks/use-publishing-draft"
import { PublishingDraftNotice } from "@/components/applications/publishing-draft-notice"
import { usePublishingLimits } from "@/hooks/use-publishing-limits"
import { api } from "@/lib/api"
import { selectedWorkspaceId, templatesUrl } from "@/lib/publishing"
import { WorkspaceNote } from "@/components/applications/workspace-note"
import { showInvalid, useWizard } from "@/components/applications/wizard"
import {
  publishProject,
  publishingSize,
  type ApprovedPublishingProfile,
  type PublicationResult,
} from "@/lib/publishing"
import type { ListResponse, Workspace } from "@/lib/types"

export default function PublishApplicationPage() {
  const { limits, error: limitsError } = usePublishingLimits()
  const wizard = useWizard(5, "publish")
  const [choice, setChoice] = useState<"profile" | "existing" | "manual" | null>(null)
  const [picked, setPicked] = useState<ApplicationTemplate | null>(null)
  const [stepIssue, setStepIssue] = useState("")
  const [method, setMethod] = useState<"profile" | "existing" | "manual" | null>(null)
  const [template, setTemplate] = useState<ApplicationTemplate | null>(null)
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [workspaceReady, setWorkspaceReady] = useState(false)
  const [workspaceId, setWorkspaceId] = useState("")
  const [profiles, setProfiles] = useState<ApprovedPublishingProfile[]>([])
  const [databasePassword, setDatabasePassword] = useState("")
  const [serviceSelection, setServiceSelection] = useState("")
  const services: ServiceSelection = (() => {
    try { const value = JSON.parse(serviceSelection); return { ...value, database: value.database === true, vaultSecrets: Array.isArray(value.vaultSecrets) ? value.vaultSecrets.filter((id: unknown): id is string => typeof id === "string") : [] } } catch { return { database: false, vaultSecrets: [] } }
  })()
  const [profileId, setProfileId] = useState("")
  const [name, setName] = useState("")
  const [buildCommand, setBuildCommand] = useState("python build_html.py")
  const [outputDir, setOutputDir] = useState("dist")
  const [entryPoint, setEntryPoint] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [archiveValid, setArchiveValid] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [result, setResult] = useState<PublicationResult | null>(null)
  const draft = usePublishingDraft(
    workspaceId ? `catalog:${workspaceId}` : null,
    {
      serviceSelection,
      templateId: template?.id ?? "",
      method: method ?? "",
      profileId:
        profileId ||
        profiles.find((p) => p.templateId === template?.id)?.id ||
        "",
      name,
      entryPoint,
      buildCommand,
      outputDir,
    },
    async (data, signal) => {
      if (data.templateId) {
        const { items } = await api<ListResponse<ApplicationTemplate>>(
          templatesUrl(workspaceId),
          { signal }
        )
        if (signal.aborted) return
        const selected = items.find((t) => t.id === data.templateId)
        if (!selected) throw new Error("Saved template is no longer available")
        setTemplate(selected)
      }
      setMethod(
        data.method === "profile" || data.method === "existing" || data.method === "manual"
          ? data.method
          : null
      )
      // Coming back from the manual setup (its "Method" step) keeps that method selected.
      if (new URLSearchParams(window.location.search).get("method") === "manual") setChoice("manual")
      setServiceSelection(data.serviceSelection)
      setProfileId(data.profileId)
      setName(data.name)
      setEntryPoint(data.entryPoint)
      setBuildCommand(data.buildCommand)
      setOutputDir(data.outputDir)
    },
    (data) => Boolean(data.templateId)
  )
  const workspace = workspaces.find((item) => item.id === workspaceId)
  const choices = profiles.filter(
    (profile) => profile.templateId === template?.id
  )
  const profile = profileId
    ? choices.find((item) => item.id === profileId)
    : choices[0]
  useEffect(() => {
    let active = true
    api<ListResponse<Workspace>>("/api/v1/workspaces")
      .then(({ items }) => {
        if (!active) return
        const preferred = new URLSearchParams(window.location.search).get("workspaceId") || selectedWorkspaceId()
        const { writable, id } = deliveryWorkspace(items, preferred)
        setWorkspaces(writable)
        setWorkspaceId(id)
        setWorkspaceReady(true)
      })
      .catch((cause) => {
        if (active) setError(cause)
      })
    return () => {
      active = false
    }
  }, [])
  useEffect(() => {
    if (!workspaceId) return
    let active = true
    api<ListResponse<ApprovedPublishingProfile>>(
      `/api/v1/publishing/profiles?workspaceId=${encodeURIComponent(workspaceId)}`
    )
      .then((result) => {
        if (active) {
          setProfiles(result.items)
          setError(null)
        }
      })
      .catch((cause) => {
        if (active) setError(cause)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [workspaceId])
  // A link with ?templateId= (for example the old manual publishing URL) opens that template once,
  // when no draft already chose one. Later, "Cancel" back to the catalog must not reopen it.
  const urlTemplateUsed = useRef(false)
  useEffect(() => {
    if (!draft.ready || !workspaceId || urlTemplateUsed.current) return
    urlTemplateUsed.current = true
    const query = new URLSearchParams(window.location.search)
    const id = query.get("templateId")
    if (!id || template) return
    let active = true
    api<ListResponse<ApplicationTemplate>>(templatesUrl(workspaceId))
      .then(({ items }) => {
        const selected = items.find((item) => item.id === id)
        if (!active || !selected) return
        setTemplate(selected)
        setEntryPoint(selected.entryPoint)
        if (query.get("method") === "manual") setChoice("manual")
      })
      .catch((cause) => { if (active) setError(cause) })
    return () => { active = false }
  }, [draft.ready, workspaceId, template])
  async function publish(event: React.FormEvent) {
    event.preventDefault()
    if (!showInvalid(event.currentTarget as HTMLElement)) return
    if (!file || !archiveValid || !limits || !profile || !template || busy) return
    const serviceIssue = servicesProblem(profile.services, services, databasePassword)
    if (serviceIssue) {
      setError(new Error(serviceIssue))
      return
    }
    setBusy(true)
    setError(null)
    try {
      setResult(
        await publishProject<PublicationResult>(
          {
            workspaceId,
            profileId: profile.id,
            services,
            databasePassword: services.database ? databasePassword : undefined,
            expectedProfileRevision: profile.currentRevision,
            name,
            entryPoint,
            ...(template?.runtime === "python-static"
              ? { buildCommand, outputDir }
              : {}),
          },
          file,
          limits
        )
      )
      setDatabasePassword("")
      draft.clear()
    } catch (cause) {
      setError(cause)
    } finally {
      setBusy(false)
    }
  }
  const management =
    workspace?.role === "owner" ? (
      <Button
        variant="outline"
        size="sm"
        nativeButton={false}
        render={<Link href={`/workspaces/${workspaceId}/settings/publishing`} />}
      >
        <HugeiconsIcon icon={Settings02Icon} strokeWidth={1.8} aria-hidden="true" />
        Manage publishing profiles
      </Button>
    ) : null
  if (result)
    return (
      <div className="max-w-3xl space-y-5">
        <h1 className="text-2xl font-medium tracking-tight">
          Your app is being built
        </h1>
        <p className="text-sm leading-6 text-muted-foreground">
          JustCD has created the repository and started the build using{" "}
          {profile?.name}.{" "}
          {result.syncPolicy === "auto-safe"
            ? "After a successful build, deployment follows your workspace approval rules automatically."
            : "After a successful build, an authorized user must review and apply the deployment plan."}
        </p>
        <Card size="sm"><Card.Content className="space-y-4">
          {result.applicationUrl && (
            <div>
              <p className="text-xs text-muted-foreground">
                Application URL · available after deployment
              </p>
              <a
                className="mt-1 block font-medium break-all text-primary hover:underline"
                href={result.applicationUrl}
                target="_blank"
                rel="noreferrer"
              >
                {result.applicationUrl}
              </a>
            </div>
          )}
          <div className="flex flex-wrap gap-4">
            <Button nativeButton={false} render={<Link href={`/applications/${result.applicationId}`} />}>
              Open application in JustCD
              <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={1.8} aria-hidden="true" />
            </Button>
            <Button variant="outline" nativeButton={false} render={<a href={result.pipelineUrl} target="_blank" rel="noreferrer" />}>
              Follow build progress
              <HugeiconsIcon icon={LinkSquare02Icon} strokeWidth={1.8} aria-hidden="true" />
            </Button>
          </div>
        </Card.Content></Card>
      </div>
    )
  if (workspaceId && !draft.ready)
    return <PublishingDraftNotice draft={draft} />
  if (!workspaceId && error != null) return <ErrorNotice error={error} />
  if (workspaceReady && !workspaceId) return workspaces.length ? (
    <div className="max-w-md space-y-3">
      <h1 className="text-xl font-semibold">Choose a publishing workspace</h1>
      <p className="text-sm text-muted-foreground">The requested workspace is read-only or unavailable. Choose where to publish this application.</p>
      <PanelSelect ariaLabel="Publishing workspace" value="" placeholder="Select workspace" items={workspaces.map(item => ({ value: item.id, label: item.name }))} onValueChange={setWorkspaceId} />
    </div>
  ) : <EmptyState title="No writable workspace" description="Ask a workspace owner for the deployer role before publishing." href="/" action="Back to overview" />
  if (!template) {
    const choose = (next: ApplicationTemplate) => {
      setMethod(null)
      setChoice(null)
      setStepIssue("")
      wizard.setStep(1)
      setTemplate(next)
      setEntryPoint(next.entryPoint)
      setBuildCommand("python build_html.py")
      setOutputDir("dist")
      setFile(null)
      setServiceSelection(""); setDatabasePassword("")
      setProfileId("")
      setError(null)
    }
    return (
      <div className="space-y-5 pb-5">
        <header className="flex items-start gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Publish an application</h1>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">Bring your code as a ZIP or an existing GitLab repository. JustCD sets up the repository, build and deployment; your platform&apos;s credentials and approval rules stay in control.</p>
          </div>
          <WorkspaceNote name={workspace?.name} className="ml-auto mt-1" />
        </header>
        {draft.error && <PublishingDraftNotice draft={draft} />}
        <PanelWizard
          step={1}
          onStepChange={() => {}}
          idPrefix="publish-template"
          aside={management}
          steps={[
            { title: "Template", heading: "What kind of app is it?", description: "The template sets the runtime, the files your upload needs, and how it is built.", content: (
              <TemplatePicker value={picked?.id} onValueChange={setPicked} profileCount={(id) => profiles.filter((item) => item.templateId === id).length} />
            ) },
            ...["Method", "Application", "Source", "Review"].map((title) => ({ title, content: null })),
          ]}
          footer={<>
            <Button variant="ghost" nativeButton={false} render={<Link href={workspaceId ? `/applications?workspaceId=${encodeURIComponent(workspaceId)}` : "/applications"} />}>Cancel</Button>
            <Button type="button" disabled={!picked || !workspaceId} onClick={() => { if (picked) choose(picked) }}>{picked ? `Continue with ${picked.name}` : "Choose a template"}</Button>
          </>}
        />
      </div>
    )
  }
  const owner = workspace?.role === "owner"
  const mode = choice ?? (choices.length ? "profile" : "existing")
  const options = profile?.services
  const hasServices = Boolean(options?.databaseName || options?.vaultSecrets?.length || options?.allowEnvironment)
  const destination = profile ? `${profile.clusterName} / ${profile.namespaceMode === "per-application" ? `${profile.namespacePrefix}${name || "<app-name>"}` : profile.namespace}` : ""
  const sourceSummary = template.runtime === "python-static" ? `${buildCommand} → ${outputDir}` : entryPoint || template.entryPoint
  const serviceSummary = [services.database && options?.databaseName, services.vaultSecrets.length && `${services.vaultSecrets.length} secret${services.vaultSecrets.length === 1 ? "" : "s"}`, services.environment?.length && `${services.environment.length} variable${services.environment.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ") || "None"
  const titles = ["Method", "Application", "Source", "Services", "Review"]

  /** What the current step still needs before Continue; native field checks run first in useWizard. */
  function stepProblem(step: number) {
    const problem = step === 1 ? (mode === "profile" && !choices.length ? `No publishing profile is set up for ${template!.name}. Choose another way, or ask an owner to add one.` : "")
      : step === 2 ? (!profile ? "Choose a publishing profile." : "")
      : step === 3 ? (!file ? "Choose a ZIP archive to upload." : !archiveValid ? "The ZIP has not passed the checks yet. Fix the problems listed under it, or wait for the check to finish." : "")
      : step === 4 && profile ? servicesProblem(profile.services, services, databasePassword) || "" : ""
    setStepIssue(problem)
    return !problem
  }
  function next() {
    if (wizard.step === 1 && mode !== "profile") {
      setMethod(mode)
      return
    }
    if (wizard.next(stepProblem)) { setError(null); if (wizard.step === 1) setMethod("profile") }
  }

  // One page for every method: the header stays, "Method" stays step 1, and only the steps after it change.
  const pageHeader = <>
      <header className="flex items-start gap-4">
        <TemplateGlyph template={template} className="size-11 bg-muted/50" />
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Publish {template.name}</h1>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">Bring your application. JustCD creates the repository, builds it and deploys it.</p>
        </div>
        <WorkspaceNote name={workspace?.name} className="ml-auto mt-1" />
      </header>
  </>
  // Template and method are the first two steps of every publishing path; either can be changed from the rail.
  const toCatalog = () => { setMethod(null); setChoice(null); setStepIssue(""); wizard.setStep(1); setPicked(template); setTemplate(null) }
  const templateStep = { title: "Template", summary: template.name, onSelect: toCatalog }
  const toMethod = (current: "existing" | "manual") => () => { setMethod(null); setChoice(current); wizard.setStep(1) }
  if (method === "manual")
    return (
      <div className="space-y-5 pb-5">
        {pageHeader}
        <ManualPublish
          key={`${workspaceId}-${template.id}`}
          template={template}
          workspaceId={workspaceId}
          onBack={toMethod("manual")}
          prefix={[templateStep, { title: "Method", summary: "ZIP, manual setup", onSelect: toMethod("manual") }]}
        />
      </div>
    )
  if (method === "existing")
    return (
      <div className="space-y-5 pb-5">
        {pageHeader}
        <ExistingProject
          key={`${workspaceId}-${template.id}`}
          embedded
          workspaceId={workspaceId}
          owner={owner}
          template={template}
          profiles={choices}
          onPublished={() => draft.clear()}
          onBack={toMethod("existing")}
          prefix={[templateStep, { title: "Method", summary: "Existing Git project", onSelect: toMethod("existing") }]}
        />
      </div>
    )

  return (
    <div className="space-y-5 pb-5">
      {pageHeader}
      {!workspaces.length && <p className="text-sm text-muted-foreground">Publishing requires the owner or deployer role in a workspace. Ask your administrator for access.</p>}

      <form onSubmit={(event) => { if (!wizard.isLast) { event.preventDefault(); next(); return } void publish(event) }} noValidate className="min-w-0">
        <fieldset disabled={busy || !draft.ready} className="min-w-0">
          <PanelWizard step={wizard.step} onStepChange={(step) => { setStepIssue(""); wizard.setStep(step) }} idPrefix="publish" prefix={[templateStep]} aside={<PublishingDraftNotice draft={draft} compact />} notice={<>
            {(error ?? limitsError) != null && <ErrorNotice error={error ?? limitsError} />}
            {stepIssue && <p role="alert" className="mb-5 text-sm text-destructive">{stepIssue}</p>}
          </>} steps={((all: PanelWizardStep[]) => mode === "profile" ? all : [all[0], ...(mode === "existing" ? ["Repository", "Setup", "Review"] : ["Application", "Repository", "Build", "Secrets", "Deployment", "Review"]).map((title) => ({ title, content: null }))])([
            { title: "Method", description: "How your code gets to JustCD.", summary: mode === "profile" ? "ZIP with a profile" : mode === "existing" ? "Existing Git project" : "ZIP, manual setup", content: <div className="space-y-4">
              <ChoiceCards columns={1} aria-label="Publishing method" value={mode} onValueChange={(next) => { if (next === "profile" || next === "existing" || next === "manual") { setChoice(next); setStepIssue("") } }}>
                <ChoiceCards.Item value="profile" disabled={!choices.length && !loading}>
                  <ChoiceCards.Label>New project from a ZIP, with a publishing profile</ChoiceCards.Label>
                  <ChoiceCards.Description>{loading ? "Checking available profiles…" : choices.length ? `Recommended. Repository, build, credentials and destination are already set up · ${choices.length} ${choices.length === 1 ? "profile" : "profiles"} for ${template.name}.` : `No profile for ${template.name} in this workspace yet.`}</ChoiceCards.Description>
                </ChoiceCards.Item>
                <ChoiceCards.Item value="existing">
                  <ChoiceCards.Label>Existing Git project</ChoiceCards.Label>
                  <ChoiceCards.Description>Keep your GitLab repository and build files. JustCD adds what is missing through a merge request.</ChoiceCards.Description>
                </ChoiceCards.Item>
                <ChoiceCards.Item value="manual" disabled={!owner}>
                  <ChoiceCards.Label>New project from a ZIP, manual setup</ChoiceCards.Label>
                  <ChoiceCards.Description>{owner ? "Set up GitLab, images, registry access, secrets and destination yourself in a guided flow." : "Needs a workspace owner."}</ChoiceCards.Description>
                </ChoiceCards.Item>
              </ChoiceCards>
              {management && <div className="flex justify-end">{management}</div>}
            </div> },
            { title: "Application", description: "Name the app and choose the shared build and deployment settings it publishes with.", summary: name ? `${name} · ${profile?.name ?? ""}` : profile?.name, content: <div className="grid gap-5 md:grid-cols-2">
              <PublishingField label="Application name" htmlFor="publish-name" hint="Also the name of the new Git repository. Lowercase letters, numbers and hyphens.">
                <Input id="publish-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={63} pattern="[a-z](([a-z0-9]|-)*[a-z0-9])?" placeholder="regional-statistics" className="font-mono" />
              </PublishingField>
              <PublishingField label="Publishing profile" htmlFor="publish-profile" hint={profile ? `Destination ${destination}${profile.namespaceMode === "per-application" ? " · created if missing" : ""}` : "Shared build and deployment settings from your administrator, not an existing app."}>
                <PanelSelect id="publish-profile" value={profile?.id ?? ""} onValueChange={(id) => { setProfileId(id); setServiceSelection(""); setDatabasePassword("") }} items={choices.map((item) => ({ value: item.id, label: item.name, description: `Revision ${item.currentRevision} · ${item.clusterName}` }))} placeholder={loading ? "Loading publishing profiles…" : "No publishing profiles available"} disabled={loading || !choices.length} />
              </PublishingField>
            </div> },
            { title: "Source", description: "Upload your project as a ZIP. JustCD checks it before anything is created.", summary: file ? file.name : undefined, content: <div className="space-y-5">
              <PublishingField label="Application ZIP" htmlFor="publish-archive" hint={
                limits
                ? `Up to ${publishingSize(limits.archiveBytes)} compressed and ${publishingSize(limits.expandedBytes)} expanded. ${template.runtime === "static" ? "Include index.html and assets in the website directory" : template.runtime === "python-static" ? "Optionally include requirements.txt" : template.runtime === "server" ? "Required files: " + (layoutSummary(template) || "your application and its dependency files") : "Include " + (template.runtime === "shiny" ? "renv.lock or packages.txt" : "requirements.txt")}${template.runtime === "static" ? "." : " at the archive root."} Remove local credentials before uploading.${profile?.packagePolicy === "enforce" ? " Packages must come from the approved mirror; other package sources are rejected." : ""}`
                : "Loading upload limits…"
              }>
                <ArchiveUpload
                  id="publish-archive"
                  file={file}
                  validation={{ workspaceId, runtime: template.runtime, entryPoint: entryPoint || template.entryPoint, templateId: template.id, profileId: profile?.id }}
                  onValidationChange={setArchiveValid}
                  onFileChange={(next) => { setFile(next); setArchiveValid(false); setError(null); setStepIssue("") }}
                  maxBytes={limits?.archiveBytes}
                  disabled={busy || !limits || !profile}
                />
              </PublishingField>
              {template.runtime === "python-static" ? (
            <div className="grid gap-4 md:grid-cols-2">
              <PublishingField
                label="Build command"
                htmlFor="publish-build-command"
                hint="Runs in CI after installing requirements.txt, when present."
              >
                <Input
                  id="publish-build-command"
                  required
                  value={buildCommand}
                  onChange={(event) => setBuildCommand(event.target.value)}
                />
              </PublishingField>
              <PublishingField
                label="Output directory"
                htmlFor="publish-output-dir"
                hint="Relative folder containing the generated index.html and assets, for example dist."
              >
                <Input
                  id="publish-output-dir"
                  required
                  value={outputDir}
                  onChange={(event) => setOutputDir(event.target.value)}
                />
              </PublishingField>
            </div>
          ) : template.runtime === "static" ? (
            <PublishingField
              label="Website directory"
              htmlFor="publish-entry"
              hint="Use . for index.html at the archive root, or a folder such as public containing index.html and assets."
            >
              <Input
                id="publish-entry"
                required
                value={entryPoint}
                onChange={(event) => setEntryPoint(event.target.value)}
              />
            </PublishingField>
          ) : (
            <div>
              <Disclosure summary="Application entry point">
                <div className="max-w-lg">
                  <label
                    htmlFor="publish-entry"
                    className="mb-2 block text-sm font-medium"
                  >
                    {entryLabel(template)}
                  </label>
                  <Input
                    id="publish-entry"
                    required
                    value={entryPoint}
                    onChange={(event) => setEntryPoint(event.target.value)}
                  />
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">
                    {template.runtime === "shiny"
                      ? "Use . for an app at the archive root, or a folder such as src/regionalsteckbrief."
                      : template.runtime === "server"
                        ? "Relative path to the file or directory your template expects, for example app.py."
                        : "Relative path to your Streamlit app, for example app.py."}
                  </p>
                </div>
              </Disclosure>
            </div>
          )}
            </div> },
            { title: "Services", description: "A database, secrets or environment variables, if your app needs them. The profile controls what is offered.", summary: serviceSummary, content: hasServices
              ? <PublishingServicesPicker embedded options={options} value={services} password={databasePassword} onPasswordChange={setDatabasePassword} onChange={(value) => { if (!value.database) setDatabasePassword(""); setServiceSelection(JSON.stringify(value)); setStepIssue("") }} />
              : <p className="text-sm text-muted-foreground">{profile ? `${profile.name} offers no database, secrets or environment variables. Nothing to choose here.` : "Choose a publishing profile first."}</p> },
            { title: "Review", description: "Publishing creates the Git repository and starts the first build.", content: <div className="space-y-4">
              <ReviewGroup title="Application" onEdit={() => wizard.setStep(2)} items={[
                { label: "Template", value: template.name },
                { label: "Name", value: <span className="font-mono">{name || "—"}</span> },
                { label: "Profile", value: profile ? `${profile.name} · revision ${profile.currentRevision}` : "—" },
                { label: "Destination", value: destination || "—" },
              ]} />
              <ReviewGroup title="Source" onEdit={() => wizard.setStep(3)} items={[
                { label: "ZIP", value: file ? `${file.name} · ${publishingSize(file.size)}` : "—" },
                { label: template.runtime === "python-static" ? "Build" : "Entry point", value: <span className="font-mono">{sourceSummary || "—"}</span> },
              ]} />
              <ReviewGroup title="Services" onEdit={() => wizard.setStep(4)} items={[{ label: "Enabled", value: serviceSummary }]} />
              {profile && <section className="space-y-2.5 border-t pt-4">
                <h3 className="text-sm font-medium">After publishing</h3>
                <p className="text-sm text-muted-foreground">
                  {profile.syncPolicy === "auto-safe" ? "Successful builds deploy automatically; workspace approval rules still apply. " : "Successful builds wait for you to review and apply the deployment plan. "}
                  {profile.hostSuffix ? <>Your app will be at <span className="font-mono text-foreground">https://{name || "application-name"}.{profile.hostSuffix}</span>.</> : "This destination provides internal Service access."}
                </p>
              </section>}
              {busy && <p role="status" className="text-sm text-muted-foreground">Creating the repository, configuring the build and starting CI…</p>}
            </div> },
          ])} footer={
            <>
              {wizard.step === 1
                ? <Button type="button" variant="outline" onClick={toCatalog}>Change template</Button>
                : <Button type="button" variant="outline" onClick={() => { setStepIssue(""); wizard.back() }}>Back</Button>}
              {wizard.isLast
                ? <Button key="submit" type="submit" loading={busy} disabled={!file || !archiveValid || !profile || !workspaceId || loading}>{busy ? "Preparing your app…" : "Publish app"}</Button>
                : <Button key="next" type="button" onClick={(event) => { event.preventDefault(); next() }}>{wizard.step === 1 && mode === "existing" ? "Continue with Git project" : wizard.step === 1 && mode === "manual" ? "Open manual setup" : `Continue to ${titles[wizard.step]}`}</Button>}
            </>
          } />
        </fieldset>
      </form>

      {profile && wizard.step === 5 && <div className="lg:ms-[260px] lg:max-w-[720px]"><PublishingFlow template={template} profile={profile} services={services} name={name} /></div>}
    </div>
  )
}
