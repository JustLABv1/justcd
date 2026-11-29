"use client"

import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowUp02Icon } from "@hugeicons/core-free-icons"
import { useEffect, useId, useRef, useState } from "react"
import { api, apiStream } from "@/lib/api"
import { Button } from "@/components/panelui/button"
import { Switch } from "@/components/panelui/switch"
import { Textarea } from "@/components/panelui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/panelui/tooltip"
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/panelui/sheet"
import { Disclosure } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import { FormSelect } from "@/components/form-select"
import { FormField } from "@/components/ui-kit"
import { ErrorNotice } from "@/components/workspace-ui"
import { AIButton, AIMark } from "@/components/ai/ai-mark"
import type { Operation } from "@/lib/types"

type Feature = "plan" | "diagnose" | "drift" | "summary" | "compare" | "ask"
type Availability = { enabled: boolean; available: boolean; model: string }
type Analysis = {
  summary: string
  findings: { title: string; detail: string; evidenceIds: string[] }[] | null
  nextSteps: string[] | null
  limitations: string[] | null
  sources: { id: string; label: string; url: string }[]
  model: string
  generatedAt: string
}
type Turn = { id: number; feature: Feature; prompt: string; result?: Analysis; error?: unknown; cancelled?: boolean }

/** What a one-click action asks, written as the question the reader would have typed. */
const prompts: Record<Exclude<Feature, "ask">, string> = {
  plan: "Explain this plan",
  drift: "Explain the drift",
  diagnose: "Why is this not healthy?",
  summary: "Summarize this deployment",
  compare: "Compare the environments",
}

const workspacePrompts = [
  "What changed in the last week?",
  "Which applications failed to deploy recently, and why?",
  "Which applications use a floating or outdated image tag?",
  "What is waiting for approval?",
]
const appPrompts = ["What changed recently?", "Which images does it run?"]

const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Turns application names from the cited evidence into links, so answers are navigable. */
function LinkedText({ text, sources }: { text: string; sources: Analysis["sources"] }) {
  const targets = [...new Map(sources.filter((source) => /^\/applications\/[^/?]+$/.test(source.url) && source.label.length > 2).map((source) => [source.label, source])).values()]
    .sort((a, b) => b.label.length - a.label.length)
  if (!targets.length) return <>{text}</>
  const pattern = new RegExp(`(${targets.map((target) => escapePattern(target.label)).join("|")})`, "g")
  return <>{text.split(pattern).map((part, index) => {
    const target = targets.find((item) => item.label === part)
    return target ? <Link key={index} href={target.url} className="font-medium underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-foreground">{part}</Link> : <span key={index}>{part}</span>
  })}</>
}

