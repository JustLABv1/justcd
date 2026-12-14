import assert from "node:assert/strict"
import test from "node:test"
import { APIError, api, planFailureDetail } from "./api.ts"

async function withFetch(responseOrError, run) {
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => {
    if (responseOrError instanceof Error) throw responseOrError
    return responseOrError
  }
  try {
    await run()
  } finally {
    globalThis.fetch = previousFetch
  }
}

test("APIError exposes v1 machine-readable metadata and remediation", async () => {
  await withFetch(
    new Response(
      JSON.stringify({
        schemaVersion: 1,
        error: "Kubernetes API connection failed",
        code: "kubernetes.connection_failed",
        category: "kubernetes",
        retryable: true,
        remediation: "Check the endpoint and credential permissions.",
        remediationUrl: "/settings/connections",
      }),
      { status: 422, headers: { "content-type": "application/json" } }
    ),
    async () => {
      await assert.rejects(api("/api/v1/clusters/test"), (error) => {
        assert.ok(error instanceof APIError)
        assert.equal(error.message, "Kubernetes API connection failed")
        assert.equal(error.schemaVersion, 1)
        assert.equal(error.code, "kubernetes.connection_failed")
        assert.equal(error.category, "kubernetes")
        assert.equal(error.retryable, true)
        assert.equal(
          error.remediation,
          "Check the endpoint and credential permissions."
        )
        assert.equal(error.remediationUrl, "/settings/connections")
        return true
      })
    }
  )
})

test("legacy error payloads remain readable and receive status-based guidance", async () => {
  await withFetch(
    new Response(JSON.stringify({ error: "permission denied" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    }),
    async () => {
      await assert.rejects(api("/api/v1/workspaces"), (error) => {
        assert.ok(error instanceof APIError)
        assert.equal(error.message, "permission denied")
        assert.equal(error.schemaVersion, null)
        assert.equal(error.code, "authorization.denied")
        assert.equal(error.category, "authorization")
        assert.equal(error.retryable, false)
        assert.match(error.remediation, /workspace role/)
        return true
      })
    }
  )
})

test("error responses cannot direct remediation links off site", async () => {
  await withFetch(
    new Response(
      JSON.stringify({
        schemaVersion: 1,
        error: "invalid request",
        code: "request.invalid",
        category: "validation",
        retryable: false,
        remediation: "Review the submitted values.",
        remediationUrl: "https://example.test/collect",
      }),
      { status: 400, headers: { "content-type": "application/json" } }
    ),
    async () => {
      await assert.rejects(api("/api/v1/workspaces"), (error) => {
        assert.ok(error instanceof APIError)
        assert.equal(error.remediationUrl, null)
        return true
      })
    }
  )
})

test("network failures explain that mutation state must be refreshed", async () => {
  await withFetch(new TypeError("offline"), async () => {
    await assert.rejects(api("/api/v1/workspaces"), (error) => {
      assert.ok(error instanceof APIError)
      assert.equal(error.code, "network.unreachable")
      assert.equal(error.category, "network")
      assert.equal(error.retryable, false)
      assert.match(error.remediation, /refresh the current state/)
      return true
    })
  })
})


test("plan failures retain resource, operation and causes through background task errors", async () => {
  const field = '.spec.template.spec.containers[name="alloy"].securityContext.fsGroup'
  const issue = {
    summary: 'Kubernetes dry-run rejected Deployment loki-prd/alloy.',
    action: 'patch (dry-run)',
    resource: { kind: 'Deployment', namespace: 'loki-prd', name: 'alloy', apiVersion: 'apps/v1' },
    causes: [{ field, reason: 'FieldNotDeclared', message: 'This field is not declared in the Kubernetes schema.' }],
  }
  await withFetch(Response.json({ error: issue.summary, code: 'kubernetes.validation_failed', details: { issue } }, { status: 422 }), async () => {
    await assert.rejects(api('/api/v1/tasks/task-1'), (error) => {
      assert.deepEqual(planFailureDetail(error), issue)
      return true
    })
  })
})

test("plan details accept older responses and ignore malformed causes", () => {
  const error = (payload) => new APIError('failed', 422, payload, { method: 'GET', path: '/api/v1/tasks/task-1' })
  assert.equal(planFailureDetail(error({ error: 'failed' })), null)
  assert.equal(planFailureDetail(error({ details: { issue: [] } })), null)
  assert.equal(planFailureDetail(new Error('failed')), null)
  assert.deepEqual(planFailureDetail(error({ details: { issue: { summary: 'failed', causes: [null, { message: {} }, { field: {}, message: 'invalid field' }] } } })).causes, [{ field: '', reason: '', message: 'invalid field' }])
})

test("concurrent GETs for one path share a request and get separate copies", async () => {
  let calls = 0
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => {
    calls++
    await new Promise((resolve) => setTimeout(resolve, 5))
    return new Response(JSON.stringify({ items: [1] }), { status: 200, headers: { "content-type": "application/json" } })
  }
  try {
    const [a, b] = await Promise.all([api("/api/v1/shared"), api("/api/v1/shared")])
    assert.equal(calls, 1)
    assert.deepEqual(a, b)
    assert.notEqual(a, b)
    const controller = new AbortController()
    const aborted = api("/api/v1/shared", { signal: controller.signal })
    const kept = api("/api/v1/shared")
    controller.abort()
    await assert.rejects(aborted, (error) => error.name === "AbortError")
    assert.deepEqual(await kept, { items: [1] })
    assert.equal(calls, 2)
    await api("/api/v1/other", { method: "POST", body: "{}" }).catch(() => {})
    await api("/api/v1/other", { method: "POST", body: "{}" }).catch(() => {})
    assert.equal(calls, 4)
  } finally {
    globalThis.fetch = previousFetch
  }
})
