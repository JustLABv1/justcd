import type { Workspace } from "./types.ts"

// Never substitute a different deployment target for a requested workspace.
export function deliveryWorkspace(
  items: Workspace[],
  requested?: string | null
) {
  const writable = items.filter(
    (item) => item.role === "owner" || item.role === "deployer"
  )
  const selected = requested
    ? writable.find((item) => item.id === requested)
    : writable[0]
  return { writable, id: selected?.id ?? "" }
}
