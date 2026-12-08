import assert from "node:assert/strict"
import test from "node:test"
import { imageChanges } from "./image-changes.ts"

const deployment = (containers, initContainers) => ({ kind: "Deployment", spec: { template: { spec: { containers, initContainers } } } })

test("reports replaced, added and removed container images", () => {
  const before = deployment([{ name: "web", image: "repo/web@sha256:aaa" }, { name: "old", image: "repo/old:1" }], [{ name: "migrate", image: "repo/m:1" }])
  const after = deployment([{ name: "web", image: "repo/web@sha256:bbb" }, { name: "sidecar", image: "repo/s:2" }], [{ name: "migrate", image: "repo/m:1" }])
  assert.deepEqual(imageChanges(before, after), [
    { container: "web", init: false, before: "repo/web@sha256:aaa", after: "repo/web@sha256:bbb" },
    { container: "sidecar", init: false, before: undefined, after: "repo/s:2" },
    { container: "old", init: false, before: "repo/old:1" },
  ])
})

test("reads CronJob and Pod specs and ignores other kinds", () => {
  const cron = (image) => ({ kind: "CronJob", spec: { jobTemplate: { spec: { template: { spec: { containers: [{ name: "job", image }] } } } } } })
  assert.equal(imageChanges(cron("a:1"), cron("a:2")).length, 1)
  assert.equal(imageChanges({ kind: "Pod", spec: { containers: [{ name: "p", image: "x:1" }] } }, undefined).length, 1)
  assert.deepEqual(imageChanges({ kind: "ConfigMap", data: {} }, { kind: "ConfigMap", data: { a: "b" } }), [])
})
