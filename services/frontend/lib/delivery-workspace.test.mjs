import assert from "node:assert/strict"
import test from "node:test"
import { deliveryWorkspace } from "./delivery-workspace.ts"

const items = [
  { id: "readonly", role: "viewer" },
  { id: "dev", role: "deployer" },
  { id: "prod", role: "owner" },
]

test("an explicit destination cannot silently switch to another workspace", () => {
  for (const id of ["readonly", "removed"])
    assert.equal(deliveryWorkspace(items, id).id, "")
  assert.equal(deliveryWorkspace(items, "prod").id, "prod")
})
test("default selection and choices only include writable workspaces", () => {
  assert.deepEqual(deliveryWorkspace(items), {
    writable: items.slice(1),
    id: "dev",
  })
  assert.equal(deliveryWorkspace(items.slice(0, 1)).id, "")
  assert.equal(deliveryWorkspace([]).id, "")
})
