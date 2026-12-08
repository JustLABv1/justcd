import { runDuration } from "./relative-time.ts"
import { conciseKubernetesMessage } from "./kubernetes-message.ts"
import type { Deployment } from "./types.ts"

type Tone = "success" | "destructive" | "warning" | "neutral"

/**
 * The outcome of a run in one badge: a failed apply stays "failed"; a successful one
 * says whether it landed (became healthy), since "succeeded" only means Kubernetes
 * accepted the changes.
 */
export function rolloutOutcome(deployment: Pick<Deployment, "status" | "verification" | "finishedAt" | "startedAt">): { label: string; tone: Tone; detail: string } {
  const verification = deployment.verification
  if (deployment.status !== "succeeded" || !verification) {
    const tone: Tone = deployment.status === "succeeded" ? "success" : deployment.status === "failed" ? "destructive" : "neutral"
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
