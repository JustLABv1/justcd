import type { BackgroundTask } from "@/lib/types"

export type APIErrorCategory =
  | "validation"
  | "authentication"
  | "authorization"
  | "not_found"
  | "request"
  | "conflict"
  | "rate_limit"
  | "dependency"
  | "git"
  | "kubernetes"
  | "render"
  | "plan"
  | "sync"
  | "database"
  | "internal"
  | "network"
  | "protocol"
  | string

export type APIErrorMetadata = {
  schemaVersion: number | null
  code: string
  category: APIErrorCategory
  retryable: boolean
  remediation: string
  remediationUrl: string | null
}

export class APIError extends Error {
  constructor(
    message: string,
    status: number,
    payload: unknown,
    request: { method: string; path: string },
    cause?: unknown,
    metadata: Partial<APIErrorMetadata> = {}
  ) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = "APIError"
    this.status = status
    this.payload = payload
    this.request = request
    this.schemaVersion = metadata.schemaVersion ?? null
    this.code = metadata.code ?? "request.failed"
    this.category = metadata.category ?? "request"
    this.retryable = metadata.retryable ?? false
    this.remediation =
      metadata.remediation ?? "Review the request and try again."
    this.remediationUrl = metadata.remediationUrl ?? null
  }

  readonly status: number
  readonly payload: unknown
  readonly request: { method: string; path: string }
  readonly schemaVersion: number | null
  readonly code: string
  readonly category: APIErrorCategory
  readonly retryable: boolean
  readonly remediation: string
  readonly remediationUrl: string | null
}

export type PlanFailureDetail = {
  summary: string
  action?: string
  resource?: { kind: string; namespace: string; name: string; apiVersion: string }
  causes: { field: string; reason: string; message: string }[]
}

/** Read the versioned plan diagnostic; older and malformed responses remain usable. */
export function planFailureDetail(error: unknown): PlanFailureDetail | null {
  if (!(error instanceof APIError)) return null
  const record = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null
  const payload = record(error.payload)
  const issue = record(record(payload?.details)?.issue)
  if (!issue || typeof issue.summary !== "string") return null
  const text = (value: unknown) => typeof value === "string" ? value.slice(0, 4000) : ""
  const resource = record(issue.resource)
  return {
    summary: text(issue.summary),
    action: text(issue.action) || undefined,
    resource: resource && typeof resource.kind === "string" && typeof resource.name === "string" ? {
      kind: text(resource.kind), name: text(resource.name), namespace: text(resource.namespace), apiVersion: text(resource.apiVersion),
    } : undefined,
    causes: Array.isArray(issue.causes) ? issue.causes.slice(0, 20).flatMap((value) => {
      const cause = record(value)
      return cause && typeof cause.message === "string" ? [{ field: text(cause.field), reason: text(cause.reason), message: text(cause.message) }] : []
    }) : [],
  }
}

