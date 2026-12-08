import assert from "node:assert/strict"
import test from "node:test"
import { conciseKubernetesMessage } from "./kubernetes-message.ts"

test("keeps only the constraints that rejected the pod", () => {
  const message = 'pods "app-79c6-" is forbidden: unable to validate against any security context constraint: [provider "anyuid": Forbidden: not usable by user or serviceaccount, provider restricted-v2: .spec.securityContext.fsGroup: Invalid value: []int64{100}: 100 is not an allowed group, provider "restricted": Forbidden: not usable by user or serviceaccount, provider "rook-ceph": Forbidden: not usable by...'
  assert.equal(conciseKubernetesMessage(message), "No security context constraint admits the pod: restricted-v2: .spec.securityContext.fsGroup: Invalid value: []int64{100}: 100 is not an allowed group")
})

test("drops the generated object name from other admission errors", () => {
  assert.equal(conciseKubernetesMessage('pods "app-1" is forbidden: exceeded quota: q, requested: cpu=2'), "Forbidden: exceeded quota: q, requested: cpu=2")
  assert.equal(conciseKubernetesMessage("Back-off pulling image"), "Back-off pulling image")
})

test("an event's 'Error creating:' prefix goes with the object name", () => {
  assert.equal(conciseKubernetesMessage('Error creating: pods "web-1" is forbidden: exceeded quota: q'), "Forbidden: exceeded quota: q")
})
