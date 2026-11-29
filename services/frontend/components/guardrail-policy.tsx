"use client"

import { Alert } from "@/components/panelui/alert"
import { useEffect, useId, useState } from "react"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Checkbox } from "@/components/panelui/checkbox"
import { FormSelect } from "@/components/form-select"
import { Input } from "@/components/panelui/input"
import { Disclosure } from "@/components/ui/collapsible"
import {
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from "@/components/settings/settings-section"
import { api, errorMessage } from "@/lib/api"
import type { GuardrailPolicy, Plan } from "@/lib/types"

const rules = [
  ["privileged-containers", "Privileged containers and host access"],
  ["mutable-image-tags", "Images without an immutable SHA-256 digest"],
  ["missing-resource-limits", "Missing CPU or memory limits"],
  ["public-services", "Public services"],
  ["forbidden-namespaces", "Forbidden namespaces"],
  ["invalid-schema", "Unknown or mistyped fields in built-in Kubernetes resources"],
  ["invalid-metadata", "Invalid resource names and labels"],
  ["selector-mismatch", "Workload selectors that do not match pod labels"],
] as const

export function GuardrailPolicyPanel({ workspaceId }: { workspaceId: string }) {
  const prefix = useId()
  const [config, setConfig] = useState<GuardrailPolicy | null>(null)
  const [namespaces, setNamespaces] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const path = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/guardrail-policy`
  useEffect(() => {
    let active = true
    api<GuardrailPolicy>(path)
      .then((value) => {
        if (active) {
          setConfig(value)
          setNamespaces(value.forbiddenNamespaces?.join(", ") ?? "")
        }
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause))
      })
    return () => {
      active = false
    }
  }, [path])
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      const value = await api<GuardrailPolicy>(path, {
        method: "PUT",
        body: JSON.stringify({
          ...config,
          forbiddenNamespaces: namespaces
            .split(",")
            .map((n) => n.trim())
            .filter(Boolean),
        }),
      })
      setConfig(value)
      setNamespaces(value.forbiddenNamespaces?.join(", ") ?? "")
      setSaved(true)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <SettingsSection
      title="Deployment guardrails"
      description="Check desired resources before approval and deployment. Policy changes require existing plans to be reviewed again."
    >
      {error && (
        <p role="alert" className="px-5 py-4 text-sm text-destructive">
          {error}
        </p>
      )}
      {!config && !error && (
        <p role="status" className="px-5 py-4 text-sm text-muted-foreground">
          Loading deployment guardrails…
        </p>
      )}
      {config && (
        <form onSubmit={save} onChange={() => setSaved(false)}>
          <SettingsGroup>
            <SettingsRow
              label={<label htmlFor={`${prefix}-mode`}>Enforcement mode</label>}
              description="What happens when a check finds a violation."
              action={
                <FormSelect
                  id={`${prefix}-mode`}
                  className="w-full sm:w-72"
                  value={config.mode}
                  disabled={busy}
                  onValueChange={(mode) => {
                    setConfig({ ...config, mode: mode as GuardrailPolicy["mode"] })
                    setSaved(false)
                  }}
                  items={[
                    { value: "audit", label: "Audit — record findings" },
                    { value: "warn", label: "Warn — highlight findings" },
                    { value: "block", label: "Block — prevent deployment" },
                  ]}
                />
              }
            />
            <fieldset disabled={busy} className="min-w-0 space-y-3 px-5 py-4">
              <legend className="float-left mb-3 w-full text-sm font-medium">
                Enabled checks
                <span className="mt-1 block font-normal text-muted-foreground">
                  {rules.length - (config.disabledRules?.length ?? 0)} of {rules.length} checks run on every plan.
                </span>
              </legend>
              <div className="clear-both grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                {rules.map(([rule, label]) => (
                  <label key={rule} className="flex items-start gap-3 text-sm" htmlFor={`${prefix}-${rule}`}>
                    <Checkbox
                      id={`${prefix}-${rule}`}
                      className="mt-0.5"
                      checked={!config.disabledRules?.includes(rule)}
                      onCheckedChange={(enabled) => {
                        setConfig({
                          ...config,
                          disabledRules: enabled
                            ? config.disabledRules?.filter((r) => r !== rule)
                            : [...(config.disabledRules ?? []), rule],
                        })
                        setSaved(false)
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            <SettingsRow
              label={<label htmlFor={`${prefix}-namespaces`}>Forbidden namespaces</label>}
              description={<span id={`${prefix}-hint`}>Comma-separated exact names. Checked by the forbidden namespaces rule.</span>}
              action={
                <Input
                  id={`${prefix}-namespaces`}
                  className="w-full sm:w-72"
                  value={namespaces}
                  disabled={busy}
                  placeholder="kube-system, production"
                  onChange={(event) => setNamespaces(event.target.value)}
                  aria-describedby={`${prefix}-hint`}
                />
              }
            />
            <div className="flex flex-wrap items-center justify-end gap-3 px-5 py-4">
              {saved && (
                <p role="status" className="mr-auto text-sm text-muted-foreground">
                  Guardrails saved. Existing plans need a fresh review.
                </p>
              )}
              <Button type="submit" disabled={busy} loading={busy}>
                Save guardrails
              </Button>
            </div>
          </SettingsGroup>
        </form>
      )}
    </SettingsSection>
  )
}

/**
 * One chip for the policy outcome. Findings need room to be read, so they still
 * open as the full evidence alert; a clean result is just a quiet chip.
 */
export function PolicySummary({ plan }: { plan: Plan }) {
  const evaluation = plan.policyEvaluation
  if (!evaluation) return null
  if (evaluation.results.length > 0) return null
  return <Badge variant="success" dot title="All enabled policy checks passed" aria-label={`Deployment policies, ${evaluation.mode} mode: all checks passed`}>Policies passed · {evaluation.mode}</Badge>
}

export function PolicyEvidence({ plan, inline = false, className = "mb-4" }: { plan: Plan; inline?: boolean; className?: string }) {
  const evaluation = plan.policyEvaluation
  if (!evaluation) return null
  const blocked = evaluation.mode === "block" && evaluation.results.length > 0
  return (
    <Alert
      aria-label="Deployment policy results"
      variant={inline ? "inline" : "plain"}
      className={className}
      tone={blocked ? "destructive" : evaluation.mode === "warn" && evaluation.results.length ? "warning" : "success"}
    >
      <Alert.Icon />
      <Alert.Title>
        Deployment policies · {evaluation.mode} · {evaluation.results.length}{" "}
        finding(s)
      </Alert.Title>
      <Alert.Description>
        {blocked
          ? "Deployment is blocked. Approval cannot override these violations."
          : evaluation.results.length
            ? "These findings allow deployment under the saved enforcement mode."
            : "All enabled policy checks passed."}
      </Alert.Description>
      {evaluation.results.length > 0 && (
        <Disclosure summary="Review policy findings" className="col-span-2 col-start-2 mt-3 min-w-0">
          <ul className="space-y-3">
            {evaluation.results.map((result, index) => (
              <li key={index} className="text-sm">
                <p className="font-medium break-words">
                  {result.resource.kind}{" "}
                  {result.resource.namespace
                    ? `${result.resource.namespace}/`
                    : ""}
                  {result.resource.name}
                </p>
                <p className="mt-1 font-mono text-xs break-all">
                  {result.rule}
                </p>
                <p className="mt-1 break-words">{result.evidence}</p>
                <p className="mt-1 break-words text-muted-foreground">
                  {result.remediation}
                </p>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </Alert>
  )
}
