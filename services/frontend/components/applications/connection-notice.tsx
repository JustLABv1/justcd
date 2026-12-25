import Link from "next/link"
import { Button } from "@/components/panelui/button"
import type { Workspace } from "@/lib/types"

export function ConnectionNotice({
  workspace,
  kind,
}: {
  workspace: Workspace
  kind: "cluster" | "Git source"
}) {
  const path = kind === "cluster" ? "clusters" : "git-sources"
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 text-sm sm:col-span-2"
    >
      <span className="text-muted-foreground">
        No {kind} connected.{" "}
        {workspace.role !== "owner" && "Ask a workspace owner to connect one."}
      </span>
      {workspace.role === "owner" && (
        <Button
          size="sm"
          variant="outline"
          nativeButton={false}
          render={<Link href={`/workspaces/${workspace.id}/${path}/new`} />}
        >
          Connect {kind}
        </Button>
      )}
    </div>
  )
}
