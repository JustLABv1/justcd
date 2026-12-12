import type { Cluster, NamespaceBinding } from "./types"

type Access = { defaultId?: string | null; bindings: NamespaceBinding[] }
export function usesClusterCredential(
  id: string,
  cluster: Pick<Cluster, "connectionMode" | "defaultCredentialId">,
  access: Access | undefined,
  namespaces: NamespaceBinding[]
) {
  if (!access || cluster.connectionMode === "agent") return false
  return namespaces.some(({ namespace }) => {
    const binding = access.bindings.find((item) => item.namespace === namespace)
    return (
      !!binding &&
      (binding.credentialId ??
        access.defaultId ??
        cluster.defaultCredentialId) === id
    )
  })
}