function fallbackErrorMetadata(status: number): APIErrorMetadata {
  if (status === 0) {
    return {
      schemaVersion: null,
      code: "network.unreachable",
      category: "network",
      retryable: false,
      remediation:
        "Check your network connection and refresh the current state before retrying.",
      remediationUrl: null,
    }
  }
  if (status === 400 || status === 422) {
    return {
      schemaVersion: null,
      code: "request.invalid",
      category: "validation",
      retryable: false,
      remediation:
        "Review the submitted values and correct the invalid fields.",
      remediationUrl: null,
    }
  }
  if (status === 401) {
    return {
      schemaVersion: null,
      code: "authentication.required",
      category: "authentication",
      retryable: false,
      remediation: "Sign in again to continue.",
      remediationUrl: "/login",
    }
  }
  if (status === 403) {
    return {
      schemaVersion: null,
      code: "authorization.denied",
      category: "authorization",
      retryable: false,
      remediation:
        "Confirm that your account has the required workspace role or administrator access.",
      remediationUrl: null,
    }
  }
  if (status === 404) {
    return {
      schemaVersion: null,
      code: "resource.not_found",
      category: "not_found",
      retryable: false,
      remediation:
        "Refresh the page and confirm that the resource still exists.",
      remediationUrl: null,
    }
  }
  if (status === 408) {
    return {
      schemaVersion: null,
      code: "request.timeout",
      category: "request",
      retryable: false,
      remediation:
        "Refresh the current state before trying this request again.",
      remediationUrl: null,
    }
  }
  if (status === 409) {
    return {
      schemaVersion: null,
      code: "state.conflict",
      category: "conflict",
      retryable: false,
      remediation: "Refresh and review the latest state before trying again.",
      remediationUrl: null,
    }
  }
  if (status === 429) {
    return {
      schemaVersion: null,
      code: "request.rate_limited",
      category: "rate_limit",
      retryable: true,
      remediation: "Wait briefly, then retry the request.",
      remediationUrl: null,
    }
  }
  if (status === 502 || status === 503 || status === 504) {
    return {
      schemaVersion: null,
      code: "dependency.unavailable",
      category: "dependency",
      retryable: true,
      remediation:
        "Check the connected service and retry when it is available.",
      remediationUrl: null,
    }
  }
  if (status >= 500) {
    return {
      schemaVersion: null,
      code: "internal.error",
      category: "internal",
      retryable: false,
      remediation:
        "Retry after checking JustCD service health. If the problem continues, contact an administrator.",
      remediationUrl: null,
    }
  }
  return {
    schemaVersion: null,
    code: "request.failed",
    category: "request",
    retryable: false,
    remediation: "Review the request and try again.",
    remediationUrl: null,
  }
}

function errorMetadata(status: number, payload: unknown): APIErrorMetadata {
  const fallback = fallbackErrorMetadata(status)
  if (typeof payload !== "object" || payload === null || Array.isArray(payload))
    return fallback
  const value = payload as Record<string, unknown>
  if (value.schemaVersion !== 1) return fallback

  const remediationUrl =
    value.remediationUrl === undefined
      ? fallback.remediationUrl
      : typeof value.remediationUrl === "string" &&
          value.remediationUrl.startsWith("/") &&
          !value.remediationUrl.startsWith("//") &&
          !value.remediationUrl.includes("\\")
        ? value.remediationUrl
        : null

  return {
    schemaVersion: 1,
    code:
      typeof value.code === "string" && value.code.trim()
        ? value.code
        : fallback.code,
    category:
      typeof value.category === "string" && value.category.trim()
        ? value.category
        : fallback.category,
    retryable:
      typeof value.retryable === "boolean"
        ? value.retryable
        : fallback.retryable,
    remediation:
      typeof value.remediation === "string" && value.remediation.trim()
        ? value.remediation
        : fallback.remediation,
    remediationUrl,
  }
}

function csrfToken() {
  if (typeof document === "undefined") return ""
  const match = document.cookie.match(/(?:^|;\s*)justcd_csrf=([^;]+)/)
  return match ? decodeURIComponent(match[1]) : ""
}

// XHR provides upload progress; response/error decoding remains shared with api().
function uploadResponse(
  path: string,
  method: string,
  headers: Headers,
  body: FormData,
  onProgress: (percent: number) => void,
  signal?: AbortSignal | null
): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException("Upload aborted", "AbortError")); return }
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    signal?.addEventListener("abort", abort, { once: true })
    xhr.onloadend = () => signal?.removeEventListener("abort", abort)
    xhr.open(method, path)
    headers.forEach((value, key) => xhr.setRequestHeader(key, value))
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable)
        onProgress(
          Math.min(99, Math.floor((event.loaded / event.total) * 100))
        )
    }
    xhr.upload.onload = () => onProgress(100)
    xhr.onload = () =>
      resolve(
        new Response(xhr.status === 204 ? null : xhr.responseText, {
          status: xhr.status,
          statusText: xhr.statusText,
          headers: {
            "content-type": xhr.getResponseHeader("content-type") ?? "",
          },
        })
      )
    xhr.onerror = () =>
      reject(
        new Error(
          "The upload connection was interrupted. Check the application's publishing status before retrying."
        )
      )
    xhr.onabort = () => reject(new DOMException("Upload aborted", "AbortError"))
    xhr.send(body)
  })
}

