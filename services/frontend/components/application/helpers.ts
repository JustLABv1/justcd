import { runDuration } from "@/lib/relative-time"
import type { Identity, Operation, OwnershipConflict, PlanRecord, WorkspaceMember } from "@/lib/types"

export function diffId(identity: Identity) {
  return `diff-${[identity.clusterId ?? "", identity.apiVersion, identity.kind, identity.namespace, identity.name].map(encodeURIComponent).join("-")}`
}

export function sameIdentity(a: Identity, b: Identity) { return diffId(a) === diffId(b) }

export function safeIgnorePath(pointer: string) {
  const parts = pointer.split("/").slice(1).map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
  if (parts.some((part) => !part || /^\d+$/.test(part))) return false
  if (parts[0] === "apiVersion" || parts[0] === "kind") return false
  if (parts[0] === "metadata") {
    if (parts.length === 1 || ["name", "namespace", "uid", "resourceVersion", "generation", "managedFields"].includes(parts[1])) return false
    if (["labels", "annotations"].includes(parts[1]) && parts.length === 2) return false
    if (parts[1] === "labels" && parts[2] === "justcd.io/application-id") return false
  }
  return true
}

export function operationPhaseLabel(phase: string | undefined, status: string) {
  if (status === "queued") return "Waiting for a sync worker"
  if (status === "failed") return "Sync stopped"
  if (status === "cancelled") return "Sync cancelled"
  if (status === "succeeded") return "Sync complete"
  if (phase === "validating") return "Rechecking Git, cluster state, and approval"
  if (phase === "applying") return "Applying creates and updates"
  if (phase === "deleting") return "Applying approved deletions"
  if (phase === "complete") return "Finalizing sync"
  return "Sync in progress"
}

export function resourceLabel(identity: Identity) {
  return `${identity.kind} ${identity.namespace ? `${identity.namespace}/` : ""}${identity.name}`
}

/** A conflict can be claimed when no Kubernetes owner reference blocks it and no other live application owns it. */
export function isClaimable(item: OwnershipConflict, applicationID: string) {
  return !item.hasOwnerReferences && (!item.owner || item.owner === applicationID || Boolean(item.ownerMissing))
}

/** Prefill request for the Settings tab's exclusion form. A new `nonce` re-applies the values. */
export type IgnorePrefill = { nonce: number; mode: "kind" | "label" | "resource"; version?: string; kind?: string; namespace?: string; name?: string; reason?: string }

export type NewIgnore = { mode: string; version: string; kind: string; namespace: string; name: string; labelKey: string; labelValue: string; reason: string }

/**
 * What a run deployed and who started it, for history rows. A row that only says
 * "Sync completed" three times tells the reader nothing; the revision, the trigger
 * and the duration do.
 */
export function operationContext(operation: Operation, plans: PlanRecord[], members: WorkspaceMember[]) {
  const plan = operation.planId ? plans.find((item) => item.id === operation.planId) : undefined
  const member = operation.actorId ? members.find((item) => item.id === operation.actorId) : undefined
  const source = plan?.trigger ? `${plan.trigger.provider} push`
    : member ? member.displayName || member.email
    : operation.actorName || (operation.actorId ? "Workspace member" : "Auto-sync")
  return { revision: plan?.plan.revision, source, duration: runDuration(operation.startedAt, operation.finishedAt) }
}
