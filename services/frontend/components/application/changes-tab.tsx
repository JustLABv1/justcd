"use client"

import { SyncReview, RecreationGuide, type ReviewContext } from "./sync-review"
import { originLabels } from "@/lib/sync-review"
import { useToast } from "@/components/toast-provider"
import { Section } from "@/components/section"

import { useEffect, useMemo, useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon, RefreshIcon } from "@hugeicons/core-free-icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/panelui/tooltip"
import { Alert } from "@/components/panelui/alert"
import { Card } from "@/components/panelui/card"
import { RowActions } from "@/components/action-menu"
import { diffId, safeIgnorePath, sameIdentity } from "@/components/application/helpers"
import { ConfirmDisclosure } from "@/components/confirm-disclosure"
import { PlanRiskCard } from "@/components/ai-plan-risk"
import { ApproverAvatar, PlanApprovalPanel } from "@/components/plan-approval-panel"
import { AvatarGroup } from "@/components/panelui/avatar"
import { PlanImpact } from "./plan-impact"
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle } from "@/components/panelui/sheet"
import { ErrorOutput } from "@/components/error-output"
import { ErrorDetailsButton } from "@/components/error-details"
import { taskPending } from "@/hooks/background-tasks"
import { errorMessage, taskError } from "@/lib/api"
import { RunProgressStages } from "@/components/application/run-progress"
import { planLifecycleProgress, planRunProgress, scheduleHold } from "@/lib/run-progress"
import { immutablePaths, planDisplayStatus, planReviewStatus } from "@/lib/plan-review"
import { ManifestDiff } from "@/components/manifest-diff"
import { imageScansBranch, usePlanImageScans } from "@/components/application/plan-image-scans"
import { PlanReview } from "@/components/plan-review"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { Disclosure } from "@/components/ui/collapsible"
import { FormSelect } from "@/components/form-select"
import { Input } from "@/components/panelui/input"
import { Switch } from "@/components/panelui/switch"
import { Combobox } from "@/components/panelui/combobox"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/panelui/textarea"
import { CheckboxCard, EmptyState, StatusBadge } from "@/components/ui-kit"
import type { Change, FieldExclusion, Identity, RecreationSelection, IgnoreRule, PlanApprovalSummary, PlanRecord, Operation, BackgroundTask } from "@/lib/types"

const kindTone = { create: "success", update: "info", delete: "destructive" } as const

const changeIdentityKey = (change: Change) => diffId(change.identity)

function PlanLoading({ label }: { label: string }) {
  return <div role="status" aria-label={label} className="space-y-4 p-5 sm:p-6"><span className="sr-only">{label}…</span><div aria-hidden="true" className="space-y-3"><Skeleton className="h-5 w-2/3 max-w-72 motion-reduce:animate-none" /><Skeleton className="h-4 w-full max-w-lg motion-reduce:animate-none" /><Skeleton className="h-4 w-4/5 max-w-md motion-reduce:animate-none" /></div></div>
}

