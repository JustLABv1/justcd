"use client"

import { useEffect, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  CodeIcon,
  Globe02Icon,
  Search01Icon,
} from "@hugeicons/core-free-icons"
import { api } from "@/lib/api"
import { templatesUrl } from "@/lib/publishing"
import { ErrorNotice } from "@/components/workspace-ui"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { ChoiceCards } from "@/components/panelui/choice-cards"
import { Input } from "@/components/panelui/input"
import { Chip } from "@/components/panelui/chip"

export type TemplateLayoutRule = { message?: string; anyOf: string[][] }

export type ApplicationTemplate = {
  id: string
  name: string
  description: string
  runtime: "shiny" | "streamlit" | "python-static" | "static" | "server"
  category: string
  entryPoint: string
  detail: string
  port?: number
  layout?: TemplateLayoutRule[]
  /** Owned by a workspace rather than shipped with JustCD. */
  custom?: boolean
  baseTemplate?: string
}

export function entryLabel(template: Pick<ApplicationTemplate, "runtime">) {
  if (template.runtime === "static") return "Website directory"
  if (template.runtime === "shiny") return "Shiny app directory"
  if (template.runtime === "server") return "Entry file or directory"
  return "Python entry file"
}

/** Plain-language list of the files a template's upload rules require. */
export function layoutSummary(
  template: ApplicationTemplate,
  entry = template.entryPoint
) {
  return (template.layout ?? [])
    .map((rule) =>
      rule.anyOf
        .map((group) =>
          group.map((file) => file.replaceAll("{entry}", entry)).join(" + ")
        )
        .join(" or ")
    )
    .join("; ")
}

export function TemplateGlyph({
  template,
  className = "",
}: {
  template: ApplicationTemplate
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-background ${className}`}
    >
      {template.category === "Geospatial" ||
      template.runtime === "python-static" ||
      template.runtime === "static" ? (
        <HugeiconsIcon
          icon={Globe02Icon}
          className="size-5 text-emerald-600 dark:text-emerald-400"
          strokeWidth={1.7}
        />
      ) : template.runtime === "streamlit" || template.runtime === "server" ? (
        <HugeiconsIcon
          icon={CodeIcon}
          className="size-5 text-rose-500"
          strokeWidth={1.7}
        />
      ) : (
        <span className="text-2xl font-semibold tracking-tight text-blue-600 dark:text-blue-400">
          R<span className="text-primary">.</span>
        </span>
      )}
    </span>
  )
}

/**
 * The template choice, the first step of publishing: search and categories over selectable tiles.
 * Each tile says whether the workspace has a publishing profile for it, since that decides which
 * methods the next step offers.
 */
export function TemplatePicker({
  value,
  onValueChange,
  profileCount,
}: {
  value?: string
  onValueChange: (template: ApplicationTemplate) => void
  /** Publishing profiles available for a template in this workspace. */
  profileCount: (templateId: string) => number
}) {
  const [templates, setTemplates] = useState<ApplicationTemplate[]>([])
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    api<{ items: ApplicationTemplate[] }>(templatesUrl())
      .then((result) => {
        if (active) {
          setTemplates(result.items)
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
  }, [reload])
  const [search, setSearch] = useState("")
  const [category, setCategory] = useState("All")
  const visible = templates.filter(
    (template) =>
      (category === "All" ||
        template.category === category ||
        (category === "R" && template.runtime === "shiny")) &&
      `${template.name} ${template.description} ${template.category}`
        .toLowerCase()
        .includes(search.trim().toLowerCase())
  )
  const categories = [
    "All",
    ...Array.from(new Set(["R", "Python", "Geospatial", "Websites", ...templates.map((template) => template.category)])),
  ]
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-full overflow-x-auto">
          <Chip.Group multiple={false} value={[category]} onValueChange={(next) => { if (next[0]) setCategory(next[0]) }} aria-label="Template category">
            {categories.map((item) => <Chip key={item} value={item}>{item}</Chip>)}
          </Chip.Group>
        </div>
        <Input.Group className="w-full sm:w-56">
          <Input.Addon><HugeiconsIcon icon={Search01Icon} aria-hidden="true" strokeWidth={1.7} /></Input.Addon>
          <Input aria-label="Search templates" placeholder="Search…" value={search} onChange={(event) => setSearch(event.target.value)} />
        </Input.Group>
      </div>

      {error != null && <>
        <ErrorNotice error={error} inline />
        <Button type="button" variant="outline" onClick={() => { setLoading(true); setReload((current) => current + 1) }}>Retry loading templates</Button>
      </>}
      {loading && <p role="status" className="text-sm text-muted-foreground">Loading templates…</p>}

      {visible.length > 0 && (
        <ChoiceCards columns={1} className="sm:grid-cols-2" aria-label="Application template" value={value ?? ""} onValueChange={(id) => { const next = templates.find((template) => template.id === id); if (next) onValueChange(next) }}>
          {visible.map((template) => {
            const count = profileCount(template.id)
            return (
              <ChoiceCards.Item key={template.id} value={template.id} className="p-3">
                <span className="flex items-start gap-3 pe-6">
                  <TemplateGlyph template={template} className="size-9" />
                  <span className="min-w-0 space-y-1">
                    <ChoiceCards.Label className="flex flex-wrap items-center gap-2 p-0">{template.name}{template.custom && <Badge size="sm" variant="outline">Custom</Badge>}</ChoiceCards.Label>
                    <ChoiceCards.Description className="line-clamp-2 p-0">{template.description}</ChoiceCards.Description>
                  </span>
                </span>
                <span className="mt-auto flex items-center justify-between gap-3 border-t pt-2 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate">{template.detail}</span>
                  <span className={`shrink-0 ${count ? "text-success" : ""}`}>{count ? `${count} profile${count === 1 ? "" : "s"}` : "No profile"}</span>
                </span>
              </ChoiceCards.Item>
            )
          })}
        </ChoiceCards>
      )}

      {!loading && !error && !visible.length && (
        <div role="status" className="rounded-lg border border-dashed px-6 py-10 text-center">
          <p className="text-sm font-medium">No templates found</p>
          <p className="mt-1 text-sm text-muted-foreground">Try another search or category.</p>
          <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => { setSearch(""); setCategory("All") }}>Clear filters</Button>
        </div>
      )}
    </div>
  )
}
