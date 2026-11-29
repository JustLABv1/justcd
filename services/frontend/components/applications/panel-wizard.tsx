"use client"

import { useState, type FormEvent, type ReactNode } from "react"
import Link from "next/link"
import { Button } from "@/components/panelui/button"
import { Card } from "@/components/panelui/card"
import { Field } from "@/components/panelui/field"
import { Select } from "@/components/panelui/select"
import { Steps } from "@/components/panelui/steps"
import { CheckboxCard, CheckboxField } from "@/components/ui-kit"

/**
 * PanelUI building blocks for the multi-step "new application" form. Step state and
 * validation stay in `useWizard` (see wizard.tsx); this file only draws them.
 */



/**
 * Label, control, help text and the native validation message, wired together by Field.
 * The wizard validates with the browser's constraint API, which raises a non-bubbling
 * "invalid" event; it is caught here (capture phase) and shown through Field.Error.
 */
export function PanelField({ label, hint, required, htmlFor, children, className }: { label: ReactNode; hint?: ReactNode; required?: boolean; /** Only for custom controls Field cannot see, such as a file drop zone. */ htmlFor?: string; children: ReactNode; className?: string }) {
  const [message, setMessage] = useState("")
  return (
    <Field
      className={className}
      invalid={message !== ""}
      onInvalidCapture={(event: FormEvent<HTMLDivElement>) => setMessage((event.target as HTMLInputElement).validationMessage || "This field is invalid.")}
      onInputCapture={() => setMessage("")}
    >
      <Field.Label required={required} {...(htmlFor ? ({ htmlFor } as object) : {})}>{label}</Field.Label>
      {children}
      {hint && <Field.Description>{hint}</Field.Description>}
      <Field.Error match={message !== ""}>{message}</Field.Error>
    </Field>
  )
}

export function PanelSelect({ id, value, onValueChange, items, placeholder, disabled, ariaLabel, className, size }: {
  id?: string
  value: string
  onValueChange: (value: string) => void
  items: { value: string; label: string; description?: ReactNode; icon?: ReactNode }[]
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
  className?: string
  size?: "sm" | "md" | "lg"
}) {
  return (
    <Select items={items.map(({ value: itemValue, label }) => ({ value: itemValue, label }))} value={value || null} onValueChange={(next) => onValueChange(next ?? "")} disabled={disabled}>
      <Select.Trigger id={id} aria-label={ariaLabel} size={size} className={`w-full ${className ?? ""}`}>
        <Select.Value placeholder={placeholder} />
      </Select.Trigger>
      <Select.Content>
        {items.map((item) => <Select.Item key={item.value} value={item.value} description={item.description} icon={item.icon}>{item.label}</Select.Item>)}
      </Select.Content>
    </Select>
  )
}

/** Draft options reuse the shared checkbox row. */
export const PanelCheckboxCard = CheckboxCard

/** A renderer choice saved with the enclosing wizard form. */
export function PanelCheckboxRow(props: { checked: boolean; onCheckedChange: (checked: boolean) => void; label: string; description?: string; id: string }) {
  return <CheckboxField {...props} />
}

/** Kustomize renderer toggles, drawn with PanelUI controls. */
export function PanelKustomizeOptions({ namespaceOverride, onNamespaceOverrideChange, helmEnabled, onHelmEnabledChange, idPrefix }: {
  namespaceOverride: boolean
  onNamespaceOverrideChange: (checked: boolean) => void
  helmEnabled: boolean
  onHelmEnabledChange: (checked: boolean) => void
  idPrefix: string
}) {
  return (
    <div className="space-y-3">
      <PanelCheckboxCard id={`${idPrefix}-namespace-override`} checked={namespaceOverride} onCheckedChange={onNamespaceOverrideChange} title="Apply namespace transform" description="Build once per selected namespace and set namespace metadata to that target." />
      <PanelCheckboxCard id={`${idPrefix}-helm-enabled`} checked={helmEnabled} onCheckedChange={onHelmEnabledChange} title="Enable Helm charts in Kustomize" description="Allows helmCharts from the Git revision. Helm may download pinned charts from public HTTPS repositories during rendering." />
    </div>
  )
}

export type PanelWizardStep = {
  /** Short name in the rail. */
  title: string
  /** The question the card asks, when it reads better than the rail name. */
  heading?: string
  description?: ReactNode
  /** What was chosen, shown under the step in the rail once it is done. */
  summary?: ReactNode
  content: ReactNode
}

/**
 * The step rail beside one Card per step. Every step page stays mounted (hidden) so all fields stay in
 * one <form>. The rail doubles as a running summary: a finished step shows what was chosen under it.
 */