function DiffCard({ linkPlanId, selectionDirty, savingSelection, onSaveSelection, recreationPolicy = "", onRecreationChange, retainedNamespace = false, readOnly = false, change, canSelect, canManageIgnores, excluded, excludedPaths, permanentResourceIgnore, permanentFieldIgnores, reason, onReasonChange, onToggleResource, onToggleField, onSaveIgnore, busy, ignored = false }: {
  linkPlanId?: string
  selectionDirty: boolean
  savingSelection: boolean
  onSaveSelection: () => void
  recreationPolicy?: string
  onRecreationChange?: (policy: string) => void
  retainedNamespace?: boolean
  change: Change
  readOnly?: boolean
  canSelect: boolean
  canManageIgnores: boolean
  excluded: boolean
  excludedPaths: string[]
  permanentResourceIgnore: boolean
  permanentFieldIgnores: string[]
  reason: string
  onReasonChange: (reason: string) => void
  onToggleResource: () => void
  onToggleField: (path: string) => void
  onSaveIgnore: (path: string) => void
  busy: boolean
  ignored?: boolean
}) {
  const toast = useToast()
  const name = `${change.identity.kind} ${change.identity.namespace ? `${change.identity.namespace}/` : ""}${change.identity.name}`
  const fieldPaths = useMemo(() => (change.changedPaths ?? []).filter(safeIgnorePath), [change.changedPaths])
  const immutable = useMemo(() => immutablePaths(change), [change])
  const showFields = fieldPaths.length > 0 && change.kind !== "delete"
  const ignorableFields = fieldPaths.filter((path) => !permanentFieldIgnores.includes(path))
  const [chosenField, setIgnoreField] = useState("")
  const ignoreField = ignorableFields.includes(chosenField) ? chosenField : ignorableFields[0] ?? ""
  return <Card id={diffId(change.identity)} className="scroll-mt-6 min-w-0">
    <Card.Header><div className="flex flex-wrap items-center gap-2">
      <Badge variant={ignored ? "secondary" : kindTone[change.kind]} className="uppercase">{retainedNamespace ? "Kept" : ignored ? "Excluded" : change.kind}</Badge>
      <span className="min-w-0 flex-1 break-words text-sm font-medium">{name}</span>
      {change.origin && <Badge variant="outline">{originLabels[change.origin]}</Badge>}
      {linkPlanId && <Button size="sm" variant="ghost" onClick={async()=>{
        const url=new URL(window.location.href)
        url.searchParams.set("tab","changes")
        url.searchParams.set("planId",linkPlanId)
        url.searchParams.set("resource",(ignored?"ignored:":"")+diffId(change.identity))
        try {await navigator.clipboard.writeText(url.href);toast.success("Change link copied.")} catch(cause){toast.error("Could not copy the change link.",cause)}
      }}>Copy link</Button>}
      {change.takeover && <Badge variant="warning">Field ownership takeover</Badge>}
      {change.identity.clusterScoped && <Badge variant="outline">cluster-wide</Badge>}
    </div></Card.Header>
    <Card.Content className="space-y-4">
    {ignored && <Alert tone="info" variant="inline" role="status" ><Alert.Icon /><Alert.Title>Excluded difference — no changes will be applied for this entry.</Alert.Title><Alert.Description>{retainedNamespace ? "This namespace will remain in Kubernetes after the application’s other resources are deleted." : <>{change.ignoreReason || "Excluded from this sync."} The diff below shows the difference between live state and Git, not a scheduled update.</>}</Alert.Description></Alert>}
    {!ignored && change.kind === "delete" && <Alert tone="destructive" variant="inline" role="alert" ><Alert.Icon /><Alert.Title>{readOnly ? "This snapshot proposed deleting this resource" : `${name} will be deleted`}</Alert.Title><Alert.Description>{readOnly ? `This old plan can’t be applied. Refresh the plan to review ${name} again.` : "This may interrupt service or remove persisted data."}</Alert.Description></Alert>}
    {!ignored && change.validationBlocked && <Alert tone="destructive" variant="inline" role="alert"><Alert.Icon /><Alert.Title>Update failed validation</Alert.Title><Alert.Description>{change.validationBlocked}</Alert.Description></Alert>}
    {!ignored && !change.validationBlocked && !change.recreationRequired && immutable.length>0 && <Alert tone="warning" variant="inline" role="alert" ><Alert.Icon /><Alert.Title>Immutable-field update · replacement requires separate review</Alert.Title><Alert.Description>Kubernetes may reject updates to {immutable.join(", ")}. JustCD does not automatically replace this resource. Review a deliberate deletion/recreation separately before applying.</Alert.Description></Alert>}
    {!ignored && change.recreationRequired && <section aria-label={`Recreation of ${name}`} className="space-y-3 text-sm">
      <p className="font-semibold text-destructive">{change.recreation ? `Delete and recreate StatefulSet · ${change.recreation.propagationPolicy}` : "Immutable StatefulSet update · recreation or exclusion required"}</p>
      <p>Deletes the controller and recreates it from the reviewed manifest. Requires fresh owner approval and can interrupt service.</p>
      {change.recreationBlocked && <p role="alert" className="font-medium">{change.recreationBlocked}</p>}
      <div className="flex flex-wrap items-start gap-3">
        {canSelect && onRecreationChange && <RecreationGuide change={change} policy={recreationPolicy} disabled={busy} excluded={excluded} choose={onRecreationChange} toggle={onToggleResource}/>}
        {selectionDirty && <span className="text-muted-foreground">{excluded?"Excluded":recreationPolicy||"No replacement selected"}</span>}
        {selectionDirty && canSelect && <Button size="sm" onClick={onSaveSelection} loading={savingSelection} disabled={busy}>Save selection</Button>}
      </div>
      {selectionDirty && canSelect && <p role="status" className="font-medium text-primary">Unsaved selection. Save to create a new plan for review; previous approvals will be cleared.</p>}
      <Disclosure summary="How recreation works"><p className="text-muted-foreground">Orphan waits for ownership to be released before recreation. Foreground and Background delete dependent Pods; JustCD waits for the reviewed dependents to disappear before recreating. Both PVC retention policies must be Retain, and unsafe PVC owner references block recreation. Existing claims are reused, not resized by claim-template changes. Orphaning does not guarantee an uninterrupted rollout, and cascading deletion does not provide ordered shutdown or PodDisruptionBudget protection.</p></Disclosure>
      {change.recreation && <div><p className="font-medium">Reviewed dependents ({change.recreation.dependencies?.length ?? 0})</p><ul className="mt-1 max-h-40 overflow-auto break-all text-muted-foreground">{change.recreation.dependencies?.map(dep => <li key={`${dep.kind}/${dep.uid}`}>{dep.kind} {dep.name} · {dep.kind === "PersistentVolumeClaim" ? "retain" : change.recreation?.propagationPolicy === "Orphan" ? "orphan" : "delete"}</li>)}</ul><p className="mt-2">If recreation fails after deletion, inspect cluster state and the operation’s recovery checkpoint. JustCD will not automatically replay the deletion.</p></div>}
    </section>}
    {(change.ignoredPaths?.length??0)>0 && <Alert tone="info" variant="inline" ><Alert.Icon /><Alert.Title>Ignored fields · not applied</Alert.Title><Alert.Description><span className="break-all font-mono text-xs">{change.ignoredPaths?.join(", ")}</span></Alert.Description></Alert>}
    <ManifestDiff key={diffId(change.identity)} before={change.before} after={change.after} excluded={ignored} changedPaths={change.changedPaths} takeover={change.takeover} />
    {(canSelect || canManageIgnores) && <Disclosure className="py-3" summary={`Exclusions & ignore rules${excluded || excludedPaths.length ? ` · ${excluded ? "whole resource" : `${excludedPaths.length} fields`} selected` : ""}`}>
      <div className="space-y-3">
        <CheckboxCard checked={permanentResourceIgnore || excluded} disabled={!canSelect || permanentResourceIgnore} onCheckedChange={onToggleResource} title={permanentResourceIgnore ? "Resource is ignored permanently" : "Exclude this resource from this plan"} />
        {showFields && <div className="space-y-2">
          <p className="text-sm font-medium">Select changed fields</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{fieldPaths.map((path) => {
            const permanent = permanentFieldIgnores.includes(path)
            return <CheckboxCard key={path} checked={permanent || excludedPaths.includes(path)} disabled={!canSelect || permanent} onCheckedChange={() => onToggleField(path)} title={<span className="break-all font-mono">{path}</span>} description={permanent ? "Ignored by a persistent rule" : "Skip this field for this plan"} />
          })}</div>
          <p className="text-sm text-muted-foreground">Field ignores require another Kubernetes field manager to own the value first. Lists can only be excluded as a whole; JustCD validates ownership before saving.</p>
        </div>}
        {canManageIgnores && <Disclosure className="pt-3" summary="Permanent ignore rule…">
          <div className="space-y-2.5">
            <Textarea aria-label={`Reason for ignoring ${name}`} minRows={2} value={reason} onChange={(event) => onReasonChange(event.target.value)} placeholder="Why should future plans ignore this? (required)" className="min-h-16 resize-y" maxLength={500} />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy || permanentResourceIgnore || reason.trim().length < 5} onClick={() => onSaveIgnore("")}>{permanentResourceIgnore ? "Resource already ignored" : "Ignore resource in future plans"}</Button>
              {ignorableFields.length > 0 && change.kind !== "delete" && <div className="flex min-w-0 flex-wrap items-center gap-2">
                <FormSelect ariaLabel={`Field of ${name} to ignore`} size="sm" className="min-w-48 max-w-full" value={ignoreField} onValueChange={setIgnoreField} items={ignorableFields.map((path) => ({ value: path, label: path }))} />
                <Button size="sm" variant="outline" disabled={busy || reason.trim().length < 5 || !ignoreField} onClick={() => onSaveIgnore(ignoreField)}>Ignore field in future plans</Button>
              </div>}
            </div>
            <p className="text-sm text-muted-foreground">Only workspace owners can change permanent rules. Each change is audited and invalidates existing plans.</p>
          </div>
        </Disclosure>}
        {!canManageIgnores && canSelect && <p className="text-sm text-muted-foreground">Permanent ignore rules can be managed by workspace owners.</p>}
      </div>
    </Disclosure>}
  </Card.Content>
  </Card>
}

