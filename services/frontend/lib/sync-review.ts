import type { Change, Operation, Plan, PlanRecord } from "./types.ts"

export const originLabels = {
  git: "Git change",
  drift: "Cluster drift",
  both: "Git and cluster changed",
  missing: "Missing in cluster",
  new: "New resource",
  removed: "Removed from desired state",
}

export function issues(plan: Plan) {
  const policy = plan.policyEvaluation
  return plan.changes.filter(
    (c) =>
      c.validationBlocked ||
      c.recreationBlocked ||
      (c.recreationRequired && !c.recreation) ||
      (policy?.mode === "block" &&
        policy.results.some(
          (r) =>
            r.resource.kind === c.identity.kind &&
            r.resource.namespace === c.identity.namespace &&
            r.resource.name === c.identity.name &&
            r.resource.apiVersion === c.identity.apiVersion
        ))
  )
}

export function impact(changes: Change[]) {
  const claims = new Set<string>()
  let pods = 0,
    unknown = 0,
    replacements = 0,
    services = 0
  for (const c of changes) {
    if (c.recreationRequired) replacements++
    if (c.identity.kind === "Service" && c.kind !== "create") services++
    if (c.kind === "create") continue
    if (c.recreation) {
      for (const d of c.recreation.dependencies ?? []) {
        if (d.kind === "PersistentVolumeClaim")
          claims.add(
            JSON.stringify([c.identity.clusterId, c.identity.namespace, d.name])
          )
        if (d.kind === "Pod") pods++
      }
    } else if (
      ["Deployment", "DaemonSet", "StatefulSet"].includes(c.identity.kind) &&
      (c.kind === "delete" ||
        c.recreationRequired ||
        c.changedPaths?.some((path) => path.startsWith("/spec/template")))
    ) {
      const replicas = (
        c.before as { spec?: { replicas?: number } } | undefined
      )?.spec?.replicas
      if (
        typeof replicas === "number" &&
        Number.isSafeInteger(replicas) &&
        replicas >= 0
      )
        pods += replicas
      else unknown++
    }
  }
  return { claims: claims.size, pods, unknown, replacements, services }
}

export function durationEstimate(
  operations: Operation[],
  current?: Operation,
  now = Date.now()
) {
  const samples = operations
    .filter(
      (o) =>
        o.type === "sync" &&
        o.status === "succeeded" &&
        !o.scheduleDeferred &&
        o.finishedAt
    )
    .map((o) => Date.parse(o.finishedAt!) - Date.parse(o.startedAt))
    .filter((ms) => ms > 0)
    .sort((a, b) => a - b)
  if (samples.length < 3 || (current && current.status !== "running"))
    return null
  const elapsed =
    current && !current.scheduleDeferred
      ? Math.max(0, now - Date.parse(current.startedAt))
      : 0
  const median = samples[Math.floor(samples.length / 2)]
  return {
    seconds: Math.max(0, Math.ceil((median - elapsed) / 1000)),
    samples: samples.length,
    remaining: Boolean(current && !current.scheduleDeferred),
  }
}

export function comparePlans(queued: PlanRecord, preview: PlanRecord) {
  const key = (c: Change) =>
    JSON.stringify([
      c.identity.clusterId,
      c.identity.apiVersion,
      c.identity.kind,
      c.identity.namespace,
      c.identity.name,
    ])
  const prior = new Map(queued.plan.changes.map((c) => [key(c), c]))
  const result: { change: Change; previous?: Change; label: string }[] = []
  for (const change of preview.plan.changes) {
    const old = prior.get(key(change))
    if (!old) result.push({ change, label: "Added" })
    else if (
      old.kind !== change.kind ||
      old.desiredFingerprint !== change.desiredFingerprint ||
      old.liveFingerprint !== change.liveFingerprint ||
      JSON.stringify([old.recreation, old.ignoredPaths, old.after]) !==
        JSON.stringify([change.recreation, change.ignoredPaths, change.after])
    )
      result.push({ change, previous: old, label: "Changed" })
    prior.delete(key(change))
  }
  for (const change of prior.values())
    result.push({ change, previous: change, label: "No longer planned" })
  return result
}