export function PanelWizard({ step, onStepChange, idPrefix, steps, footer, notice, prefix = [], aside }: {
  step: number
  onStepChange: (step: number) => void
  idPrefix: string
  steps: PanelWizardStep[]
  footer: ReactNode
  /** An error for the current step, shown inside its card above the fields. */
  notice?: ReactNode
  /**
   * Finished steps that belong to the same task but are owned by the page around this wizard, such as
   * the publishing method. They lead the rail and number the steps, and pressing one returns to it.
   */
  prefix?: { title: string; summary?: ReactNode; onSelect: () => void }[]
  /** Quiet status for the whole task, such as the draft state: under the rail, or under the card on phones. */
  aside?: ReactNode
}) {
  const current = steps[step - 1]
  const offset = prefix.length
  const total = offset + steps.length
  return (
    <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[220px_minmax(0,720px)] lg:gap-10">
      <nav aria-label="Creation steps" className="hidden lg:sticky lg:top-6 lg:block">
        <Steps orientation="vertical" value={offset + step} onValueChange={(value) => value <= offset ? prefix[value - 1]?.onSelect() : onStepChange(value - offset)}>
          {prefix.map((item, index) => (
            <Steps.Item key={`prefix-${item.title}`} step={index + 1} completed>
              <Steps.Trigger type="button">
                <Steps.Indicator />
                <Steps.Title>{item.title}</Steps.Title>
                {item.summary ? <Steps.Description className="truncate text-xs">{item.summary}</Steps.Description> : null}
              </Steps.Trigger>
            </Steps.Item>
          ))}
          {steps.map((item, index) => (
            <Steps.Item key={item.title} step={offset + index + 1} completed={index + 1 < step}>
              <Steps.Trigger type="button">
                <Steps.Indicator />
                <Steps.Title>{item.title}</Steps.Title>
                {index + 1 < step && item.summary ? <Steps.Description className="truncate text-xs">{item.summary}</Steps.Description> : null}
              </Steps.Trigger>
            </Steps.Item>
          ))}
        </Steps>
        {aside && <div className="mt-8 border-t pt-4">{aside}</div>}
      </nav>

      <Card className="min-w-0">
        <Card.Header>
          <p className="text-xs font-medium text-muted-foreground">Step {offset + step} of {total}</p>
          <Card.Title as="h2">{current.heading ?? current.title}</Card.Title>
          {current.description && <Card.Description>{current.description}</Card.Description>}
          <div aria-hidden="true" className="col-span-full mt-3 flex gap-1 lg:hidden">
            {Array.from({ length: total }, (_, index) => <span key={index} className={`h-1 flex-1 rounded-full ${index < offset + step ? "bg-primary" : "bg-muted"}`} />)}
          </div>
        </Card.Header>
        <Card.Content>
          {notice}
          {steps.map((item, index) => (
            <div key={item.title} id={`${idPrefix}-step-${index + 1}`} hidden={step !== index + 1} className="min-w-0 space-y-5">{item.content}</div>
          ))}
        </Card.Content>
        <Card.Footer variant="panel" className="justify-between">{footer}</Card.Footer>
      </Card>
      {aside && <div className="lg:hidden">{aside}</div>}
    </div>
  )
}

/**
 * Keep Next distinct from the final submit control. Reusing its DOM button can
 * change its type during the click and submit the form before Review is shown.
 */
export function PanelWizardFooter({ step, isLast, onBack, onNext, submit, cancelHref, nextTitle }: { nextTitle?: string; step: number; isLast: boolean; onBack: () => void; onNext: () => void; submit: ReactNode; cancelHref: string }) {
  return (
    <>
      {step === 1
        ? <Button variant="ghost" nativeButton={false} render={<Link href={cancelHref} />}>Cancel</Button>
        : <Button type="button" variant="outline" onClick={onBack}>Back</Button>}
      {isLast ? <div key="submit">{submit}</div> : <Button key="next" type="button" onClick={(event) => { event.preventDefault(); onNext() }}>{nextTitle ? `Continue to ${nextTitle}` : "Continue"}</Button>}
    </>
  )
}

/** One group of the review step, with a way back to the step it came from. */
export function ReviewGroup({ title, onEdit, items }: { title: string; onEdit: () => void; items: { label: string; value: ReactNode }[] }) {
  return (
    <section className="space-y-2.5 border-t pt-4 first:border-t-0 first:pt-0">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{title}</h3>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onEdit}>Edit</Button>
      </div>
      <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        {items.map((item) => <div key={item.label} className="contents"><dt className="text-muted-foreground">{item.label}</dt><dd className="min-w-0 break-words">{item.value}</dd></div>)}
      </dl>
    </section>
  )
}