/** What a plan contains, in a few words. The timestamp alone says nothing about whether anything changed. */
function planSummary(plan: PlanRecord) {
  if (plan.plan.rollback) return "Rollback"
  if (plan.plan.decommission) return "Deletion"
  const count = plan.plan.changes.length
  return count === 0 ? "No changes" : `${count} ${count === 1 ? "change" : "changes"}`
}

/**
 * Every refresh records a plan, so most of the history is empty plans that differ
 * only by time. Keep plans with changes, the newest plan and the open one.
 */
function planPickerItems(plans: PlanRecord[], activeId: string | undefined, now: number, scheduledId?:string) {
  return plans
    .filter((plan, index) => index === 0 || plan.id === activeId || plan.plan.rollback || plan.plan.decommission || plan.plan.changes.length > 0)
    .map((plan) => {
      const status = plan.id===scheduledId ? "scheduled" : planDisplayStatus(plan, now)
      const when = new Date(plan.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
      // A plan without changes that the reconciler closed was a check, not a deployment.
      const noop = status === "applied" && plan.plan.changes.length === 0 && !plan.plan.rollback && !plan.plan.decommission
      return { value: plan.id, label: [planSummary(plan), when, noop ? "checked" : status === "current" ? null : status].filter(Boolean).join(" · ") }
    })
}

export function ChangesTab({ reviewContext, workspaceId, plans, activePlan, onSelectPlan, plansLoading, plansError, retryingPlans, onRetryPlans, decommissioning, canDeploy, canApprove, busy, hasPendingOperation, pendingAction, hasOwnershipConflict, onReviewOwnershipConflict, reviewResource, onReviewResourceChange, selectionResources, selectionFields, selectionRecreations = [], onRecreationChange, selectionDirty, onToggleResource, onToggleField, onResetSelection, onSaveSelection, ignoreRules, ignoreReasons, onIgnoreReasonChange, onSaveIgnore, onRemoveRule, requiredApprovals, approvedApprovals, approvalsComplete, approverRoles, approverMembers, approverOwners = [], approvalSummary, approvalError = null, autoApplyAfterApproval = false, approvalComment, onApprovalCommentChange, onApprove, onApply, onCreatePlan, refresh, onKeepNamespacesChange, progress, operation, planTask, operationDetails, approvalPending = false }: {
  onKeepNamespacesChange?: (keep: boolean) => void
  reviewContext?: ReviewContext
  workspaceId?: string
  plans: PlanRecord[]
  activePlan: PlanRecord | null
  onSelectPlan: (id: string) => void
  plansLoading: boolean
  plansError: unknown | null
  retryingPlans: boolean
  onRetryPlans: () => void
  decommissioning: boolean
  canDeploy: boolean
  canApprove: boolean
  busy: boolean
  hasPendingOperation: boolean
  pendingAction: string
  hasOwnershipConflict: boolean
  onReviewOwnershipConflict?: () => void
  reviewResource: string
  onReviewResourceChange: (key: string) => void
  selectionRecreations?: RecreationSelection[]
  onRecreationChange?: (identity: Identity, policy: string) => void
  selectionResources: Identity[]
  selectionFields: FieldExclusion[]
  selectionDirty: boolean
  onToggleResource: (identity: Identity) => void
  onToggleField: (identity: Identity, path: string) => void
  onResetSelection: () => void
  onSaveSelection: () => void
  ignoreRules: IgnoreRule[]
  ignoreReasons: Record<string, string>
  onIgnoreReasonChange: (key: string, reason: string) => void
  onSaveIgnore: (identity: Identity, path: string, reason: string) => void
  onRemoveRule: (rule: IgnoreRule) => Promise<void>
  requiredApprovals: number
  approvedApprovals: number
  approvalsComplete: boolean
  approverRoles: string[]
  approverMembers: { id: string; label: string }[]
  /** Application owners snapshotted into the plan's approval rule. */
  approverOwners?: { id: string; label: string }[]
  approvalSummary: PlanApprovalSummary | null
  approvalError?: unknown
  autoApplyAfterApproval?: boolean
  approvalComment: string
  onApprovalCommentChange: (comment: string) => void
  onApprove: () => Promise<void>
  onApply: () => Promise<void>
  onCreatePlan: () => void
  /**
   * The "Check for changes" button this tab owns: filled when building a plan is the next
   * step, outline otherwise. The page header leaves it out on this tab.
   */
  refresh?: { label: string; primary: boolean; disabled: boolean; disabledReason?: string }
  /** Live plan generation and sync progress. It belongs with the plan it produces and applies. */
  progress?: ReactNode
  /** The sync started from the open plan, if any. */
  operation?: Operation
  /** A plan being generated right now. */
  planTask?: BackgroundTask
  /** The sync's full status, rollout and actions, shown in a sheet from the Apply stage. */
  operationDetails?: ReactNode
  /** An approval is being recorded in the background. */
  approvalPending?: boolean
}) {
  const [syncOpen, setSyncOpen] = useState(false)
  const [reviewReset, setReviewReset] = useState(0)
  const [taskOpen, setTaskOpen] = useState(false)
  const [expandedAppliedPlan, setExpandedAppliedPlan] = useState<string | null>(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).has("resource") ? new URLSearchParams(window.location.search).get("planId") : null)
  const [expandedExpiredPlan, setExpandedExpiredPlan] = useState<string | null>(expandedAppliedPlan)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (activePlan?.status !== "current") return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [activePlan?.id, activePlan?.status])
  const shownTask = planTask && (taskPending(planTask) || planTask.status === "failed") ? planTask : undefined
  const preview = activePlan?.status === "preview"
  const validationBlocked = activePlan?.plan.changes.find(change => change.validationBlocked)
  const planExpired = Boolean(!scheduleHold(operation) && activePlan && planReviewStatus(activePlan, now) === "expired")
  const planActionable = activePlan?.status === "current" && !planExpired && !scheduleHold(operation)
  // Image scans are an optional side step of the flow; a deletion has no images to scan.
  const imageScans = usePlanImageScans(activePlan && !activePlan.plan.decommission && activePlan.plan.changes.length > 0 ? activePlan.id : undefined, canDeploy && planActionable)

  const counts = activePlan?.plan.changes.reduce((acc, item) => ({ ...acc, [item.kind]: acc[item.kind] + 1 }), { create: 0, update: 0, delete: 0 })
  const title = activePlan?.plan.rollback ? "Rollback plan & diff" : activePlan?.plan.decommission ? "Deletion plan & diff" : "Plan & diff"
  const description = activePlan?.plan.rollback ? "A rollback is a new reviewed plan that restores a recorded deployment or Git revision." : activePlan?.plan.decommission ? "Every managed resource below will be checked again before it is deleted." : undefined
  const planInactive = Boolean(!preview && !scheduleHold(operation) && activePlan && !planActionable && activePlan.status !== "applied")
  // The reconciler records a plan without changes as applied; nothing ran, so it is a check, not a deployment.
  const appliedNoop = Boolean(activePlan && activePlan.status === "applied" && activePlan.plan.changes.length === 0 && !activePlan.plan.rollback && !activePlan.plan.decommission)
  // A fresh check that found nothing is the same answer before the reconciler records it:
  // no lifecycle, scans or disabled Sync button for a plan with nothing in it. Excluded
  // differences keep the full view, since they can be selected back in.
  const currentNoop = Boolean(activePlan && planActionable && activePlan.plan.changes.length === 0 && !(activePlan.plan.ignored?.length) && !activePlan.plan.rollback && !activePlan.plan.decommission)
  const nothingToDeploy = appliedNoop || currentNoop
  const policyBlocked = activePlan?.plan.policyEvaluation?.mode === "block" && activePlan.plan.policyEvaluation.results.length > 0
  const blocked = busy || hasPendingOperation || policyBlocked
  const applyBlockedReason = planExpired ? "This plan has expired. Generate a fresh plan before approving or applying."
    : busy ? "Wait for the current action to finish."
    : validationBlocked ? `${validationBlocked.identity.kind} ${validationBlocked.identity.name} failed validation. Fix or exclude it before syncing.`
    : activePlan?.plan.changes.some(change => change.recreationRequired && (!change.recreation || change.recreationBlocked)) ? "Select a safe StatefulSet recreation policy and create a new plan, or exclude the update."
    : policyBlocked ? "Deployment is blocked by project policy. Fix the findings and create a new plan."
    : hasPendingOperation ? "Wait for the queued or running operation to finish."
    : hasOwnershipConflict ? "Review and resolve existing resource ownership conflicts before applying."
    : selectionDirty ? "Save or reset your changed resource selection before applying."
    : !canDeploy ? "A workspace owner or deployer must apply this plan."
    : ((activePlan?.plan.decommission || activePlan?.plan.rollback) && !canApprove) ? "A workspace owner must apply this deletion or rollback plan."
    : activePlan && activePlan.status !== "current" ? "Refresh the plan before applying; this plan is no longer current."
    : activePlan && !activePlan.plan.rollback && activePlan.plan.changes.length === 0 && !activePlan.plan.decommission ? "There are no changes to apply."
    : activePlan?.plan.requiresApproval && !approvalsComplete && approvedApprovals >= requiredApprovals ? `${Math.max(1, (approvalSummary?.requiredOwnerApprovals ?? 0) - (approvalSummary?.approvedOwnerApprovals ?? 0))} more approval${(approvalSummary?.requiredOwnerApprovals ?? 0) - (approvalSummary?.approvedOwnerApprovals ?? 0) === 1 ? "" : "s"} from application owners required before applying.`
    : activePlan?.plan.requiresApproval && !approvalsComplete ? `${Math.max(0, requiredApprovals - approvedApprovals)} more eligible approval${requiredApprovals - approvedApprovals === 1 ? "" : "s"} required before applying.`
    : null

  const recreationBlocked = activePlan?.plan.changes.some(change => change.recreationRequired && (!change.recreation || change.recreationBlocked))

  const approvalAction = activePlan && activePlan.plan.requiresApproval && <ConfirmDisclosure key={activePlan.id} trigger="Review & approve" triggerVariant="default" confirmVariant="default" title="Approve this exact plan?" description={`${requiredApprovals} distinct eligible workspace members must approve this exact plan before it can be applied.${autoApplyAfterApproval ? " The final approval queues this exact plan automatically after rechecking it." : " Applying is a separate action after approval."}`} confirmLabel={autoApplyAfterApproval && approvedApprovals + 1 >= requiredApprovals ? "Approve and sync" : "Approve plan"} onConfirm={onApprove} disabled={blocked || Boolean(validationBlocked) || recreationBlocked || hasOwnershipConflict || selectionDirty || !approvalSummary?.canApprove || !planActionable}>
                <div className="space-y-3"><Input aria-label="Approval comment" value={approvalComment} maxLength={1000} onChange={(event) => onApprovalCommentChange(event.target.value)} placeholder="Comment (optional)" /><PlanImpact plan={activePlan.plan} /></div>
              </ConfirmDisclosure>

  const refreshButtonElement = refresh && <Button variant={refresh.primary ? "default" : "outline"} loading={pendingAction === "create-plan"} onClick={onCreatePlan} disabled={refresh.disabled}><HugeiconsIcon icon={RefreshIcon} strokeWidth={1.8} aria-hidden="true" />{refresh.label}</Button>
  const refreshButton = refresh && (refresh.disabled && refresh.disabledReason
    ? <Tooltip><TooltipTrigger render={<span tabIndex={0} className="inline-flex" />}>{refreshButtonElement}</TooltipTrigger><TooltipContent>{refresh.disabledReason}</TooltipContent></Tooltip>
    : refreshButtonElement)

  // Review variables: what the plan waits for and who can move it on.
  const waitingForApproval = Boolean(activePlan?.plan.requiresApproval && !approvalsComplete)
  const userCanApprove = Boolean(approvalSummary?.canApprove && !approvalSummary.currentUserApproved)
  const approverNames = [...approverRoles.map(role => role.charAt(0).toUpperCase() + role.slice(1)), ...approverMembers.map(member => member.label), ...(activePlan?.plan.ownerApproval ? ["an application owner"] : [])]
  const approverText = approverNames.length > 1 ? `${approverNames.slice(0, -1).join(", ")} or ${approverNames.at(-1)}` : approverNames[0] ?? "an eligible member"
  const destructiveApply = Boolean(activePlan?.plan.rollback || activePlan?.plan.decommission || activePlan?.plan.changes.some(change => change.recreation || change.takeover || change.kind === "delete"))
  const applyLabel = activePlan?.plan.rollback ? "Apply rollback" : activePlan?.plan.decommission ? "Delete resources" : "Sync now"
  // Who approved, shown as faces in the card rather than only behind the disclosure.
  const approvedBy = (approvalSummary?.approvals ?? []).filter(approval => approval.eligible)
  const approverName = (approval: { displayName: string; email: string }) => approval.displayName || approval.email || "Former member"
  const approvedByText = approvedBy.length > 2 ? `${approvedBy.slice(0, 2).map(approverName).join(", ")} and ${approvedBy.length - 2} more` : approvedBy.map(approverName).join(" and ")
  const operationActive = operation?.status === "queued" || operation?.status === "running"
  // Where the plan stands in the whole delivery, so the card also says what comes after this step.
  const reviewing = Boolean(activePlan && planActionable && !operationActive && !shownTask)
  // Approval and sync happen in their own stage of the flow: the approvers' faces and the
  // Approve button sit in the Approval node, the Sync button in the Apply node.
  const stageExtras: Partial<Record<string, ReactNode>> = reviewing && activePlan ? {
    ...(activePlan.plan.requiresApproval ? { approval: <>
      {approvedBy.length > 0 && <AvatarGroup size="xs" max={4} label="Approved by">{approvedBy.map(approval => <ApproverAvatar key={approval.id} name={approverName(approval)} approved />)}</AvatarGroup>}
      {waitingForApproval && !selectionDirty && userCanApprove ? <span className="ml-auto">{approvalAction}</span>
        : waitingForApproval && !approvalPending ? <span className="truncate text-xs text-muted-foreground">{approvalSummary?.currentUserApproved ? "Waiting for others" : `By ${approverText}`}</span>
        : approvedBy.length > 0 ? <span className="truncate text-xs text-muted-foreground">{approvedByText}</span> : null}
    </> } : {}),
    ...(!waitingForApproval && !selectionDirty ? { apply: destructiveApply ? <ConfirmDisclosure key={activePlan.id} trigger={applyLabel} title={activePlan.plan.rollback ? "Apply rollback?" : "Apply high-impact changes?"} description={`Review the effects of revision ${activePlan.plan.revision.slice(0,12)} before queueing this plan.`} confirmLabel={applyLabel} disabled={applyBlockedReason !== null || busy} confirmDisabled={applyBlockedReason !== null || busy} onConfirm={onApply}><PlanImpact plan={activePlan.plan} /></ConfirmDisclosure> : <Button size="sm" className="w-full" variant="default" loading={pendingAction === "apply-plan"} onClick={() => void onApply()} disabled={applyBlockedReason !== null} aria-describedby="plan-apply-blocked-reason">{applyLabel}</Button> } : {}),
  } : planInactive && activePlan ? {
    // A stale or expired plan says so in its Plan step, with the old diff and a fresh check beside it.
    ready: <>
      <Button size="sm" variant="outline" onClick={() => setExpandedExpiredPlan(expandedExpiredPlan === activePlan.id ? null : activePlan.id)}>{expandedExpiredPlan === activePlan.id ? "Hide old diff" : "View old diff"}</Button>
      {!refresh && <Button size="sm" variant="ghost" onClick={onCreatePlan} loading={pendingAction === "create-plan"} disabled={busy || hasPendingOperation || !canDeploy || decommissioning}>Check again</Button>}
    </>,
  } : {}

  const lifecycle = !plansLoading && plansError == null && (shownTask || activePlan) && <Card as="section" size="sm" aria-label={shownTask ? "Plan generation" : "Plan lifecycle"} className="mb-5 min-w-0"><Card.Content className="space-y-3">
      <RunProgressStages
        label={shownTask ? "Plan generation stages" : "Plan lifecycle"}
        progress={shownTask ? planRunProgress(shownTask) : planLifecycleProgress({ plan: activePlan!, operation, required: requiredApprovals, approved: approvedApprovals, expired: planExpired, approvalPending })}
        pressable={shownTask ? (shownTask.status === "failed" ? ["generating", "queued"] : []) : operation && operationDetails ? ["apply", "complete"] : []}
        onStagePress={() => { if (shownTask) setTaskOpen(true); else setSyncOpen(true) }}
        extras={stageExtras}
        detailed={!shownTask}
        branch={!shownTask && imageScans ? imageScansBranch(imageScans, "ready") : undefined}
        active={reviewing ? (selectionDirty ? undefined : waitingForApproval ? "approval" : "apply") : undefined}
      />
      {planInactive && activePlan && <p role="status" className="border-t pt-3 text-sm text-muted-foreground">
        {activePlan.status === "failed" ? "This operation failed" : planExpired ? `This plan expired ${new Date(activePlan.expiresAt).toLocaleString()}` : "Git or the cluster changed since this plan was built"}, so it can no longer be approved or applied. {canDeploy ? `${refresh?.label ?? "Check for changes"} to build a fresh plan.` : "A workspace owner or deployer can build a fresh plan."}
      </p>}
      {reviewing && activePlan && <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t pt-3">
        <p id="plan-apply-blocked-reason" role="status" className="min-w-0 flex-1 text-sm text-muted-foreground">
          {selectionDirty ? "Your selection changed. Save it to build a new plan; approvals start over."
            : validationBlocked || recreationBlocked || policyBlocked ? applyBlockedReason
            : waitingForApproval ? (approvalSummary?.currentUserApproved ? `Your approval is recorded. ${approverText} can give the rest.`
              : userCanApprove ? `Review the changes below, then approve.${autoApplyAfterApproval ? " The last approval syncs it automatically." : ""}`
              : approvalSummary ? `Needs approval from ${approverText}. You are not eligible under this plan's rule.` : "Checking approvals…")
            : applyBlockedReason ?? (approvedBy.length ? `Approved by ${approvedByText}. Ready to sync.` : "Ready to sync.")}
        </p>
        {selectionDirty && <div className="flex shrink-0 gap-2"><Button size="sm" variant="outline" onClick={onResetSelection} disabled={busy}>Reset selection</Button><Button size="sm" onClick={onSaveSelection} loading={pendingAction === "selection"} disabled={busy || hasPendingOperation || !canDeploy}>Save selection</Button></div>}
        {activePlan.plan.requiresApproval && <Disclosure className="basis-full" summary={<span className="flex items-center gap-2">Approval details<span className="font-normal text-muted-foreground">· why, who approved and who can approve</span></span>}>
          <div className="pt-3"><PlanApprovalPanel compact record={activePlan} readOnly={planExpired} summary={approvalSummary} error={approvalError} required={requiredApprovals} approved={approvedApprovals} roles={approverRoles} members={approverMembers} owners={approverOwners} workspaceId={workspaceId} onResource={(identity) => onReviewResourceChange(diffId(identity))} /></div>
        </Disclosure>}
      </div>}
    </Card.Content></Card>

  return <>
    {progress}
    {!activePlan && lifecycle}
    {shownTask?.status === "failed" && <Sheet side="right" open={taskOpen} onOpenChange={setTaskOpen}><SheetContent className="w-full max-w-2xl"><SheetHeader className="shrink-0 px-5 pt-5 pb-4 sm:px-7 sm:pt-6"><SheetTitle>Plan generation failed</SheetTitle></SheetHeader><SheetBody className="space-y-5 px-5 pb-6 sm:px-7"><ErrorOutput message={errorMessage(taskError(shownTask))} /><div className="flex flex-wrap items-center gap-2"><Button disabled={busy || hasPendingOperation || !canDeploy || decommissioning} loading={pendingAction === "create-plan"} onClick={() => { setTaskOpen(false); onCreatePlan() }}>Try again</Button><ErrorDetailsButton error={taskError(shownTask)} /></div></SheetBody></SheetContent></Sheet>}
    {operationDetails && <Sheet side="right" open={syncOpen} onOpenChange={setSyncOpen}><SheetContent className="w-full max-w-2xl"><SheetHeader className="shrink-0 px-5 pt-5 pb-4 sm:px-7 sm:pt-6"><SheetTitle>Sync details</SheetTitle></SheetHeader><SheetBody className="px-5 pb-6 sm:px-7">{operationDetails}</SheetBody></SheetContent></Sheet>}
    <Section title={title} description={description} action={(plans.length > 0 || refreshButton) && <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
      {/* Searchable: the history grows with every refresh, and the reader usually knows the date or change count. */}
      {plans.length > 0 && <div className="w-96 max-w-full"><Combobox accessibilityLabel="Select plan" value={preview ? "" : activePlan?.id ?? ""} onValueChange={(value) => { if (value) onSelectPlan(value) }} placeholder="Search plans…" emptyMessage="No plan matches">
        {planPickerItems(activePlan && !preview && !plans.some(p=>p.id===activePlan.id) ? [...plans,activePlan] : plans, activePlan?.id, now, reviewContext?.operations.find(o=>scheduleHold(o))?.planId).map((item) => <Combobox.Item key={item.value} value={item.value} label={item.label} />)}
      </Combobox></div>}
      {refreshButton}
    </div>}>
    {plansLoading ? <PlanLoading label="Loading plans and differences" />
      : plansError != null ? <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-5 text-sm"><span>Plans could not be loaded.</span><Button size="sm" loading={retryingPlans} onClick={onRetryPlans}>Retry</Button></div>
      : !activePlan ? <EmptyState title="No review plan yet" description={`${refresh ? `${refresh.label} renders` : "A plan renders"} the Git manifests and compares them with the live, app-owned resources.`} />
      : <div className="space-y-5">

        {nothingToDeploy && <Alert tone="success" role="status">
          <Alert.Icon />
          <Alert.Title>Git and the cluster match</Alert.Title>
          <Alert.Description>Checked {new Date(activePlan.createdAt).toLocaleString()} against commit <span className="font-mono">{activePlan.plan.revision.slice(0, 7)}</span>: there is nothing to deploy{appliedNoop ? ", so nothing was applied" : ""}. Past deployments are in History.</Alert.Description>
        </Alert>}
        {activePlan.status === "applied" && !appliedNoop && <Alert tone="success" role="status">
          <Alert.Icon />
          <Alert.Title>Plan successfully applied</Alert.Title>
          <Alert.Description>These changes have already been executed. This plan is a historical snapshot, not a list of pending changes. Check for changes to compare Git with the current cluster state.</Alert.Description>
          <Alert.Actions><Button size="sm" variant="outline" onClick={() => setExpandedAppliedPlan(expandedAppliedPlan === activePlan.id ? null : activePlan.id)}>{expandedAppliedPlan === activePlan.id ? "Hide applied diff" : "View applied diff"}</Button></Alert.Actions>
        </Alert>}
        {operationDetails && operation?.status==="failed" && <Button size="sm" variant="outline" onClick={()=>setSyncOpen(true)}>{operation.progress?.resources?.some(r=>r.reasonCode==="statefulset_recreation_incomplete")?"Inspect StatefulSet recovery":"View failure details"}</Button>}
        {reviewContext && <SyncReview key={activePlan.id} context={reviewContext} record={activePlan} plans={plans} actionable={planActionable} canDeploy={canDeploy} busy={busy} pending={hasPendingOperation} approved={approvalsComplete} conflicts={hasOwnershipConflict} dirty={selectionDirty} now={now} select={key=>{
          if (planInactive) setExpandedExpiredPlan(activePlan.id)
          setReviewReset(value=>value+1)
          onReviewResourceChange(key)
          requestAnimationFrame(()=>document.getElementById(key)?.scrollIntoView({block:"center"}))
        }} refresh={onCreatePlan}/>}
        {preview && <Alert tone={hasPendingOperation ? "info" : "warning"} role="status">
          <Alert.Icon />
          <Alert.Title>{hasPendingOperation ? "Read-only preview" : "Outdated preview"} · {activePlan.plan.revision.slice(0, 7)}</Alert.Title>
          <Alert.Description>Observed {new Date(activePlan.createdAt).toLocaleString()}. {hasPendingOperation
            ? "The cluster may still be changing. This snapshot leaves existing plans and approvals unchanged."
            : "The operation has ended. These differences may already be resolved. Check again to review the current cluster state."}</Alert.Description>
        </Alert>}
        {validationBlocked && planActionable && <Alert tone="destructive" role="alert">
          <Alert.Icon /><Alert.Title>Validation failed</Alert.Title>
          <Alert.Description>Review the rejected updates below. Fix the manifests or exclude affected resources and save the selection before syncing.</Alert.Description>
        </Alert>}
        {!preview && !nothingToDeploy && lifecycle}
        {!nothingToDeploy && (!planInactive || expandedExpiredPlan === activePlan.id) && (activePlan.status !== "applied" || expandedAppliedPlan === activePlan.id) && <>
          {activePlan.trigger && <p className="mb-4 break-all text-sm text-muted-foreground">Triggered by {activePlan.trigger.provider} push to <code>{activePlan.trigger.ref}</code> · delivery <code>{activePlan.trigger.deliveryId}</code> · reported <code>{activePlan.trigger.reportedCommit.slice(0, 12)}</code>{activePlan.trigger.reportedCommit !== activePlan.plan.revision ? " · branch advanced before planning" : ""}</p>}
          {activePlan.plan.rollback && <Card as="section" size="sm" className="mb-5"><Card.Content className="text-sm leading-6"><div className="flex items-center gap-2 font-semibold"><HugeiconsIcon icon={Alert02Icon} strokeWidth={2} aria-hidden="true" className="size-4 text-warning-foreground dark:text-warning" />Rollback target · {activePlan.plan.rollback.kind === "successful_sync" ? "successful deployment" : activePlan.plan.rollback.kind === "pre_operation" ? "state before an interrupted operation" : "Git revision"}</div><p className="mt-1">{activePlan.plan.rollback.revision ? `Resolved commit ${activePlan.plan.rollback.revision.slice(0, 12)}.` : "This checkpoint has no historical successful commit; the application ref will remain paused."}{activePlan.plan.rollback.createdAt ? ` Captured ${new Date(activePlan.plan.rollback.createdAt).toLocaleString()}.` : ""}{activePlan.plan.rollback.operationId ? ` Operation ${activePlan.plan.rollback.operationId.slice(0, 8)}.` : ""} {activePlan.plan.rollback.resourceCount !== undefined ? `${activePlan.plan.rollback.resourceCount} resources in target.` : ""}</p><p className="mt-2 font-medium">Kubernetes resources cannot be changed atomically. This diff may contain creations, updates, and deletions; a failure can leave a visible partial result.</p>{(activePlan.plan.ignored?.length ?? 0) > 0 && <p className="mt-2">{activePlan.plan.ignored?.length} difference{activePlan.plan.ignored?.length === 1 ? " is" : "s are"} limited by the application&apos;s current ignore rules.</p>}</Card.Content></Card>}

          {workspaceId && planActionable && activePlan.plan.changes.length > 0 && <PlanRiskCard workspaceId={workspaceId} planId={activePlan.id} digest={activePlan.plan.digest} />}
          {ignoreRules.length > 0 && <Disclosure className="mb-5 py-3" summary={`Persistent ignore rules (${ignoreRules.length})`}>
            <p className="mb-3 text-sm text-muted-foreground">Applied to manual and Auto-safe plans. Changes invalidate reviewed plans.</p>
            <ul className="divide-y">{ignoreRules.map((rule) => <li key={rule.id} className="flex flex-wrap items-center gap-3 px-4 py-3"><span className="min-w-0 flex-1 text-sm font-medium">{rule.identity.kind} {rule.identity.namespace ? `${rule.identity.namespace}/` : ""}{rule.identity.name}<span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{rule.path || "entire resource"}</span><span className="mt-1 block text-sm font-normal text-muted-foreground">{rule.reason}</span></span>{rule.managedByGit ? <Badge variant="outline">Managed by Git</Badge> : !preview && canApprove && <RowActions label={`ignore rule for ${rule.identity.kind} ${rule.identity.name}`} items={[{ label: "Remove ignore rule", destructive: true, disabled: busy, confirm: { title: `Remove ignore rule for ${rule.identity.kind} ${rule.identity.name}?`, description: "The next plan may update or delete this resource again.", confirmLabel: "Remove ignore rule", onConfirm: () => onRemoveRule(rule) } }]} />}</li>)}</ul>
          </Disclosure>}
          {hasOwnershipConflict && planActionable && <Alert tone="warning" variant="plain" className="mb-4"><Alert.Icon /><Alert.Title>Ownership conflicts block approval and apply.</Alert.Title>{onReviewOwnershipConflict && <Alert.Actions><Button size="sm" variant="outline" onClick={onReviewOwnershipConflict}>Review conflicts</Button></Alert.Actions>}</Alert>}
          {activePlan.plan.decommission && [...activePlan.plan.changes, ...(activePlan.plan.ignored ?? [])].some(change => change.identity.apiVersion === "v1" && change.identity.kind === "Namespace" && change.identity.clusterScoped) && (
            <div className="mb-4 flex items-start justify-between gap-4 py-3">
              <div className="space-y-1">
                <label htmlFor="keep-decommission-namespaces" className="text-sm font-medium">Keep namespace</label>
                <p id="keep-namespace-description" className="text-sm text-muted-foreground">Delete the application’s other managed resources and leave its namespace in place. Changing this option creates a new plan that needs fresh approval.</p>
              </div>
              <Switch id="keep-decommission-namespaces" aria-describedby="keep-namespace-description" checked={Boolean(activePlan.plan.selection?.keepNamespaces)} onCheckedChange={(checked) => onKeepNamespacesChange?.(checked)} disabled={busy || hasPendingOperation || !canApprove || !planActionable || !onKeepNamespacesChange} />
            </div>
          )}
          <PlanReview emptyDescription={activePlan.plan.rollback ? "The target matches the managed state. Applying will pin the source and pause reconciliation." : "Git and the managed fields match, or all differences are excluded."} canvasHeader={<div className="flex flex-wrap items-center gap-2"><StatusBadge status={scheduleHold(operation) ? "scheduled" : planDisplayStatus(activePlan, now, hasPendingOperation)} />{(["create", "update", "delete"] as const).filter((kind) => counts?.[kind]).map((kind) => <Badge key={kind} variant="outline">{counts?.[kind]} {kind}</Badge>)}<span className="text-xs text-muted-foreground" title={`Plan digest ${activePlan.plan.digest}`}>Commit <span className="font-mono">{activePlan.plan.revision.slice(0, 12)}</span>{!preview && !scheduleHold(operation) && !planActionable && ` · ${planExpired ? "expired" : "expires"} ${new Date(activePlan.expiresAt).toLocaleString()}`}</span></div>} showApprovalEvidence={false} key={`plan-review-${activePlan.id}-${reviewReset}`} workspaceId={workspaceId} plan={activePlan.plan} changes={activePlan.plan.changes} ignored={activePlan.plan.ignored ?? []} selected={reviewResource} onSelect={onReviewResourceChange} identityKey={changeIdentityKey} isExcluded={(change) => selectionResources.some((identity) => sameIdentity(identity, change.identity))} renderChange={(change, ignored) => <DiffCard linkPlanId={preview?undefined:activePlan.id} selectionDirty={selectionDirty} savingSelection={pendingAction === "selection"} onSaveSelection={onSaveSelection} recreationPolicy={selectionRecreations.find(item => sameIdentity(item.identity, change.identity))?.propagationPolicy ?? ""} onRecreationChange={onRecreationChange ? policy => onRecreationChange(change.identity, policy) : undefined} retainedNamespace={Boolean(ignored && activePlan.plan.decommission && activePlan.plan.selection?.keepNamespaces && change.identity.apiVersion === "v1" && change.identity.kind === "Namespace" && change.identity.clusterScoped)} readOnly={preview || planExpired} change={change} ignored={ignored} canSelect={planActionable && canDeploy && !activePlan.plan.decommission && !activePlan.plan.rollback} canManageIgnores={planActionable && canApprove && !activePlan.plan.decommission && !activePlan.plan.rollback} excluded={selectionResources.some((identity) => sameIdentity(identity, change.identity))} excludedPaths={selectionFields.filter((field) => sameIdentity(field.identity, change.identity)).map((field) => field.path)} permanentResourceIgnore={ignoreRules.some((rule) => !rule.path && sameIdentity(rule.identity, change.identity))} permanentFieldIgnores={ignoreRules.filter((rule) => Boolean(rule.path) && sameIdentity(rule.identity, change.identity)).map((rule) => rule.path!)} reason={ignoreReasons[diffId(change.identity)] ?? ""} onReasonChange={(reason) => onIgnoreReasonChange(diffId(change.identity), reason)} onToggleResource={() => onToggleResource(change.identity)} onToggleField={(path) => onToggleField(change.identity, path)} onSaveIgnore={(path) => onSaveIgnore(change.identity, path, ignoreReasons[diffId(change.identity)] ?? "")} busy={busy || hasPendingOperation} />} />

        </>}
      </div>}
  </Section>
  </>
}
