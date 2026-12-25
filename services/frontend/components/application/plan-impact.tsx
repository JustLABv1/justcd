import { impact } from "@/lib/sync-review"
import type { Plan } from "@/lib/types"
import { diffId } from "./helpers"

export function PlanImpact({ plan }: { plan: Plan }) {
  const risks = impact(plan.changes)
  const affected = plan.changes.filter(
    (c) =>
      c.kind === "delete" ||
      c.recreationRequired ||
      c.recreation ||
      c.takeover ||
      c.identity.clusterScoped
  )
  return (
    <div className="space-y-3 text-sm">
      {plan.rollback && (
        <p>
          Rollback pins the source to {plan.revision.slice(0, 12)} and pauses
          reconciliation. Resume it when Git is ready.
        </p>
      )}
      {plan.decommission && (
        <p>
          Managed resources listed for deletion will be removed.{" "}
          {plan.selection?.keepNamespaces && "Namespaces are retained."}
        </p>
      )}
      {risks.replacements > 0 && (
        <p>
          Replacing a StatefulSet can interrupt service.{" "}
          {risks.claims > 0 && (
            <>{risks.claims} persistent volume claim(s) identified. </>
          )}
          Verify backups and volume retention before continuing.
        </p>
      )}
      {affected.some(
        (c) =>
          c.kind === "delete" &&
          ["Namespace", "PersistentVolumeClaim", "PersistentVolume"].includes(
            c.identity.kind
          )
      ) && (
        <p className="font-medium text-destructive">
          Deleting a namespace or volume can permanently remove data and
          dependent resources.
        </p>
      )}
      {affected.length > 0 && (
        <ul
          aria-label="High-impact changes"
          className="max-h-48 divide-y overflow-auto"
        >
          {affected.map((c) => (
            <li
              key={diffId(c.identity)}
              className="flex items-baseline justify-between gap-3 py-2"
            >
              <span className="min-w-0 wrap-anywhere">
                {c.identity.kind}{" "}
                {c.identity.namespace && c.identity.namespace + "/"}
                {c.identity.name}
              </span>
              <span className="shrink-0 font-medium capitalize">
                {c.kind === "delete"
                  ? "delete"
                  : c.recreationRequired || c.recreation
                    ? "replace"
                    : c.takeover
                      ? "take over"
                      : c.kind}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
