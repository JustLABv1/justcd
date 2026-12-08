import { runDuration } from "./relative-time.ts"
import { conciseKubernetesMessage } from "./kubernetes-message.ts"
import type { Deployment, Identity } from "./types.ts"

type Tone = "success" | "destructive" | "warning" | "neutral"

/**
 * The outcome of a run in one badge: a failed apply stays "failed"; a successful one
 * says whether it landed (became healthy), since "succeeded" only means Kubernetes
 * accepted the changes.
 */
export function rolloutOutcome(deployment: Pick<Deployment, "status" | "verification" | "finishedAt" | "startedAt">): { label: string; tone: Tone; detail: string } {
  const verification = deployment.verification
  if (deployment.status !== "succeeded" || !verification) {
    const tone: Tone = deployment.status === "succeeded" ? "success" : deployment.status === "failed" || deployment.status === "cancelled" ? "destructive" : "neutral"
    return { label: deployment.status, tone, detail: "" }
  }
  const finished = deployment.finishedAt ?? deployment.startedAt
  const after = verification.at ? runDuration(finished, verification.at) : null
  const via = verification.source === "gate" ? "Health gate" : "Observed health"
  const why = [verification.reason, verification.message && conciseKubernetesMessage(verification.message)].filter(Boolean).join(": ")
  switch (verification.status) {
    case "healthy":
      return { label: "Healthy", tone: "success", detail: after ? `${via}: healthy ${after} after the sync` : `${via}: healthy after the sync` }
    case "unhealthy":
      return { label: "Unhealthy", tone: "destructive", detail: `Applied, but not healthy${why ? ` · ${why}` : ""}` }
    case "progressing":
      return { label: "Not ready", tone: "warning", detail: `Still rolling out when the next run started or 10 minutes later${why ? ` · ${why}` : ""}` }
    case "verifying":
      return { label: "Verifying", tone: "warning", detail: `Applied; waiting for the application to report healthy${why ? ` · now ${why}` : ""}` }
    case "superseded":
      return { label: "Superseded", tone: "neutral", detail: "A newer run replaced it before the health gate decided" }
    default:
      return { label: "Applied", tone: "neutral", detail: verification.message || "Kubernetes accepted the changes; no health was recorded" }
  }
}

export type CellState = { label: string; tone: "success" | "destructive" | "warning" | "muted"; reason?: string }

const HEALTH_CHECKED = new Set(["Deployment", "StatefulSet", "DaemonSet", "Job", "Pod"])
const objectKey = (identity: Identity) => `${identity.kind}/${identity.namespace ?? ""}/${identity.name}`

/** Whether Kubernetes took one resource of the run. Older runs recorded no per-resource result. */
export function appliedState(result: { status: string; attemptCount: number } | undefined, kind: string | undefined, runStatus: string): CellState {
  if (!result) return runStatus === "succeeded" ? { label: kind === "delete" ? "Deleted" : "Applied", tone: "success" } : { label: "Not reached", tone: "muted" }
  if (result.status === "succeeded") return { label: kind === "delete" ? "Deleted" : "Applied", tone: "success", reason: result.attemptCount > 1 ? `after ${result.attemptCount} attempts` : undefined }
  if (result.status === "failed") return { label: "Failed", tone: "destructive", reason: result.attemptCount > 1 ? `after ${result.attemptCount} attempts` : undefined }
  return { label: result.status.replaceAll("_", " "), tone: "muted" }
}

/** How one resource stood when the rollout was judged. */
export function healthState(identity: Identity, kind: string | undefined, deployment: Pick<Deployment, "status" | "verification">): CellState {
  if (kind === "delete") return { label: "Removed", tone: "muted" }
  if (!HEALTH_CHECKED.has(identity.kind)) return { label: "No health check", tone: "muted" }
  const verification = deployment.verification
  if (deployment.status !== "succeeded") return { label: "Not checked", tone: "muted" }
  if (!verification || verification.status === "unknown" || verification.status === "superseded") return { label: "Not recorded", tone: "muted" }
  const assessment = verification.resources?.find((resource) => objectKey(resource.identity) === objectKey(identity))
  if (!assessment) return verification.status === "healthy" ? { label: "Healthy", tone: "success" } : { label: "Not recorded", tone: "muted" }
  if (assessment.status === "Healthy") return { label: "Healthy", tone: "success" }
  if (verification.status === "verifying" || assessment.status === "Progressing") return { label: assessment.status === "Progressing" ? "Progressing" : "Checking", tone: "warning", reason: assessment.reason }
  return { label: assessment.status, tone: "destructive", reason: assessment.reason }
}