/** One answer: the short version first, then findings with their evidence, steps and caveats. */
function Answer({ result }: { result: Analysis }) {
  const source = (id: string) => result.sources.find((item) => item.id === id)
  return (
    <div className="min-w-0 space-y-4 text-sm leading-6">
      <p className="whitespace-pre-wrap"><LinkedText text={result.summary} sources={result.sources} /></p>
      {!!result.findings?.length && (
        <ul className="space-y-3">
          {result.findings.map((finding, index) => (
            <li key={index} className="space-y-1 border-s-2 ps-3">
              <p className="font-medium">{finding.title}</p>
              <p className="whitespace-pre-wrap text-muted-foreground"><LinkedText text={finding.detail} sources={result.sources} /></p>
              {finding.evidenceIds.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {finding.evidenceIds.map((id) => source(id)).filter((item) => !!item).map((item) => (
                    <Link key={item.id} href={item.url} className="max-w-full truncate rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">{item.label}</Link>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {!!result.nextSteps?.length && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">Next steps</p>
          <ol className="list-decimal space-y-1 ps-5">
            {result.nextSteps.map((step, index) => <li key={index}><LinkedText text={step} sources={result.sources} /></li>)}
          </ol>
        </div>
      )}
      {!!result.limitations?.length && (
        <Disclosure summary={<span className="text-xs text-muted-foreground">What this answer could not see ({result.limitations.length})</span>}>
          <ul className="list-disc space-y-1 ps-4 text-xs leading-5 text-muted-foreground">
            {result.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}
          </ul>
        </Disclosure>
      )}
      <p className="text-xs text-muted-foreground">{result.model} · {new Date(result.generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · a snapshot; ask again after changes</p>
    </div>
  )
}

/**
 * The read-only assistant for one view. A side panel, so the page it talks about stays in sight,
 * holding the conversation: one-click questions for this view, then free questions, each answer
 * kept above the next.
 */
export function AIAssistant({
  workspaceId,
  applicationId,
  groupId,
  planId,
  features = ["ask"],
  operations,
  contextVersion = "",
  buttonLabel = "Ask AI",
  autoRun,
  initialOperationId = "",
}: {
  buttonLabel?: string
  /** Run this feature as soon as the panel opens (for one-click explanations). */
  autoRun?: Feature
  initialOperationId?: string
  workspaceId: string
  applicationId?: string
  groupId?: string
  planId?: string
  features?: Feature[]
  operations?: Operation[]
  contextVersion?: string
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [availability, setAvailability] = useState<Availability | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [turns, setTurns] = useState<Turn[]>([])
  const [question, setQuestion] = useState("")
  const [operationId, setOperationId] = useState(initialOperationId)
  const [includeLogs, setIncludeLogs] = useState(false)
  const [stage, setStage] = useState("")
  const [elapsed, setElapsed] = useState(0)
  const [tick, setTick] = useState(0)
  const request = useRef<AbortController | null>(null)
  const autoRan = useRef(false)
  const end = useRef<HTMLDivElement>(null)
  const nextId = useRef(0)
  const busy = turns.some((turn) => !turn.result && turn.error == null && !turn.cancelled)

  useEffect(() => {
    const refresh = () => setTick((value) => value + 1)
    window.addEventListener("justcd:ai-policy-updated", refresh)
    return () => window.removeEventListener("justcd:ai-policy-updated", refresh)
  }, [])
  const scope = `${workspaceId}:${applicationId ?? ""}:${groupId ?? ""}:${planId ?? ""}:${contextVersion}`
  useEffect(() => {
    const controller = new AbortController()
    api<Availability>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/ai`, { signal: controller.signal })
      .then(setAvailability)
      .catch((cause) => { if (!controller.signal.aborted) setLoadError(cause) })
    return () => controller.abort()
  }, [workspaceId, tick])
  useEffect(() => () => request.current?.abort(), [scope])
  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [busy])
  useEffect(() => { end.current?.scrollIntoView({ block: "end", behavior: "smooth" }) }, [turns])

  async function analyze(feature: Feature, asked = question) {
    if (feature === "ask" && !asked.trim()) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const turnId = nextId.current++
    // Earlier free questions and their answers, so a follow-up can say "that one".
    const history = turns.filter((turn) => turn.feature === "ask" && turn.result).slice(-4)
      .flatMap((turn) => [{ role: "user", content: turn.prompt.slice(0, 2000) }, { role: "assistant", content: turn.result!.summary.slice(0, 2000) }])
    const prompt = feature === "ask" ? asked.trim() : feature === "summary" && !operationId ? "Summarize recent deployments" : prompts[feature]
    setTurns((items) => [...items, { id: turnId, feature, prompt }])
    if (feature === "ask") setQuestion("")
    setStage("collecting")
    setElapsed(0)
    const update = (patch: Partial<Turn>) => setTurns((items) => items.map((turn) => turn.id === turnId ? { ...turn, ...patch } : turn))
    try {
      const result = await apiStream<Analysis>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/ai/analyze`, {
        feature,
        includeLogs: feature === "diagnose" && includeLogs,
        applicationId,
        groupId,
        planId: feature === "plan" || feature === "drift" ? planId : undefined,
        operationId: feature === "summary" ? operationId : undefined,
        question: feature === "ask" ? asked.trim() : undefined,
        history: feature === "ask" ? history : undefined,
      }, { signal: controller.signal, onStage: setStage })
      if (!controller.signal.aborted) update({ result })
    } catch (cause) {
      update(controller.signal.aborted ? { cancelled: true } : { error: cause })
    }
  }

  const enabled = Boolean(availability?.available && availability.enabled)
  useEffect(() => {
    if (!open || !enabled || !autoRun || autoRan.current) return
    autoRan.current = true
    void analyze(autoRun)
    // analyze reads current state; it is intentionally started once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, enabled, autoRun])

  // Optional AI takes no space in delivery workflows until configured.
  if (!enabled) return null

  const actions = features.filter((feature): feature is Exclude<Feature, "ask"> => feature !== "ask" && !((feature === "plan" || feature === "drift") && !planId))
  const suggestions = features.includes("ask") ? (applicationId || groupId ? appPrompts : workspacePrompts) : []
  const subject = applicationId ? "this application" : groupId ? "this deployment group" : "this workspace"
  const cancel = () => request.current?.abort()

  function close(next: boolean) {
    setOpen(next)
    if (!next) cancel()
  }

  return (
    <>
      <AIButton size="md" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open}>{buttonLabel}</AIButton>
      <Sheet side="right" open={open} onOpenChange={close}>
        <SheetContent className="flex w-full max-w-xl flex-col">
          <SheetHeader className="shrink-0 px-5 pt-5 pb-3">
            <SheetTitle className="flex items-center gap-2"><AIMark className="size-4 text-muted-foreground" />Assistant</SheetTitle>
            <SheetDescription>Read-only answers about {subject}, with links to the evidence.</SheetDescription>
          </SheetHeader>

          <SheetBody className="space-y-6 px-5 pt-3 pb-4">
            {loadError != null && <ErrorNotice error={loadError} />}
            {operations && operations.length > 0 && features.includes("summary") && (
              <FormField label="Deployment" htmlFor={`${id}-operation`}>
                <FormSelect id={`${id}-operation`} value={operationId} onValueChange={setOperationId} disabled={busy} emptyOption="Recent deployment history"
                  items={operations.slice(0, 10).map((operation) => ({ value: operation.id, label: `${operation.type} · ${operation.status} · ${new Date(operation.startedAt).toLocaleString()}` }))} />
              </FormField>
            )}

            {turns.length === 0 && (actions.length > 0 || suggestions.length > 0) && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">Start with</p>
                <ul className="-mx-2 space-y-0.5">
                  {[...actions.map((feature) => ({ key: feature, label: prompts[feature], run: () => void analyze(feature) })),
                    ...suggestions.map((prompt) => ({ key: prompt, label: prompt, run: () => void analyze("ask", prompt) }))].map((item) => (
                    <li key={item.key}>
                      <button type="button" disabled={busy} onClick={item.run} className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-start text-sm outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
                        <AIMark className="text-muted-foreground" />{item.label}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {turns.map((turn) => (
              <article key={turn.id} className="space-y-3" aria-label={turn.prompt}>
                <p className="ms-auto w-fit max-w-[85%] rounded-xl rounded-ee-sm bg-muted px-3 py-2 text-sm">{turn.prompt}</p>
                <div className="flex gap-2.5">
                  <AIMark className="mt-[5px] text-muted-foreground" />
                  {turn.result ? <Answer result={turn.result} />
                    : turn.error != null ? <div className="min-w-0 flex-1"><ErrorNotice error={turn.error} inline /></div>
                    : turn.cancelled ? <p className="text-sm text-muted-foreground">Stopped.</p>
                    : (
                      <div role="status" aria-live="polite" className="min-w-0 flex-1 space-y-2">
                        <Skeleton className="h-3.5 w-11/12 motion-reduce:animate-none" />
                        <Skeleton className="h-3.5 w-4/5 motion-reduce:animate-none" />
                        <Skeleton className="h-3.5 w-2/3 motion-reduce:animate-none" />
                        <p className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                          {stage === "analyzing" ? `Thinking · ${elapsed}s, usually 10–40s` : "Collecting deployment evidence…"}
                          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={cancel}>Stop</Button>
                        </p>
                      </div>
                    )}
                </div>
              </article>
            ))}
            <div ref={end} />
          </SheetBody>

          <SheetFooter className="shrink-0 gap-2 border-t px-5 pt-3 pb-5">
            {turns.length > 0 && actions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {actions.map((feature) => <AIButton key={feature} disabled={busy} onClick={() => void analyze(feature)} className="h-7 px-2.5 text-xs">{prompts[feature]}</AIButton>)}
              </div>
            )}
            {features.includes("ask") && (
              <form className="relative" onSubmit={(event) => { event.preventDefault(); void analyze("ask") }}>
                <Textarea
                  aria-label={`Ask about ${subject}`}
                  value={question}
                  maxLength={4000}
                  rows={2}
                  onChange={(event) => setQuestion(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      void analyze("ask")
                    }
                  }}
                  placeholder={turns.length ? "Ask a follow-up…" : `Ask about ${subject}…`}
                  className="min-h-16 resize-none pe-12"
                />
                <Button type="submit" size="icon-sm" aria-label="Send" disabled={busy || !question.trim()} className="absolute end-2 bottom-2">
                  <HugeiconsIcon icon={ArrowUp02Icon} strokeWidth={2} aria-hidden="true" />
                </Button>
              </form>
            )}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted-foreground">
              <Tooltip>
                <TooltipTrigger render={<span tabIndex={0} className="cursor-help underline decoration-dotted underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring" />}>{availability?.model}</TooltipTrigger>
                <TooltipContent className="max-w-xs">Sends deployment metadata and filtered configuration to your configured AI endpoint. Raw secrets and Helm values are excluded.</TooltipContent>
              </Tooltip>
              <div className="flex items-center gap-3">
                {features.includes("diagnose") && (
                  <label className="flex cursor-pointer items-center gap-2" title="Logs can contain sensitive data; redaction is best-effort.">
                    <Switch size="sm" checked={includeLogs} onCheckedChange={setIncludeLogs} disabled={busy} />
                    Include container logs
                  </label>
                )}
                {turns.length > 0 && <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => setTurns([])}>New conversation</Button>}
              </div>
            </div>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  )
}