/** GETs already on their way, keyed by path; see `api`. */
const inflight = new Map<string, { promise: Promise<unknown>; consumers: number }>()

/** Rejects as soon as `signal` aborts, without cancelling the shared request. */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
    signal.addEventListener("abort", abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

/**
 * Pages mount several hooks that ask for the same thing (the session, the
 * workspace list) at the same moment. Plain GETs for the same path share one
 * request while it is in flight; every caller after the first gets its own
 * copy, so no caller can change another's data.
 */
export async function api<T>(
  path: string,
  init: RequestInit = {},
  onUploadProgress?: (percent: number) => void
): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase()
  if (method !== "GET" || init.body || init.headers || onUploadProgress) return send<T>(path, init, onUploadProgress)
  let entry = inflight.get(path)
  if (!entry) {
    const promise: Promise<unknown> = send<T>(path, { method: "GET" }).finally(() => {
      if (inflight.get(path)?.promise === promise) inflight.delete(path)
    })
    entry = { promise, consumers: 0 }
    inflight.set(path, entry)
  }
  const first = entry.consumers++ === 0
  const result = entry.promise.then((value) => (first || value === null || typeof value !== "object" ? value : structuredClone(value)) as T)
  return abortable(result, init.signal)
}

async function send<T>(
  path: string,
  init: RequestInit,
  onUploadProgress?: (percent: number) => void
): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase()
  const headers = new Headers(init.headers)
  if (
    init.body &&
    !(init.body instanceof FormData) &&
    !headers.has("content-type")
  )
    headers.set("content-type", "application/json")
  if (method !== "GET" && method !== "HEAD") {
    const csrf = csrfToken()
    if (csrf) headers.set("x-csrf-token", csrf)
  }
  let response: Response
  try {
    response =
      onUploadProgress && init.body instanceof FormData
        ? await uploadResponse(
            path,
            method,
            headers,
            init.body,
            onUploadProgress,
            init.signal
          )
        : await fetch(path, {
            ...init,
            headers,
            cache: "no-store",
            credentials: "same-origin",
          })
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") throw cause
    if (typeof window !== "undefined")
      window.dispatchEvent(new Event("justcd:service-unavailable"))
    throw new APIError(
      errorMessage(cause),
      0,
      null,
      { method, path },
      cause,
      fallbackErrorMetadata(0)
    )
  }

  const contentType = response.headers.get("content-type") ?? ""
  let payload: unknown
  try {
    payload = contentType.includes("json")
      ? await response.json()
      : await response.text()
  } catch (cause) {
    throw new APIError(
      "The server returned a response that could not be read.",
      response.status,
      null,
      { method, path },
      cause,
      {
        schemaVersion: null,
        code: "response.unreadable",
        category: "protocol",
        retryable: false,
        remediation:
          "Retry the request. If it continues, check the JustCD API service and response format.",
      }
    )
  }
  if (!response.ok) {
    if (response.status >= 500 && typeof window !== "undefined")
      window.dispatchEvent(new Event("justcd:service-unavailable"))
    const message =
      typeof payload === "object" && payload && "error" in payload
        ? String((payload as { error: unknown }).error)
        : response.statusText || "Request failed"
    throw new APIError(
      message,
      response.status,
      payload,
      { method, path },
      undefined,
      errorMetadata(response.status, payload)
    )
  }
  return payload as T
}

/**
 * POST that accepts newline-delimited JSON progress events. The server sends
 * {"stage": "..."} lines, then {"result": ...} or {"error": "...", "status": n}.
 * Plain JSON responses (validation errors before streaming starts) are handled too.
 */
