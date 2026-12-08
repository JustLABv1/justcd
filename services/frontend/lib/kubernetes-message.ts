const NOT_USABLE = /not usable by user or serviceaccount/

/**
 * Shortens a Kubernetes error to its cause. Admission errors name the generated
 * object first ("pods \"x-5f8…\" is forbidden: …"), and an SCC rejection lists every
 * constraint in the cluster, almost all of them "not usable by user or
 * serviceaccount"; only the constraints that were usable but rejected the pod say why.
 */
export function conciseKubernetesMessage(message: string): string {
  let text = message.trim().replace(/^(?:Error creating: )?[a-z]+ "[^"]+" is forbidden: /, "Forbidden: ")
  const scc = text.match(/unable to validate against any security context constraint: \[?([\s\S]*)$/)
  if (scc) {
    const reasons = scc[1].replace(/\]\s*$/, "").split(/,\s*(?=provider\b)/)
      .map((part) => part.trim().replace(/^provider\s+/, "").replace(/^"([^"]+)"/, "$1"))
      .filter((part) => part && !NOT_USABLE.test(part) && !/\.\.\.$|…$/.test(part))
    text = `No security context constraint admits the pod${reasons.length ? `: ${reasons.join("; ")}` : ""}`
  }
  return text
}
