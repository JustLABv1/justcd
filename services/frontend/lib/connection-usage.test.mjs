import assert from "node:assert/strict"
import test from "node:test"
import { usesClusterCredential } from "./connection-usage.ts"

const cluster = { connectionMode: "direct", defaultCredentialId: "global" }
const access = {
  defaultId: "workspace",
  bindings: [{ namespace: "a" }, { namespace: "b", credentialId: "private" }],
}
test("only effective credentials link to a deployment namespace", () => {
  const match = (id, ns, target = access) =>
    usesClusterCredential(id, cluster, target, [{ namespace: ns }])
  assert.equal(match("workspace", "a"), true)
  assert.equal(match("workspace", "b"), false)
  assert.equal(match("private", "b"), true)
  assert.equal(match("global", "a"), false)
  assert.equal(match("global", "a", { bindings: access.bindings }), true)
  assert.equal(match("workspace", "missing"), false)
  assert.equal(
    usesClusterCredential("workspace", { connectionMode: "agent" }, access, [
      { namespace: "a" },
    ]),
    false
  )
})