export async function apiStream<T>(
  path: string,
  body: unknown,
  { onStage, signal }: { onStage?: (stage: string) => void; signal?: AbortSignal } = {}
): Promise<T> {
  const headers = new Headers({ "content-type": "application/json", accept: "application/x-ndjson" })
  const csrf = csrfToken()
  if (csrf) headers.set("x-csrf-token", csrf)
  const request = { method: "POST", path }
  let response: Response
  try {
    response = await fetch(path, { method: "POST", headers, body: JSON.stringify(body), cache: "no-store", credentials: "same-origin", signal })
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") throw cause
    throw new APIError(errorMessage(cause), 0, null, request, cause, fallbackErrorMetadata(0))
  }
  if (!response.ok || !(response.headers.get("content-type") ?? "").includes("ndjson")) {
    let payload: unknown = null
    try {
      payload = (response.headers.get("content-type") ?? "").includes("json") ? await response.json() : await response.text()
    } catch {
      /* keep the null payload */
    }
    if (response.ok) return payload as T
    const message = typeof payload === "object" && payload && "error" in payload ? String((payload as { error: unknown }).error) : response.statusText || "Request failed"
    throw new APIError(message, response.status, payload, request, undefined, errorMetadata(response.status, payload))
  }
  const reader = response.body?.getReader()
  if (!reader) throw new APIError("The server returned a stream that could not be read.", response.status, null, request, undefined, fallbackErrorMetadata(response.status))
  const decoder = new TextDecoder()
  let buffer = ""
  const handle = (line: string): { done: true; value: T } | null => {
    if (!line.trim()) return null
    const event = JSON.parse(line) as { stage?: string; result?: T; error?: string; status?: number }
    if (event.stage) onStage?.(event.stage)
    if (event.error) {
      const status = event.status ?? 500
      throw new APIError(event.error, status, event, request, undefined, errorMetadata(status, event))
    }
    return event.result !== undefined ? { done: true, value: event.result } : null
  }
  for (;;) {
    const { value, done } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    let newline: number
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const finished = handle(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      if (finished) return finished.value
    }
    if (done) break
  }
  const finished = handle(buffer)
  if (finished) return finished.value
  throw new APIError("The analysis ended without a result. Try again.", response.status, null, request, undefined, fallbackErrorMetadata(response.status))
}

export function apiPost<T>(path: string, value?: unknown) {
  return api<T>(path, { method: "POST", body: JSON.stringify(value ?? {}) })
}

export function taskError(task: BackgroundTask) {
  const payload = task.result
  const message =
    typeof payload === "object" && payload && "error" in payload
      ? String(payload.error)
      : "Background work failed."
  const status = task.httpStatus ?? 500
  return new APIError(
    message,
    status,
    payload,
    { method: "GET", path: `/api/v1/tasks/${task.id}` },
    undefined,
    errorMetadata(status, payload)
  )
}

export async function waitForTask<T>(
  initial: BackgroundTask<T>,
  signal: AbortSignal
): Promise<T> {
  let task = initial
  while (task.status === "queued" || task.status === "running") {
    await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted()
      const abort = () => {
        clearTimeout(timer)
        reject(new DOMException("Aborted", "AbortError"))
      }
      const timer = window.setTimeout(() => {
        signal.removeEventListener("abort", abort)
        resolve()
      }, 1000)
      signal.addEventListener("abort", abort, { once: true })
    })
    task = await api<BackgroundTask<T>>(
      `/api/v1/tasks/${encodeURIComponent(task.id)}`,
      { signal }
    )
  }
  if (task.status === "failed") throw taskError(task)
  return task.result as T
}

// Retrying a lost queue response with the same key cannot execute a second task.
export async function apiPostIdempotent<T>(
  path: string,
  value: unknown,
  signal?: AbortSignal
) {
  const key = crypto.randomUUID()
  const init = {
    method: "POST",
    body: JSON.stringify(value ?? {}),
    headers: { "idempotency-key": key },
    signal,
  }
  try {
    return await api<T>(path, init)
  } catch (cause) {
    if (
      cause instanceof APIError &&
      (cause.status === 0 || cause.status >= 500)
    )
      return api<T>(path, init)
    throw cause
  }
}

export function submitTask<T>(
  path: string,
  value: unknown,
  signal: AbortSignal
) {
  return apiPostIdempotent<BackgroundTask<T>>(path, value, signal)
}

export function apiDelete<T>(path: string) {
  return api<T>(path, { method: "DELETE" })
}

export function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Something went wrong. Please try again."
}
