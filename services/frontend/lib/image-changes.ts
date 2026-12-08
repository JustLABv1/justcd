/** One container whose image a change replaced, added or removed. */
export type ImageChange = { container: string; init: boolean; before?: string; after?: string }

type Container = { name?: unknown; image?: unknown }

function podSpec(manifest: unknown): Record<string, unknown> | undefined {
  if (!manifest || typeof manifest !== "object") return undefined
  const object = manifest as { kind?: unknown; spec?: Record<string, unknown> }
  const spec = object.spec
  if (!spec || typeof spec !== "object") return undefined
  if (object.kind === "Pod") return spec
  if (object.kind === "CronJob") {
    const job = (spec.jobTemplate as { spec?: { template?: { spec?: Record<string, unknown> } } } | undefined)?.spec
    return job?.template?.spec
  }
  return (spec.template as { spec?: Record<string, unknown> } | undefined)?.spec
}

function images(manifest: unknown): Map<string, { image: string; init: boolean }> {
  const result = new Map<string, { image: string; init: boolean }>()
  const spec = podSpec(manifest)
  for (const [field, init] of [["initContainers", true], ["containers", false]] as const) {
    const list = spec?.[field]
    if (!Array.isArray(list)) continue
    for (const container of list as Container[]) {
      if (typeof container?.name === "string" && typeof container.image === "string") result.set(`${init ? "init:" : ""}${container.name}`, { image: container.image, init })
    }
  }
  return result
}

/** The container images a workload change replaces: what a rollout usually is about. */
export function imageChanges(before: unknown, after: unknown): ImageChange[] {
  const old = images(before)
  const next = images(after)
  const out: ImageChange[] = []
  for (const [key, value] of next) {
    const previous = old.get(key)
    if (previous?.image !== value.image) out.push({ container: key.replace(/^init:/, ""), init: value.init, before: previous?.image, after: value.image })
  }
  for (const [key, value] of old) if (!next.has(key)) out.push({ container: key.replace(/^init:/, ""), init: value.init, before: value.image })
  return out
}
