"use client"

import { PublishingProgress, usePublication } from "@/components/applications/publishing-progress"
import { isPublishingInProgress } from "@/lib/publishing-status"
import { Alert } from "@/components/panelui/alert"
import { PauseApplicationDialog, PausedNotice } from "@/components/application/pause-controls"
import { Badge } from "@/components/panelui/badge"
import { AIAssistant } from "@/components/ai-assistant"
import { issues } from "@/lib/sync-review"
import { scheduleHold } from "@/lib/run-progress"
import { DeploymentScheduleNotice } from "@/components/deployment-schedule-notice"
import { DeploymentSchedulePanel, ScheduledOperationActions } from "@/components/deployment-schedule"
import { SettingsSection } from "@/components/settings/settings-section"
import { useParams, useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { Tabs, TabsBadge, TabsList, TabsTrigger, TabsContent } from "@/components/panelui/tabs"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDataTransferHorizontalIcon, ArrowRight01Icon, Edit02Icon, PauseIcon, RefreshIcon, TestTubeIcon, Upload01Icon, Wrench01Icon } from "@hugeicons/core-free-icons"
import { RowActions } from "@/components/action-menu"
import { ConvertToProfileDialog } from "@/components/applications/convert-to-profile"
import { HistoryTab } from "@/components/application/history-tab"
import { ApplicationDestination, ApplicationStatusStrip } from "@/components/application/status-strip"
import { useClusterStatuses } from "@/hooks/use-cluster-statuses"
import { AttentionBar } from "@/components/application/attention-bar"
import { ChangesTab } from "@/components/application/changes-tab"
import { diffId, isClaimable, sameIdentity, type IgnorePrefill, type NewIgnore } from "@/components/application/helpers"
import { OperationBar, type RollbackRequest } from "@/components/application/operation-bar"
import { OwnershipConflictDialog } from "@/components/application/ownership-conflict-dialog"
import { applicationResourceNodes } from "@/lib/topology-view"
import { deriveApplicationStatus } from "@/lib/application-status"
import { RuntimeHealthStrip, runtimeProblem } from "@/components/application/runtime-health"
import { ScrollHeader } from "@/components/panelui/scroll-header"
import { PageBreadcrumb } from "@/components/page-breadcrumb"
import { useMediaQuery } from "@/hooks/use-media-query"
import { SettingsTab } from "@/components/application/settings-tab"
import { ApplicationDetailSkeleton } from "@/components/application-detail-skeleton"
import { BackgroundTaskStatus } from "@/components/background-task-status"
import { taskPending } from "@/hooks/background-tasks"
import { useBackgroundTasks } from "@/hooks/background-tasks"
import { Button } from "@/components/panelui/button"
import { SectionLoading } from "@/components/section-loading"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/panelui/tooltip"
import { ResourceMap } from "@/components/resource-map"
import { PageHeading, StatusBadge } from "@/components/ui-kit"
import { ErrorDetailsButton } from "@/components/error-details"
import { ErrorNotice } from "@/components/workspace-ui"
import { useToast } from "@/components/toast-provider"
import { APIError, api, apiDelete, apiPost, errorMessage, taskError } from "@/lib/api"
import { identityKey } from "@/lib/topology-view"
import { BranchTestControls } from "@/components/branch-test-controls"
import { PullRequestsWorkspace } from "@/components/pull-requests-workspace"
import type { RecreationSelection, Application, ApplicationHealthTransition, BackgroundTask, FieldExclusion, Identity, IgnoreRule, IgnoreSelector, ListResponse, ManagedResource, Operation, ResourceSyncResult, OwnershipConflict, PlanApprovalSummary, PlanRecord, Workspace, WorkspaceMember, ResourceTopology, RollbackTarget } from "@/lib/types"

export default function ApplicationDetailPage() {
  const { applicationID } = useParams<{ applicationID: string }>()
  const router = useRouter()
  const [reviewResource, setReviewResource] = useState("")
  const toast = useToast()
  const [application, setApplication] = useState<Application | null>(null)
  const [branchTestOpen, setBranchTestOpen] = useState(false)
  const [pauseOpen, setPauseOpen] = useState(false)
  const [convertOpen, setConvertOpen] = useState(false)
  const [kustomization, setKustomization] = useState<{ namespace: string; commit: string } | null>(null)
  const [kustomizationError, setKustomizationError] = useState<unknown | null>(null)
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const { publication, failed: publicationFailed } = usePublication(application?.labels?.["justcd.io/published"] === "true" && (workspace?.role === "owner" || workspace?.role === "deployer") ? application.id : undefined)
  const publishingInProgress = isPublishingInProgress(publication)
  const clusterStatuses = useClusterStatuses(application ? [application.workspaceId] : [])
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMember[]>([])
  const [plans, setPlans] = useState<PlanRecord[]>([])
  const [activePlan, setActivePlan] = useState<PlanRecord | null>(null)
  const [resources, setResources] = useState<ManagedResource[]>([])
  const [topology, setTopology] = useState<ResourceTopology | null>(null)
  const [topologyError, setTopologyError] = useState<unknown | null>(null)
  const [topologyRefreshing, setTopologyRefreshing] = useState(false)
  const [operations, setOperations] = useState<Operation[]>([])
  const [healthHistory, setHealthHistory] = useState<ApplicationHealthTransition[]>([])
  const [rollbackTargets, setRollbackTargets] = useState<RollbackTarget[]>([])
  const [resumeRevision, setResumeRevision] = useState("")
  const [ignoreRules, setIgnoreRules] = useState<IgnoreRule[]>([])
  const [ignoreSelectors, setIgnoreSelectors] = useState<IgnoreSelector[]>([])
  const [selectionDraft, setSelectionDraft] = useState<{ planId: string; resources: Identity[]; fields: FieldExclusion[]; recreations?: RecreationSelection[] } | null>(null)
  const [ignoreReasons, setIgnoreReasons] = useState<Record<string, string>>({})
  const [approvalSummary, setApprovalSummary] = useState<PlanApprovalSummary | null>(null)
  const [approvalError, setApprovalError] = useState<{ planId: string; cause: unknown } | null>(null)
  const [approvalComment, setApprovalComment] = useState("")
  const [loading, setLoading] = useState(true)
  const [pendingData, setPendingData] = useState({ workspace: true, plans: true, resources: true, operations: true, topology: true, rollback: true, rules: true, selectors: true })
  const [actionBusy, setBusy] = useState(false)
  const [pendingAction, setPendingAction] = useState("")
  const [operationsError, setOperationsError] = useState<unknown | null>(null)
  const [plansError, setPlansError] = useState<unknown | null>(null)
  const [retryingPlans, setRetryingPlans] = useState(false)
  const [error, setError] = useState<unknown | null>(null)
  const [ownershipConflict, setOwnershipConflict] = useState<OwnershipConflict | null>(null)
  const [ownershipConflicts, setOwnershipConflicts] = useState<OwnershipConflict[]>([])
  const [selectedConflictKeys, setSelectedConflictKeys] = useState<string[]>([])
  const conflictEpoch = useRef(0)
  const loadEpoch = useRef(0)
  const [activeTab, setActiveTab] = useState("topology")
  const activeTabRef = useRef(activeTab)
  // createPlan reports its own result and opens Changes; the task callback must not add a second message.
  const userPlanRef = useRef(false)
  useEffect(() => { activeTabRef.current = activeTab }, [activeTab])
  const [settingsSection, setSettingsSection] = useState("")
  const [inspection, setInspection] = useState<{ id: string } | null>(null)
  const [healthOpen, setHealthOpen] = useState(false)
  const [syncingResource, setSyncingResource] = useState("")
  const [headerCollapsed, setHeaderCollapsed] = useState(false)
  const wideHeader = useMediaQuery("(min-width: 640px)")
  const [conflictOpen, setConflictOpen] = useState(false)
  const [ignorePrefill, setIgnorePrefill] = useState<IgnorePrefill | null>(null)
  const backgroundTasks = useBackgroundTasks({ applicationId: applicationID }, (task) => {
    void loadData().catch(() => {})
    if (task.kind === "approval") setApprovalSummary(null)
    if (task.status === "failed") acceptRefreshedPlan(taskError(task))
    if (task.status === "succeeded" && task.kind === "plan") {
      const plan = task.result as PlanRecord
      setActivePlan(plan)
      // Do not pull the reader away from the tab they are working in; offer the plan instead.
      if (activeTabRef.current !== "changes" && !userPlanRef.current) toast.withAction(plan.plan.changes.length ? `Plan ready: ${plan.plan.changes.length} change${plan.plan.changes.length === 1 ? "" : "s"} to review.` : "Plan ready: no changes.", "Review", () => selectTab("changes"))
    }
  })
  const busy = actionBusy || backgroundTasks.pending

  function setConflictReview(conflicts: OwnershipConflict[]) {
    setOwnershipConflicts(conflicts)
    setOwnershipConflict(conflicts[0] ?? null)
    if (conflicts.length === 0) setConflictOpen(false)
    setSelectedConflictKeys(conflicts.filter((item) => isClaimable(item, applicationID)).map((item) => diffId(item.identity)))
  }

  const selectionDraftForPlan = activePlan && selectionDraft?.planId === activePlan.id ? selectionDraft : null
  const selectionResources = selectionDraftForPlan?.resources ?? activePlan?.plan.selection?.resources ?? []
  const selectionFields = selectionDraftForPlan?.fields ?? activePlan?.plan.selection?.fields ?? []
  const selectionRecreations = selectionDraftForPlan?.recreations ?? activePlan?.plan.selection?.recreations ?? []
  function setRecreation(identity: Identity, policy: string) {
    if (!activePlan) return
    setSelectionDraft({ planId: activePlan.id, resources: selectionResources.filter(item=>!sameIdentity(item,identity)), fields: policy ? selectionFields.filter(item=>!sameIdentity(item.identity,identity)) : selectionFields, recreations: [...selectionRecreations.filter(item => !sameIdentity(item.identity, identity)), ...(policy ? [{ identity, propagationPolicy: policy as RecreationSelection["propagationPolicy"] }] : [])] })
    setApprovalSummary(null)
  }
  function setSelectionFields(next: FieldExclusion[] | ((current: FieldExclusion[]) => FieldExclusion[])) {
    if (!activePlan) return
    setSelectionDraft((draft) => {
      const base = draft?.planId === activePlan.id ? draft : { planId: activePlan.id, resources: activePlan.plan.selection?.resources ?? [], fields: activePlan.plan.selection?.fields ?? [], recreations: activePlan.plan.selection?.recreations ?? [] }
      return { ...base, fields: typeof next === "function" ? next(base.fields) : next }
    })
  }

  useEffect(() => {
    const readTab = () => {
      const value = new URLSearchParams(window.location.search).get("tab")
      // The resource view is the landing tab; "overview" and "components" are kept for older links.
      setActiveTab(["topology", "changes", "activity", "pull-requests", "publishing", "settings"].includes(value ?? "") ? value! : "topology")
      setSettingsSection(new URLSearchParams(window.location.search).get("section") ?? "")
    }
    readTab()
    window.addEventListener("popstate", readTab)
    return () => window.removeEventListener("popstate", readTab)
  }, [])

  function selectTab(value: string, section = "") {
    setActiveTab(value)
    setSettingsSection(section)
    const url = new URL(window.location.href)
    if (value === "topology") url.searchParams.delete("tab")
    else url.searchParams.set("tab", value)
    if (value === "settings" && section) url.searchParams.set("section", section)
    else url.searchParams.delete("section")
    window.history.pushState(null, "", url)
  }

  async function loadData() {
    const epoch = ++loadEpoch.current
    const app = await api<Application>(`/api/v1/applications/${encodeURIComponent(applicationID)}`)
    if (epoch !== loadEpoch.current) return
    setApplication(app)
    setLoading(false)
    const current = () => epoch === loadEpoch.current
    const done = (section: keyof typeof pendingData) => { if (current()) setPendingData((state) => ({ ...state, [section]: false })) }
    const appPath = `/api/v1/applications/${encodeURIComponent(applicationID)}`
    const results = await Promise.allSettled([
      api<ListResponse<Workspace>>("/api/v1/workspaces").then((value) => { if (current()) setWorkspace(value.items.find((item) => item.id === app.workspaceId) ?? null) }).finally(() => done("workspace")),
      api<ListResponse<WorkspaceMember>>(`/api/v1/workspaces/${encodeURIComponent(app.workspaceId)}/members`).catch(() => ({ items: [] as WorkspaceMember[] })).then((value) => { if (current()) setWorkspaceMembers(value.items) }),
      api<ListResponse<PlanRecord>>(`${appPath}/plans`).then(async ({items}) => {
        if (!current()) return
        const linkedId = new URLSearchParams(window.location.search).get("planId")
        let linked = items.find(plan => plan.id === linkedId)
        if (linkedId && !linked) {
          const historical = await api<PlanRecord>(`/api/v1/plans/${encodeURIComponent(linkedId)}`).catch(()=>null)
          if (!current()) return
          if (historical?.plan.applicationId === app.id) {
            linked = historical
            items = [...items,historical]
          } else {
            setReviewResource("")
            toast.error("The linked plan is unavailable. Showing the latest plan.")
          }
        }
        setPlansError(null)
        setPlans(items)
        setActivePlan(selected => selected?.status === "preview" ? selected : items.find(item=>item.id===selected?.id) ?? linked ?? items[0] ?? null)
      }).catch((cause) => { if (current()) setPlansError(cause) }).finally(() => done("plans")),
      api<ListResponse<ManagedResource>>(`${appPath}/resources`).then((value) => { if (current()) setResources(value.items) }).finally(() => done("resources")),
      api<ListResponse<Operation>>(`${appPath}/operations`).then((value) => { if (current()) { setOperations(value.items); setOperationsError(null) } }).catch((cause) => { if (current()) setOperationsError(cause) }).finally(() => done("operations")),
      api<ListResponse<ApplicationHealthTransition>>(`${appPath}/health-history`).then((value) => { if (current()) setHealthHistory(value.items) }).catch(() => { if (current()) setHealthHistory([]) }),
      api<ListResponse<IgnoreRule>>(`${appPath}/ignore-rules`).then((value) => { if (current()) setIgnoreRules(value.items) }).finally(() => done("rules")),
      api<ListResponse<IgnoreSelector>>(`${appPath}/ignore-selectors`).then((value) => { if (current()) setIgnoreSelectors(value.items) }).finally(() => done("selectors")),
      api<ListResponse<RollbackTarget>>(`${appPath}/rollback-targets`).catch(() => ({ items: [] as RollbackTarget[] })).then((value) => { if (current()) setRollbackTargets(value.items) }).finally(() => done("rollback")),
    ])
    if (current()) {
      const failed = results.find((result) => result.status === "rejected")
      if (failed?.status === "rejected") setError(failed.reason)
    }
  }

  useEffect(() => {
    let active = true
    Promise.resolve().then(() => {
      if (!active) return
      setLoading(true)
      setPendingData({ workspace: true, plans: true, resources: true, operations: true, topology: true, rollback: true, rules: true, selectors: true })
      setApplication(null)
      setError(null)
      setWorkspace(null)
      setWorkspaceMembers([])
      setPlansError(null)
      setPlans([])
      setActivePlan(null)
      setReviewResource(new URLSearchParams(window.location.search).get("resource") ?? "")
      setSelectionDraft(null)
      setResources([])
      setOperationsError(null)
      setOperations([])
      setHealthHistory([])
      setRollbackTargets([])
      setIgnoreRules([])
      setIgnoreSelectors([])
      setTopology(null)
      setTopologyError(null)
      setKustomization(null)
      setKustomizationError(null)
      setIgnorePrefill(null)
      setConflictOpen(false)
      return loadData()
    }).catch((cause) => active && setError(cause)).finally(() => active && setLoading(false))
    return () => { active = false; loadEpoch.current += 1 }
  // loadData is intentionally tied to this resource identifier only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicationID])

  const loadedAppID = application?.id
  const checkKustomization = application?.renderer === "kustomize" && (activeTab === "settings" || (!application.kustomizeNamespaceOverride && application.namespaces.length === 1))

  useEffect(() => {
    if (!loadedAppID) return
    let active = true
    let inFlight = false
    let controller: AbortController | null = null
    const refresh = async () => {
      if (!active || inFlight || document.visibilityState === "hidden") return
      inFlight = true
      controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)])
      try {
        const result = await api<ResourceTopology>(`/api/v1/applications/${encodeURIComponent(loadedAppID)}/topology`, { signal })
        if (!active) return
        setTopology(result)
        setTopologyError(null)
        // The application itself is refreshed by the operations poll below; fetching it here as well doubled the requests.
        const history = await api<ListResponse<ApplicationHealthTransition>>(`/api/v1/applications/${encodeURIComponent(loadedAppID)}/health-history`, { signal }).catch(() => null)
        if (!active) return
        if (history) setHealthHistory(history.items)
      } catch (cause) {
        if (active) setTopologyError(cause)
      } finally {
        inFlight = false
        if (active) setPendingData((state) => ({ ...state, topology: false }))
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    const resume = () => void refresh()
    document.addEventListener("visibilitychange", resume)
    window.addEventListener("online", resume)
    return () => {
      active = false
      controller?.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", resume)
      window.removeEventListener("online", resume)
    }
  }, [loadedAppID])

  useEffect(() => {
    if (!loadedAppID || !checkKustomization) return
    let active = true
    void api<{ namespace: string; commit: string }>(`/api/v1/applications/${encodeURIComponent(loadedAppID)}/kustomization`)
      .then((value) => { if (active) { setKustomization(value); setKustomizationError(null) } })
      .catch((cause) => { if (active) setKustomizationError(cause) })
    return () => { active = false }
  }, [loadedAppID, checkKustomization])

  useEffect(() => {
    if (loading || !application) return
    let active = true
    const epoch = conflictEpoch.current
    void api<{ conflict: OwnershipConflict | null; conflicts: OwnershipConflict[] }>(`/api/v1/applications/${encodeURIComponent(applicationID)}/ownership-conflict`)
      .then((result) => { if (active && conflictEpoch.current === epoch) setConflictReview(result.conflicts ?? (result.conflict ? [result.conflict] : [])) })
      .catch(() => {})
    return () => { active = false }
  // Run discovery once after the page loads, independently of data refreshes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicationID, loading])

  const heldSync = operations.some(op => op.type !== "resource_action" && scheduleHold(op))
  const changesInProgress = backgroundTasks.tasks.some(taskPending) || operations.some((operation) => operation.type !== "resource_action" && (operation.status === "queued" || operation.status === "running"))
  const hasPendingOperation = operations.some((operation) => operation.status === "queued" || operation.status === "running")
  const activePlanId = activePlan?.id
  const activePlanRequiresApproval = activePlan?.status === "current" && activePlan.plan.requiresApproval
  useEffect(() => {
    if (!activePlanId || !activePlanRequiresApproval) {
      return
    }
    let active = true
    const refreshApprovals = () => api<PlanApprovalSummary>(`/api/v1/plans/${encodeURIComponent(activePlanId)}/approvals`)
      .then((summary) => { if (active) { setApprovalSummary(summary); setApprovalError(null) } })
      .catch((cause) => { if (active) { setApprovalSummary(null); setApprovalError({ planId: activePlanId, cause }) } })
    void refreshApprovals()
    const timer = window.setInterval(() => void refreshApprovals(), 5000)
    return () => { active = false; window.clearInterval(timer) }
  }, [activePlanId, activePlanRequiresApproval])

  useEffect(() => {
    let active = true
    let refreshing = false
    let healthRefreshStarted = false
    const timer = window.setInterval(() => {
      if (refreshing || document.visibilityState === "hidden") return
      refreshing = true
      void Promise.all([
        api<ListResponse<Operation>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/operations`),
        api<ListResponse<ManagedResource>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/resources`),
        api<ListResponse<PlanRecord>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/plans`),
        api<ListResponse<RollbackTarget>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/rollback-targets`).catch(() => ({ items: [] as RollbackTarget[] })),
        api<Application>(`/api/v1/applications/${encodeURIComponent(applicationID)}`),
      ]).then(([nextOperations, nextResources, nextPlans, nextRollbackTargets, nextApplication]) => {
        if (!active) return
        setOperations(nextOperations.items)
        setResources(nextResources.items)
        setPlans(nextPlans.items)
        setRollbackTargets(nextRollbackTargets.items)
        setApplication(nextApplication)
        setActivePlan(current => {
          if (current?.status === "preview") return current
          if (current && current.status !== "current" && current.id === new URLSearchParams(window.location.search).get("planId") && !nextPlans.items.some(item=>item.id===current.id)) return current
          const selected = nextPlans.items.find((plan) => plan.id === current?.id)
          return selected && (selected.status === "current" || current?.status !== "current")
            ? selected : nextPlans.items[0] ?? null
        })
        const operationStillRunning = nextOperations.items.some((operation) => operation.status === "queued" || operation.status === "running")
        if (hasPendingOperation && !operationStillRunning && !healthRefreshStarted) {
          healthRefreshStarted = true
          void api<ResourceTopology>(`/api/v1/applications/${encodeURIComponent(applicationID)}/topology?refresh=1`).then((topologyResult) => {
            setTopology(topologyResult)
            return Promise.all([
              api<Application>(`/api/v1/applications/${encodeURIComponent(applicationID)}`),
              api<ListResponse<ApplicationHealthTransition>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/health-history`),
            ])
          }).then(([refreshedApplication, history]) => {
            setApplication(refreshedApplication)
            setHealthHistory(history.items)
          }).catch(() => {})
        }
      }).catch(() => {}).finally(() => { refreshing = false })
    }, busy || hasPendingOperation ? 1500 : 5000)
    return () => { active = false; window.clearInterval(timer) }
  }, [applicationID, busy, hasPendingOperation])

  async function createPlan() {
    conflictEpoch.current += 1
    setBusy(true); setPendingAction("create-plan"); setError(null); setApprovalSummary(null)
    userPlanRef.current = true
    try {
      const plan = await toast.promise(backgroundTasks.run<PlanRecord>(`/api/v1/applications/${encodeURIComponent(applicationID)}/plans${hasPendingOperation && !deletionPlan ? "?preview=true" : ""}`), {
        loading: "Building a plan from the Git revision…",
        success: (created) => created.status === "preview" ? "Read-only preview ready. Existing plans and approvals are unchanged." : created.plan.decommission
          ? `Deletion plan ready: ${created.plan.changes.length} resource${created.plan.changes.length === 1 ? "" : "s"} remaining to delete.`
          : created.plan.changes.length ? `Plan ready: ${created.plan.changes.length} change${created.plan.changes.length === 1 ? "" : "s"} to review.` : "The application already matches its Git revision.",
        error: null,
      })
      setConflictReview([])
      setPlansError(null)
      setActivePlan(plan)
      if (plan.status !== "preview") setPlans((current) => [plan, ...current.filter((item) => item.id !== plan.id)])
      selectTab("changes")
      await refreshSummary()
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return
      if (cause instanceof APIError && cause.status === 409 && typeof cause.payload === "object" && cause.payload && "conflict" in cause.payload) {
        const payload = cause.payload as { conflict: OwnershipConflict; conflicts?: OwnershipConflict[] }
        setConflictReview(payload.conflicts ?? [payload.conflict])
      } else if (!acceptRefreshedPlan(cause)) toast.error(errorMessage(cause), cause)
    } finally {
      try { setApplication(await api<Application>(`/api/v1/applications/${encodeURIComponent(applicationID)}`)) } catch { /* Retain the current application if refresh is unavailable. */ }
      userPlanRef.current = false
      setBusy(false); setPendingAction("")
    }
  }

  async function adoptConflict(reason: string, previousControllerDisabled: boolean) {
    if (!ownershipConflict) return
    conflictEpoch.current += 1
    setBusy(true); setPendingAction("adopt-resource")
    try {
      await apiPost(`/api/v1/applications/${encodeURIComponent(applicationID)}/adopt`, {
        conflict: ownershipConflict,
        reason: reason.trim(),
        previousControllerDisabled,
      })
      setConflictReview([])
      setApprovalSummary(null)
      await loadData().catch(() => {})
      const next = await api<{ conflict: OwnershipConflict | null; conflicts: OwnershipConflict[] }>(`/api/v1/applications/${encodeURIComponent(applicationID)}/ownership-conflict`).catch(() => null)
      if (next) setConflictReview(next.conflicts ?? (next.conflict ? [next.conflict] : []))
      toast.success("Resource claimed without changing its workload. Auto-sync is paused; create and review a fresh plan before syncing.")
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 409) {
        const next = await api<{ conflict: OwnershipConflict | null; conflicts: OwnershipConflict[] }>(`/api/v1/applications/${encodeURIComponent(applicationID)}/ownership-conflict`).catch(() => null)
        if (next) {
          setConflictReview(next.conflicts ?? (next.conflict ? [next.conflict] : []))
          setSelectedConflictKeys([])
        }
      }
      throw cause
    } finally { setBusy(false); setPendingAction("") }
  }

  type AdoptBatchResult = { claimed: number; failed: number; results: { identity: Identity; status: string; error?: string }[] }

  async function refreshConflictsAfterAdoption(clearSelection = false) {
    const next = await api<{ conflict: OwnershipConflict | null; conflicts: OwnershipConflict[] }>(`/api/v1/applications/${encodeURIComponent(applicationID)}/ownership-conflict`).catch(() => null)
    if (!next) return
    setConflictReview(next.conflicts ?? (next.conflict ? [next.conflict] : []))
    if (clearSelection) setSelectedConflictKeys([])
  }

  // Takeover of many resources runs as a background task. Queue it, close the review
  // dialogs, and let the background-work card and a toast report progress.
  async function adoptSelectedConflicts(reason: string, previousControllerDisabled: boolean) {
    const selected = ownershipConflicts.filter((item) => isClaimable(item, applicationID) && selectedConflictKeys.includes(diffId(item.identity)))
    if (selected.length === 0) return
    conflictEpoch.current += 1
    setBusy(true); setPendingAction("adopt-batch")
    try {
      const task = await backgroundTasks.queue<AdoptBatchResult>(`/api/v1/applications/${encodeURIComponent(applicationID)}/adopt-batch`, {
        conflicts: selected,
        reason: reason.trim(),
        previousControllerDisabled,
      })
      setConflictOpen(false)
      void finishAdoption(task, selected.length)
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 409) await refreshConflictsAfterAdoption(true)
      throw cause
    } finally { setBusy(false); setPendingAction("") }
  }

  async function finishAdoption(task: BackgroundTask<AdoptBatchResult>, count: number) {
    const progress = toast.loading(`Taking over ${count} resource${count === 1 ? "" : "s"}…`)
    try {
      const result = await backgroundTasks.wait(task)
      setApprovalSummary(null)
      await loadData().catch(() => {})
      await refreshConflictsAfterAdoption()
      if (result.failed) toast.finish(progress, "error", `${result.claimed} claimed; ${result.failed} failed. Refresh the conflict list and retry the remaining resources.`)
      else toast.finish(progress, "success", `${result.claimed} resources claimed without changing workloads. Auto-sync is paused; review a fresh plan before syncing.`)
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") { toast.dismiss(progress); return }
      toast.finish(progress, "error", errorMessage(cause), cause)
      if (cause instanceof APIError && cause.status === 409) await refreshConflictsAfterAdoption(true)
    }
  }

  function configureIgnore(prefill: Omit<IgnorePrefill, "nonce">) {
    setIgnorePrefill((current) => ({ ...prefill, nonce: (current?.nonce ?? 0) + 1 }))
    setConflictOpen(false)
    selectTab("settings", "exclusions")
  }

  function configureConflictIgnore() {
    if (!ownershipConflict) return
    configureIgnore({ mode: "resource", version: ownershipConflict.identity.apiVersion, kind: ownershipConflict.identity.kind, namespace: ownershipConflict.identity.namespace, name: ownershipConflict.identity.name, reason: "Managed by another controller" })
  }

  async function saveRenderSettings(settings: { kustomizeHelmEnabled: boolean; kustomizeNamespaceOverride: boolean }) {
    if (!application || application.renderer !== "kustomize") return
    setBusy(true); setPendingAction("render-settings"); setError(null)
    try {
      await api<Application>(`/api/v1/applications/${encodeURIComponent(applicationID)}/render-settings`, { method: "PUT", body: JSON.stringify(settings) })
      setApprovalSummary(null)
      await loadData()
      toast.success("Render setting saved. Earlier plans are stale; create and review a new plan before syncing.")
    } catch (cause) { toast.error(errorMessage(cause), cause) }
    finally { setBusy(false); setPendingAction("") }
  }

  function acceptRefreshedPlan(cause: unknown) {
    if (!(cause instanceof APIError) || cause.status !== 409 || typeof cause.payload !== "object" || !cause.payload || !("plan" in cause.payload)) return false
    const refreshed = (cause.payload as { plan: PlanRecord }).plan
    setActivePlan(refreshed)
    setPlans((current) => [refreshed, ...current.filter((item) => item.id !== refreshed.id)])
    setApprovalSummary(null)
    toast.error("The plan changed since it was reviewed. A fresh snapshot is shown; review it before continuing.", cause)
    return true
  }

  function toggleResourceExclusion(identity: Identity) {
    if (!activePlan) return
    const removing = selectionResources.some(item => sameIdentity(item, identity))
    setSelectionDraft({ planId: activePlan.id, resources: removing ? selectionResources.filter(item => !sameIdentity(item, identity)) : [...selectionResources, identity], fields: selectionFields, recreations: removing ? selectionRecreations : selectionRecreations.filter(item => !sameIdentity(item.identity, identity)) })
    setApprovalSummary(null)
  }

  function toggleFieldExclusion(identity: Identity, path: string) {
    setSelectionFields((current) => current.some((item) => sameIdentity(item.identity, identity) && item.path === path)
      ? current.filter((item) => !(sameIdentity(item.identity, identity) && item.path === path))
      : [...current, { identity, path }])
    setApprovalSummary(null)
  }

  const selectionDirty = (() => {
    if (!activePlan) return false
    const originalResources = activePlan.plan.selection?.resources ?? []
    const originalFields = activePlan.plan.selection?.fields ?? []
    const resources = (items: Identity[]) => items.map(diffId).sort().join("\n")
    const fields = (items: FieldExclusion[]) => items.map((item) => `${diffId(item.identity)}\n${item.path}`).sort().join("\n")
    const recreations = (items: RecreationSelection[]) => items.map(item => `${diffId(item.identity)}:${item.propagationPolicy}`).sort().join("\n")
    return resources(selectionResources) !== resources(originalResources) || fields(selectionFields) !== fields(originalFields) || recreations(selectionRecreations) !== recreations(activePlan.plan.selection?.recreations ?? [])
  })()

  async function keepDecommissionNamespaces(keepNamespaces: boolean) {
    if (!activePlan) return
    setBusy(true); setPendingAction("namespace-retention"); setError(null)
    try {
      const plan = await apiPost<PlanRecord>(`/api/v1/plans/${encodeURIComponent(activePlan.id)}/selections`, { keepNamespaces })
      setApprovalSummary(null)
      setActivePlan(plan)
      setPlans((current) => [plan, ...current.filter((item) => item.id !== plan.id).map((item) => item.status === "current" ? { ...item, status: "stale" } : item)])
      toast.success(keepNamespaces ? "Namespace will be kept. Review and approve the updated deletion plan." : "Namespace deletion included. Review and approve the updated plan.")
    } catch (cause) { toast.error(errorMessage(cause), cause) }
    finally { setBusy(false); setPendingAction("") }
  }

  function preparePartial(excluded: Identity[]) {
    if (!activePlan || selectionDirty || hasPendingOperation) return
    const keep = (entry: {identity: Identity}) => !excluded.some(id => sameIdentity(id,entry.identity))
    setSelectionDraft({ planId:activePlan.id, resources:[...selectionResources,...excluded], fields:selectionFields.filter(keep), recreations:selectionRecreations.filter(keep) })
    setApprovalSummary(null)
    toast.success("Partial selection prepared. Review the exclusions and save to revalidate.")
  }

  async function replaceScheduled(operation:Operation,preview:PlanRecord) {
    setBusy(true)
    try {
      const next = await apiPost<PlanRecord>(`/api/v1/operations/${encodeURIComponent(operation.id)}/replace`,{ previewDigest:preview.plan.digest })
      setApprovalSummary(null)
      setActivePlan(next)
      setPlans(current=>[next,...current.map(item=>item.id===operation.planId?{...item,status:"stale"}:item)])
      toast.success("Queued sync cancelled. Review the replacement and obtain any required approvals.")
      await refreshSummary()
    } finally {setBusy(false)}
  }

  async function savePlanSelection() {
    if (!activePlan || !selectionDirty) return
    setBusy(true); setPendingAction("selection"); setError(null); setApprovalSummary(null)
    try {
      const plan = await apiPost<PlanRecord>(`/api/v1/plans/${encodeURIComponent(activePlan.id)}/selections`, { resources: selectionResources, fields: selectionFields, recreations: selectionRecreations })
      setActivePlan(plan)
      setPlans((current) => [plan, ...current.filter((item) => item.id !== plan.id)])
      toast.success(`A new immutable plan is ready with ${plan.plan.changes.length} change${plan.plan.changes.length === 1 ? "" : "s"} to apply.`)
    } catch (cause) { if (!acceptRefreshedPlan(cause)) toast.error(errorMessage(cause), cause) }
    finally { setBusy(false); setPendingAction("") }
  }

  function invalidatePlans() {
    setPlans((current) => current.map((record) => record.status === "current" ? { ...record, status: "stale" } : record))
    setActivePlan((current) => current?.status === "current" ? { ...current, status: "stale" } : current)
    setApprovalSummary(null)
  }

  async function saveIgnoreRule(identity: Identity, path: string, reason: string) {
    const cleanReason = reason.trim()
    if (cleanReason.length < 5) { toast.error("Add a short reason before saving a permanent ignore rule."); return }
    setBusy(true); setPendingAction("save-ignore-rule"); setError(null)
    try {
      const rule = await apiPost<IgnoreRule>(`/api/v1/applications/${encodeURIComponent(applicationID)}/ignore-rules`, { identity, path, reason: cleanReason })
      setIgnoreRules((current) => [rule, ...current])
      invalidatePlans()
      toast.success("Ignore rule saved. Existing plans are stale; refresh the plan when ready.")
    } catch (cause) { toast.error(errorMessage(cause), cause) }
    finally { setBusy(false); setPendingAction("") }
  }

  async function removeIgnoreRule(rule: IgnoreRule) {
    setBusy(true); setPendingAction("remove-ignore-rule"); setError(null)
    try {
      await apiDelete<void>(`/api/v1/applications/${encodeURIComponent(applicationID)}/ignore-rules/${encodeURIComponent(rule.id)}`)
      setIgnoreRules((current) => current.filter((item) => item.id !== rule.id))
      invalidatePlans()
      toast.success("Ignore rule removed. Refresh the plan before syncing.")
    }
    finally { setBusy(false); setPendingAction("") }
  }

  async function addIgnore(ignore: NewIgnore): Promise<boolean> {
    if (!application) return false
    setBusy(true); setPendingAction("add-ignore"); setError(null)
    try {
      if (ignore.mode === "resource") {
        const rule = await apiPost<IgnoreRule>(`/api/v1/applications/${encodeURIComponent(applicationID)}/ignore-rules`, { identity: { clusterId: application.clusterId, apiVersion: ignore.version.trim(), kind: ignore.kind.trim(), namespace: ignore.namespace.trim(), name: ignore.name.trim() }, reason: ignore.reason.trim() })
        setIgnoreRules((current) => [rule, ...current])
      } else {
        const selector = await apiPost<IgnoreSelector>(`/api/v1/applications/${encodeURIComponent(applicationID)}/ignore-selectors`, { apiVersion: ignore.mode === "kind" ? ignore.version.trim() : "", kind: ignore.mode === "kind" ? ignore.kind.trim() : "", labelKey: ignore.mode === "label" ? ignore.labelKey.trim() : "", labelValue: ignore.mode === "label" ? ignore.labelValue.trim() : "", reason: ignore.reason.trim() })
        setIgnoreSelectors((current) => [selector, ...current])
      }
      invalidatePlans()
      toast.success("Exclusion saved. Existing plans are stale; refresh the plan before syncing.")
      return true
    } catch (cause) { toast.error(errorMessage(cause), cause); return false }
    finally { setBusy(false); setPendingAction("") }
  }

  async function removeIgnoreSelector(selector: IgnoreSelector) {
    setBusy(true); setPendingAction("remove-ignore-selector"); setError(null)
    try {
      await apiDelete(`/api/v1/applications/${encodeURIComponent(applicationID)}/ignore-selectors/${encodeURIComponent(selector.id)}`)
      setIgnoreSelectors((current) => current.filter((item) => item.id !== selector.id))
      invalidatePlans()
      toast.success("Exclusion removed. Refresh the plan before syncing.")
    } finally { setBusy(false); setPendingAction("") }
  }

  async function deleteApplication(deletePolicy: string) {
    const result = await api<{ deleted: boolean; plan?: PlanRecord }>(`/api/v1/applications/${encodeURIComponent(applicationID)}?resources=${deletePolicy}`, { method: "DELETE" })
    if (result.deleted) { toast.success("Application deleted."); router.push("/applications"); router.refresh(); return }
    if (result.plan) {
      setActivePlan(result.plan)
      setPlans((current) => [result.plan!, ...current.filter((item) => item.id !== result.plan!.id)])
      setApplication((current) => current ? { ...current, decommissioning: true } : current)
      setApprovalSummary(null)
      toast.success(`Deletion plan ready for ${result.plan.plan.changes.length} managed resources. Review and approve it before applying.`)
      selectTab("changes")
    }
  }

  async function cancelDecommission() {
    setBusy(true); setPendingAction("cancel-decommission"); setError(null)
    try { await apiPost(`/api/v1/applications/${encodeURIComponent(applicationID)}/cancel-decommission`); await loadData(); toast.success("Application deletion cancelled. Refresh a normal plan before syncing.") }
    catch (cause) { toast.error(errorMessage(cause), cause) }
    finally { setBusy(false); setPendingAction("") }
  }

  async function retryPlans() {
    const epoch = loadEpoch.current
    setRetryingPlans(true)
    try {
      const result = await api<ListResponse<PlanRecord>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/plans`)
      if (epoch !== loadEpoch.current) return
      setPlans(result.items)
      setActivePlan((selected) => result.items.find((plan) => plan.id === selected?.id) ?? result.items[0] ?? null)
      setPlansError(null)
    } catch (cause) { if (epoch === loadEpoch.current) setPlansError(cause) }
    finally { setRetryingPlans(false) }
  }

  async function refreshSummary() {
    try {
      const [inventory, operationList, topologyResult, planList, ruleList, rollbackTargetList] = await Promise.all([
        api<ListResponse<ManagedResource>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/resources`),
        api<ListResponse<Operation>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/operations`),
        api<ResourceTopology>(`/api/v1/applications/${encodeURIComponent(applicationID)}/topology`).catch(() => null),
        api<ListResponse<PlanRecord>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/plans`),
        api<ListResponse<IgnoreRule>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/ignore-rules`),
        api<ListResponse<RollbackTarget>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/rollback-targets`).catch(() => ({ items: [] as RollbackTarget[] })),
      ])
      setPlansError(null); setOperationsError(null); setResources(inventory.items); setOperations(operationList.items); setTopology(topologyResult); setPlans(planList.items); setIgnoreRules(ruleList.items); setRollbackTargets(rollbackTargetList.items)
      setActivePlan((current) => current ? planList.items.find((plan) => plan.id === current.id) ?? current : planList.items[0] ?? null)
    } catch { /* the primary plan result remains useful when a secondary panel is unavailable */ }
  }

  async function retryReconciliation(operationId?: string) {
    setBusy(true); setPendingAction("retry-reconciliation"); setError(null)
    try {
      const result = await toast.promise(apiPost<{ status: "queued" | "review_required" | "up_to_date"; operation?: Operation; plan?: PlanRecord }>(`/api/v1/applications/${encodeURIComponent(applicationID)}/retry`, operationId ? { operationId } : {}), {
        loading: "Refreshing the reconciliation plan…",
        success: (outcome) => outcome.status === "review_required" ? "Fresh reconciliation plan ready for review."
          : outcome.status === "up_to_date" ? "Live cluster state already matches the desired revision."
          : "Fresh reconciliation plan queued.",
        error: null,
      })
      if (result.plan) {
        setPlans((current) => [result.plan!, ...current.filter((item) => item.id !== result.plan!.id)])
        setActivePlan(result.plan)
      }
      if (result.operation) setOperations((current) => [result.operation!, ...current.filter((item) => item.id !== result.operation!.id)])
      if (result.status === "review_required") selectTab("changes")
      await loadData()
    } catch (cause) { toast.error(errorMessage(cause), cause) }
    finally { setBusy(false); setPendingAction("") }
  }

  async function approvePlan() {
    if (!activePlan || selectionDirty) return
    setBusy(true); setPendingAction("approve-plan"); setError(null)
    try {
      const task = await backgroundTasks.queue<{ id: string; expiresAt: string; operation?: Operation; autoApplyError?: string }>(`/api/v1/plans/${encodeURIComponent(activePlan.id)}/approvals`, { comment: approvalComment.trim(), planDigest: activePlan.plan.digest })
      setApprovalComment("")
      void finishApproval(task, activePlan.id)
    } catch (cause) { if (!(cause instanceof Error && cause.name === "AbortError") && !acceptRefreshedPlan(cause)) toast.error(errorMessage(cause), cause) }
    finally { setBusy(false); setPendingAction("") }
  }

  async function finishApproval(task: BackgroundTask<{ id: string; expiresAt: string; operation?: Operation; autoApplyError?: string }>, planId: string) {
    const progress = toast.loading("Recording your approval…")
    try {
      const result = await backgroundTasks.wait(task)
      if (result.operation) {
        setApprovalSummary(null)
        toast.finish(progress, "success", "Final approval recorded. Automatic sync queued for the reviewed plan.")
        await loadData()
        await refreshSummary()
        return
      }
      const summary = await api<PlanApprovalSummary>(`/api/v1/plans/${encodeURIComponent(planId)}/approvals`)
      setApprovalSummary(summary)
      if (result.autoApplyError) toast.finish(progress, "warning", result.autoApplyError)
      else toast.finish(progress, "success", `Approval recorded: ${summary.approvedApprovals} of ${summary.requiredApprovals} required.`)
    } catch (cause) {
      if ((cause instanceof Error && cause.name === "AbortError") || acceptRefreshedPlan(cause)) toast.dismiss(progress)
      else toast.finish(progress, "error", errorMessage(cause), cause)
    }
  }

  async function applyPlan() {
    if (!activePlan || selectionDirty) return
    setBusy(true); setPendingAction("apply-plan"); setError(null)
    try {
      const approvalIds = currentApprovalSummary?.approvals.filter((item) => item.eligible).map((item) => item.id) ?? []
      const result = await apiPost<{ operation: Operation }>(`/api/v1/plans/${encodeURIComponent(activePlan.id)}/apply`, { approvalIds })
      setOperations((current) => [result.operation, ...current.filter((operation) => operation.id !== result.operation.id)])
      toast.success(result.operation.message || "Sync queued.")
      setApprovalSummary(null)
      // The durable operation is already queued. Refresh page data independently
      // so unrelated reads cannot keep the sync button spinning or report failure.
      void loadData().catch(setError)
    } catch (cause) {
      if (!acceptRefreshedPlan(cause)) toast.error(errorMessage(cause), cause)
    } finally { setBusy(false); setPendingAction(""); await refreshSummary() }
  }

  async function createRollbackPlan(target: RollbackRequest): Promise<boolean> {
    setBusy(true); setPendingAction("rollback-plan"); setError(null); setApprovalSummary(null)
    try {
      const plan = await toast.promise(apiPost<PlanRecord>(`/api/v1/applications/${encodeURIComponent(applicationID)}/rollback-plans`, { kind: target.kind, targetId: target.id, revision: target.revision }), {
        loading: "Building the rollback plan…",
        success: (created) => `Rollback plan ready: ${created.plan.changes.length} reviewed change${created.plan.changes.length === 1 ? "" : "s"}. No cluster resources have changed.`,
        error: null,
      })
      setActivePlan(plan)
      setPlans((current) => [plan, ...current.filter((item) => item.id !== plan.id)])
      selectTab("changes")
      await refreshSummary()
      return true
    } catch (cause) { if (!acceptRefreshedPlan(cause)) toast.error(errorMessage(cause), cause); return false }
    finally { setBusy(false); setPendingAction("") }
  }

  async function syncResource(identity: Identity) {
    const key = identityKey(identity)
    setSyncingResource(key); setPendingAction("resource-sync")
    try {
      const result = await apiPost<ResourceSyncResult>(`/api/v1/applications/${encodeURIComponent(applicationID)}/resource-sync`, { identity })
      if (result.plan) {
        setPlans((current) => [result.plan!, ...current.filter((item) => item.id !== result.plan!.id)])
        setActivePlan(result.plan)
      }
      if (result.operation) setOperations((current) => [result.operation!, ...current.filter((item) => item.id !== result.operation!.id)])
      if (result.status === "up_to_date") toast.success(`${identity.kind} ${identity.name} already matches Git.`)
      else if (result.status === "review_required") { toast.withAction(`A plan for ${identity.kind} ${identity.name} needs review before it is synced.`, "Review", () => selectTab("changes")) }
      else toast.success(`Sync queued for ${identity.kind} ${identity.name}.`)
      await refreshSummary()
    } catch (cause) { toast.error(errorMessage(cause), cause) }
    finally { setSyncingResource(""); setPendingAction("") }
  }

  async function pauseSync() {
    setBusy(true); setPendingAction("pause-sync")
    try {
      const updated = await apiPost<Application>(`/api/v1/applications/${encodeURIComponent(applicationID)}/pause`, {})
      setApplication(updated)
      toast.success("Auto-sync paused. You can now make manual changes.")
    } catch (cause) { toast.error(errorMessage(cause), cause) }
    finally { setBusy(false); setPendingAction("") }
  }

  async function updateRollbackTracking(action: "keep" | "resume") {
    if (!application) return
    if (action === "resume" && application.rollbackResumeRequiresRevision && !resumeRevision.trim()) {
      toast.error("Choose a Git revision before resuming after the first deployment.")
      return
    }
    setBusy(true); setPendingAction(`rollback-state-${action}`); setError(null)
    try {
      const updated = await apiPost<Application>(`/api/v1/applications/${encodeURIComponent(applicationID)}/rollback-state`, { action, revision: action === "resume" ? resumeRevision.trim() : "" })
      setApplication(updated)
      setResumeRevision("")
      toast.success(action === "keep" ? "Rollback pin kept. Auto-sync remains paused." : "Tracked source restored and auto-sync resumed.")
      await refreshSummary()
    } catch (cause) { toast.error(errorMessage(cause), cause) }
    finally { setBusy(false); setPendingAction("") }
  }

  const canDeploy = workspace?.role === "owner" || workspace?.role === "deployer"
  const canApprove = workspace?.role === "owner"
  const canUploadSource = canDeploy && application?.labels?.["justcd.io/published"] === "true" && (canApprove || !!application.labels?.["justcd.io/publishing-profile"])
  // Published by hand: JustCD generated its build files but no profile manages them.
  const manualPublication = application?.labels?.["justcd.io/published"] === "true" && !application.labels?.["justcd.io/publishing-profile"]
  const claimableConflictKeys = ownershipConflicts.filter((item) => isClaimable(item, applicationID)).map((item) => diffId(item.identity))

  const requiredApprovals = activePlan ? activePlan.plan.requiredApprovals ?? (activePlan.plan.requiresApproval ? 1 : 0) : 0
  const currentApprovalSummary = approvalSummary?.planId === activePlan?.id ? approvalSummary : null
  const approvedApprovals = currentApprovalSummary?.approvedApprovals ?? 0
  const approvalsComplete = currentApprovalSummary?.approvalsComplete ?? approvedApprovals >= requiredApprovals
  const approverRoles = activePlan?.plan.approverRoles ?? []
  const approverUserIds = activePlan?.plan.approverUserIds ?? []
  const displayedApproverRoles = approverRoles.length > 0 || approverUserIds.length > 0 || activePlan?.plan.ownerApproval || requiredApprovals === 0 ? approverRoles : ["owner"]
  const displayedApproverMembers = approverUserIds.map((userId) => {
    const member = workspaceMembers.find((item) => item.id === userId)
    return { id: userId, label: member?.displayName || member?.email || `Former member (${userId.slice(0, 8)})` }
  })
  const displayedApproverOwners = (activePlan?.plan.ownerApproval?.approverIds ?? []).map((userId) => {
    const member = workspaceMembers.find((item) => item.id === userId)
    return { id: userId, label: member?.displayName || member?.email || `Former member (${userId.slice(0, 8)})` }
  })
  const deletionApprovalCount = application?.approvalPolicyOverride?.deletion?.requiredApprovals ?? workspace?.approvalPolicy.deletion.requiredApprovals ?? 1
  const latestOperation = operations[0]
  const latestPlan = plans[0]
  const visibleOperation = operations.find((operation) => operation.status === "queued" || operation.status === "running") ?? (latestOperation && (latestOperation.status === "failed" || latestOperation.status === "cancelled" || (latestOperation.status === "succeeded" && latestOperation.planId === latestPlan?.id)) ? latestOperation : null)
  const reviewedOperation = operations.find(item => item.type !== "resource_action" && item.planId === activePlan?.id)

  const namespaceMismatch = Boolean(application?.renderer === "kustomize" && kustomization?.namespace && application.namespaces.length === 1 && kustomization.namespace !== application.namespaces[0].namespace)
  if (loading && !application) return <ApplicationDetailSkeleton />

  const deletionPlan = application?.decommissioning || application?.configurationMissing
  const refreshReason = busy ? "Wait for the current action to finish."
    : deletionPlan && hasPendingOperation ? "Wait for the operation to finish before planning deletion."
    : deletionPlan ? (!canApprove ? "An owner must plan deletion." : undefined)
    : !canDeploy ? "A deployer or owner must check for changes." : undefined
  const createPlanDisabled = Boolean(refreshReason)
  const aiInAttention: boolean = Boolean(application?.statusIssues?.length) && activeTab === "topology"
  const appStatus = application ? deriveApplicationStatus(application, { plan: latestPlan ?? null, conflictCount: ownershipConflict ? ownershipConflicts.length : 0 }) : null

  const operationBar = (embedded: boolean, shown = visibleOperation) => shown && application ? <OperationBar embedded={embedded} hideStages={!embedded} aiAction={shown.status === "failed" ? <AIAssistant key={`ai-op-${shown.id}`} workspaceId={application.workspaceId} applicationId={application.id} features={["summary", "diagnose"]} operations={[shown]} initialOperationId={shown.id} autoRun="summary" buttonLabel="Explain failure" /> : undefined} onCreatePlan={() => void createPlan()} canCreatePlan={!createPlanDisabled} key={shown.id} operation={shown} plan={plans.find((plan) => plan.id === shown.planId)} checkpointId={shown.rollbackCheckpointId ?? rollbackTargets.find(target=>target.kind==="pre_operation" && target.operationId===shown.id)?.id} canRestore={canApprove} disabled={busy || hasPendingOperation} onRestore={(target) => void createRollbackPlan(target)} canCancel={canDeploy && !busy} scheduleActions={shown.status === "queued" ? <ScheduledOperationActions operation={shown} canOverride={canApprove} canCancel={canDeploy} onUpdated={loadData} /> : undefined} onUpdated={loadData} onReviewResource={(identity) => { const operationPlan = plans.find((plan) => plan.id === shown.planId); if (operationPlan) setActivePlan(operationPlan); setReviewResource(diffId(identity)); selectTab("changes") }} /> : null

  const failure = visibleOperation?.status === "failed" && visibleOperation.planId === latestPlan?.id
  const recovery = failure && visibleOperation?.progress?.resources?.some(r=>r.reasonCode==="statefulset_recreation_incomplete")
  const problems = latestPlan ? issues(latestPlan.plan) : []
  const reviewIsNextStep = Boolean(latestPlan && (failure || hasPendingOperation || (appStatus?.plan.state === "current" && latestPlan.plan.changes.length))) && activeTab !== "changes"
  const reviewLabel = heldSync ? "View scheduled sync" : hasPendingOperation ? "View progress"
    : recovery ? "Recover StatefulSet" : failure ? "Review failure"
    : problems.length ? `Resolve ${problems.length} ${problems.length===1?"issue":"issues"}`
    : currentApprovalSummary?.planId===latestPlan?.id && currentApprovalSummary?.canApprove && !currentApprovalSummary.currentUserApproved ? "Review & approve"
    : `Review ${latestPlan?.plan.changes.length ?? 0} ${latestPlan?.plan.changes.length===1?"change":"changes"}`
  const refreshIsNextStep = !reviewIsNextStep && plansError == null && !hasPendingOperation && (!latestPlan || appStatus?.plan.state === "stale" || appStatus?.plan.state === "expired" || !latestPlan.plan.changes.length)
  const refreshLabel = hasPendingOperation && !deletionPlan ? "Preview changes" : activePlan?.status==="preview" ? "Check for changes" : !latestPlan ? "Check for changes" : appStatus?.plan.state==="expired" || appStatus?.plan.state==="stale" ? "Refresh plan" : !latestPlan.plan.changes.length ? "Check again" : "Check for changes"
  const runtimeIssue = appStatus ? runtimeProblem(appStatus) : false
  const refreshButton = <Button loading={pendingAction === "create-plan"} onClick={() => void createPlan()} disabled={createPlanDisabled}><HugeiconsIcon icon={RefreshIcon} strokeWidth={1.8} aria-hidden="true" /><span className="max-sm:sr-only">{refreshLabel}</span></Button>
  const headerActions = application && <>
      {pendingData.workspace && <span role="status" className="text-sm text-muted-foreground">Loading permissions…</span>}
      {refreshIsNextStep && activeTab !== "changes" && (refreshReason
        ? <Tooltip>
          <TooltipTrigger render={<span tabIndex={0} className="inline-flex" />}>{refreshButton}</TooltipTrigger>
          <TooltipContent>{refreshReason}</TooltipContent>
        </Tooltip>
        : refreshButton)}
      {reviewIsNextStep && <Button onClick={() => {
        const target = (hasPendingOperation || failure) ? plans.find(p=>p.id===visibleOperation?.planId) ?? latestPlan : latestPlan
        if (target) {setActivePlan(target); setReviewResource(problems[0] ? diffId(problems[0].identity) : "")}
        selectTab("changes")
      }}><span>{reviewLabel}</span><HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={1.8} aria-hidden="true" data-icon="inline-end" /></Button>}
      {!aiInAttention && <AIAssistant key={`ai-${application.id}-${activePlan?.id}-${activePlan?.plan.digest}`} workspaceId={application.workspaceId} applicationId={application.id} planId={activePlan?.status === "preview" ? undefined : activePlan?.id} features={activeTab === "changes" ? ["plan", "drift", "ask"] : activeTab === "activity" ? ["summary", "ask"] : ["diagnose", "ask"]} operations={activeTab === "activity" ? operations : undefined} />}
      <RowActions label={application.name} items={[
        ...(!refreshIsNextStep && activeTab !== "changes" && (canDeploy || canApprove) ? [{ label: refreshLabel, icon: RefreshIcon, disabled: createPlanDisabled, onSelect: () => void createPlan() }] : []),
        ...(canUploadSource ? [{ label: "Upload new version", icon: Upload01Icon, separatorBefore: true, disabled: busy || application.decommissioning, onSelect: () => router.push(`/applications/${applicationID}/publish`) }] : []),
        ...(canApprove && manualPublication && !application.decommissioning ? [
          { label: "Update build setup", icon: Wrench01Icon, disabled: busy, onSelect: () => router.push(`/applications/${applicationID}/build-setup`) },
          { label: "Convert to profile…", icon: ArrowDataTransferHorizontalIcon, disabled: busy || hasPendingOperation, onSelect: () => setConvertOpen(true) },
        ] : []),
        ...(canApprove && !application.decommissioning && !application.repositoryConfigurationId ? [{ label: "Edit application", icon: Edit02Icon, separatorBefore: !canUploadSource, disabled: busy || hasPendingOperation || Boolean(application.branchTest), onSelect: () => router.push(`/applications/${applicationID}/edit`) }] : []),
        ...(canApprove && !application.branchTest ? [{ label: "Test branch…", icon: TestTubeIcon, disabled: busy || hasPendingOperation || application.decommissioning || Boolean(application.configurationMissing) || Boolean(application.rollbackResumeAvailable) || Boolean(application.applicationGroupId), onSelect: () => setBranchTestOpen(true) }] : []),
        ...(canApprove && !application.pausedAt && !application.decommissioning ? [{ label: "Pause application…", icon: PauseIcon, separatorBefore: true, disabled: busy, onSelect: () => setPauseOpen(true) }] : []),
        ...(canApprove && !application.autoSyncPaused ? [{ label: "Pause auto-sync only", icon: PauseIcon, separatorBefore: Boolean(application.pausedAt || application.decommissioning), disabled: busy || hasPendingOperation, onSelect: () => void pauseSync() }] : []),
      ]} />
    </>

  return <ScrollHeader className="max-lg:[--scroll-header-top:3.5rem]" onCollapsedChange={setHeaderCollapsed}>
    <ScrollHeader.Bar className="px-0">
      {!headerCollapsed && <PageBreadcrumb size="sm" className="relative min-w-0 shrink" crumbs={[{ label: "Applications", href: "/applications" }, { label: application?.name ?? "Application" }]} />}
      <ScrollHeader.Title>{application?.name ?? "Application not found"}</ScrollHeader.Title>
      {headerCollapsed && appStatus && <span className="relative hidden sm:inline-flex">{runtimeIssue ? <StatusBadge status={`Runtime ${appStatus.runtime.status}`} /> : <StatusBadge status={appStatus.sync} />}</span>}
      {/* The bar is one 56px row: on phones the actions do not fit beside the trail, so they sit under the title instead. */}
      {wideHeader && <ScrollHeader.Actions>{headerActions}</ScrollHeader.Actions>}
    </ScrollHeader.Bar>
    <ScrollHeader.Large className="px-0 pb-0">
      {/* Under the name: where it runs, and when deploying is restricted until. Revision and health live in the panel below. */}
      <PageHeading title={application?.name ?? "Application not found"} description="" metadata={application && <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground"><ApplicationDestination application={application} cluster={clusterStatuses[application.clusterId]} /><DeploymentScheduleNotice key={application.id} layout="chip" scope="applications" id={application.id} onViewSchedule={() => selectTab("settings", "schedule")} /></div>} actions={!wideHeader ? headerActions : undefined} />
      {application && <RuntimeHealthStrip topology={topology} operations={operations} reconnecting={Boolean(topologyError)} onInspect={id => { setInspection({ id }); selectTab("topology") }} badges={false} application={application} status={appStatus!} healthHistory={healthHistory} open={healthOpen} onOpenChange={setHealthOpen} />}
    </ScrollHeader.Large>
    {error != null && <ErrorNotice error={error} onRetry={() => { setError(null); void loadData().catch(setError) }} />}
    {/* Runtime health lives in the App health card; the digest holds what needs an action. */}
    {application && <PausedNotice application={application} canManage={canApprove} onResumed={setApplication} />}
    {application && <AttentionBar compact={activeTab !== "topology"} operation={!loading && visibleOperation?.status === "failed" && !(activeTab === "changes" && visibleOperation.planId === activePlan?.id) ? operationBar(true) : undefined} application={application} latestOperation={latestOperation} canDeploy={canDeploy} onRetryReconciliation={() => void retryReconciliation()} onViewActivity={activeTab === "activity" ? undefined : () => selectTab("activity")} canApprove={canApprove} busy={busy} hasPendingOperation={hasPendingOperation} pendingAction={pendingAction} plansError={plansError} retryingPlans={retryingPlans} onRetryPlans={() => void retryPlans()}
        conflictCount={ownershipConflict ? ownershipConflicts.length : 0} onReviewConflicts={() => setConflictOpen(true)}
        namespaceMismatch={namespaceMismatch} kustomizeNamespace={kustomization?.namespace} onReviewNamespaceSetting={() => selectTab("settings", "render")}
        onCancelDecommission={() => void cancelDecommission()}
        aiAction={aiInAttention ? <AIAssistant key={`ai-${application.id}-${activePlan?.id}-${activePlan?.plan.digest}`} workspaceId={application.workspaceId} applicationId={application.id} planId={activePlan?.status === "preview" ? undefined : activePlan?.id} features={activeTab === "changes" ? ["plan", "drift", "ask"] : activeTab === "activity" ? ["summary", "ask"] : ["diagnose", "ask"]} operations={activeTab === "activity" ? operations : undefined} /> : undefined} onConfigureExclusion={(issue) => configureIgnore({ mode: "kind", ...(issue.resource ? { version: issue.resource.apiVersion, kind: issue.resource.kind } : {}) })}
        resumeRevision={resumeRevision} onResumeRevisionChange={setResumeRevision} onKeepPin={() => void updateRollbackTracking("keep")} onResume={() => void updateRollbackTracking("resume")} onReviewOwners={() => selectTab("settings", "owners")} />}
      {application && appStatus && <div className="mb-5"><ApplicationStatusStrip application={application} status={appStatus} topology={topology} topologyPending={pendingData.topology} operations={operations} operationsPending={pendingData.operations} operationsError={operationsError} members={workspaceMembers} reconnecting={Boolean(topologyError)} onOpenHealth={() => setHealthOpen(true)} onSelectTab={(tab) => selectTab(tab)} /></div>}
      <Tabs value={activeTab} onValueChange={(value) => selectTab(String(value))} className="min-w-0">
        {application && <TabsList aria-label="Application views">
          {[
            { id: "topology", label: "Resources", count: pendingData.topology ? undefined : topology ? applicationResourceNodes(topology).length : undefined },
            { id: "changes", label: "Changes", count: pendingData.plans || plansError != null ? undefined : appStatus?.plan.state === "current" ? latestPlan!.plan.changes.length + (latestPlan?.plan.ignored?.length ?? 0) : latestPlan ? undefined : 0 },
            { id: "activity", label: "History" },
            ...(application.labels?.["justcd.io/published"] === "true" && canDeploy ? [{ id: "publishing", label: "Publishing" }] : []),
            { id: "pull-requests", label: "Pull requests" },
            { id: "settings", label: "Settings" },
          ].map((tab) => <TabsTrigger key={tab.id} value={tab.id} className={(tab.id === "publishing" && publishingInProgress) || (tab.id === "changes" && changesInProgress && !heldSync) ? "text-primary" : undefined}>
            {tab.label}{tab.id === "changes" && heldSync && <Badge variant="warning" size="sm">Queued</Badge>}
            {tab.id === "changes" && changesInProgress && !heldSync && <Badge variant="info" size="sm"><span aria-hidden="true" className="size-1.5 rounded-full bg-primary motion-safe:animate-pulse" />Running</Badge>}{tab.id === "publishing" && publishingInProgress && <Badge variant="info" size="sm"><span aria-hidden="true" className="size-1.5 rounded-full bg-primary motion-safe:animate-pulse" />In progress</Badge>}{tab.count !== undefined && <TabsBadge>{tab.count}</TabsBadge>}
          </TabsTrigger>)}
        </TabsList>}

    {application && canApprove && <PauseApplicationDialog application={application} open={pauseOpen} onOpenChange={setPauseOpen} onPaused={setApplication} />}
    {application && manualPublication && canApprove && <ConvertToProfileDialog open={convertOpen} onOpenChange={setConvertOpen} applicationId={application.id} workspaceId={application.workspaceId} />}
    {application && <BranchTestControls open={branchTestOpen} onOpenChange={setBranchTestOpen} application={application} canManage={canApprove} disabled={busy || hasPendingOperation} onSettings={() => selectTab("settings")} onReview={() => void createPlan()} onChanged={async (updated) => {
      if (updated.id !== applicationID) { router.push(`/applications/${updated.id}`); return }
      setApplication(updated)
      await loadData()
      selectTab("changes")
      toast.success(updated.branchTest ? "Branch selected. Create and review a fresh plan before deploying." : "Tracked source restored. Review a fresh plan before deploying and resuming auto-sync.")
    }} />}
    {application && <>
      {ownershipConflict && <OwnershipConflictDialog open={conflictOpen} onOpenChange={setConflictOpen} conflicts={ownershipConflicts} applicationId={application.id} canApprove={canApprove} busy={busy} selectedKeys={selectedConflictKeys} onSelectedKeysChange={setSelectedConflictKeys} claimableKeys={claimableConflictKeys} onAdopt={adoptConflict} onAdoptSelected={adoptSelectedConflicts} onConfigureIgnore={configureConflictIgnore} />}
    </>}
    {!loading && application && <>

        {application.labels?.["justcd.io/published"] === "true" && canDeploy && <TabsContent value="publishing" className="outline-none">
          <PublishingProgress publication={publication} failed={publicationFailed} deployedRevision={appStatus?.sync === "synced" && appStatus.pendingChanges === 0 ? application.lastSyncedRevision || undefined : undefined} onReview={() => selectTab("changes")} />
        </TabsContent>}

        <TabsContent value="topology" className="outline-none">
      {pendingData.topology || pendingData.resources || pendingData.plans || pendingData.operations ? <SectionLoading label="Loading the resource map" /> : <>
      {topologyError && <Alert tone="warning" className="mb-4"><Alert.Icon /><Alert.Title>Runtime updates interrupted. Retrying automatically; the map retains the last available observation.</Alert.Title><Alert.Actions><ErrorDetailsButton error={topologyError} /></Alert.Actions></Alert>}
      <ResourceMap inspection={inspection} cluster={clusterStatuses[application.clusterId]} queuedPlan={heldSync ? plans.find(plan => plan.id === visibleOperation?.planId) : undefined} reconnecting={Boolean(topologyError)} canSyncResources={canDeploy && !application.configurationMissing} onSyncResource={(identity) => void syncResource(identity)} syncingResource={syncingResource} stalePlan={plans[0] && plans[0].status !== "current" && plans[0].status !== "applied" ? plans[0] : null} conflicts={ownershipConflict ? ownershipConflicts.map((item) => item.identity) : []} onReviewConflicts={() => setConflictOpen(true)} canManageResources={canApprove} resourceActionsDisabled={busy || hasPendingOperation} onResourceActionComplete={async () => { setApplication(await api<Application>(`/api/v1/applications/${encodeURIComponent(applicationID)}`)); await refreshSummary() }} application={application} plan={plans[0]?.status === "current" ? plans[0] : null} inventory={resources} operations={operations} topology={topology} refreshing={topologyRefreshing} onRefresh={() => {
        setTopologyRefreshing(true)
        void api<ResourceTopology>(`/api/v1/applications/${encodeURIComponent(applicationID)}/topology?refresh=1`).then((result) => {
          setTopology(result); setTopologyError(null)
          void api<Application>(`/api/v1/applications/${encodeURIComponent(applicationID)}`).then(setApplication).catch(() => {})
          void api<ListResponse<ApplicationHealthTransition>>(`/api/v1/applications/${encodeURIComponent(applicationID)}/health-history`).then((history) => setHealthHistory(history.items)).catch(() => {})
        }).catch((cause) => { setTopologyError(cause); toast.error(errorMessage(cause), cause) }).finally(() => setTopologyRefreshing(false))
      }} onViewDiff={(identity) => {
        const matching = plans[0]?.plan.changes.some((change) => diffId(change.identity) === diffId(identity))
        if (matching && plans[0]?.id !== activePlan?.id) setActivePlan(plans[0])
        setReviewResource(diffId(identity))
        selectTab("changes")
        window.setTimeout(() => document.getElementById(diffId(identity))?.scrollIntoView({ behavior: "smooth", block: "center" }), 100)
      }} /></>}
        </TabsContent>

        <TabsContent value="changes" className="min-w-0 outline-none">
          <ChangesTab reviewContext={{application, operations, prepare:preparePartial, replace:replaceScheduled}} plans={plans} activePlan={activePlan} onSelectPlan={(id) => { setApprovalSummary(null); setActivePlan(plans.find((plan) => plan.id === id) ?? null) }} plansLoading={pendingData.plans} plansError={plansError} retryingPlans={retryingPlans} onRetryPlans={() => void retryPlans()}
            decommissioning={application.decommissioning} canDeploy={canDeploy} canApprove={canApprove} busy={busy} hasPendingOperation={hasPendingOperation} pendingAction={pendingAction} hasOwnershipConflict={Boolean(ownershipConflict)}
            onReviewOwnershipConflict={() => setConflictOpen(true)} reviewResource={reviewResource} onReviewResourceChange={setReviewResource}
            selectionRecreations={selectionRecreations} onRecreationChange={setRecreation} selectionResources={selectionResources} selectionFields={selectionFields} selectionDirty={selectionDirty} onToggleResource={toggleResourceExclusion} onToggleField={toggleFieldExclusion}
            onResetSelection={() => setSelectionDraft(null)} onSaveSelection={() => void savePlanSelection()} onKeepNamespacesChange={(keep) => void keepDecommissionNamespaces(keep)}
            ignoreRules={ignoreRules} ignoreReasons={ignoreReasons} onIgnoreReasonChange={(key, reason) => setIgnoreReasons((current) => ({ ...current, [key]: reason }))} onSaveIgnore={(identity, path, reason) => void saveIgnoreRule(identity, path, reason)} onRemoveRule={removeIgnoreRule}
            requiredApprovals={requiredApprovals} approvedApprovals={approvedApprovals} approvalsComplete={approvalsComplete} approverRoles={displayedApproverRoles} approverMembers={displayedApproverMembers} approverOwners={displayedApproverOwners} approvalSummary={currentApprovalSummary} approvalError={approvalError && approvalError.planId === activePlanId ? approvalError.cause : null}
            autoApplyAfterApproval={(application.syncPolicy === "auto-safe" || application.syncPolicy === "auto") && !application.autoSyncPaused && !application.decommissioning && !activePlan?.plan.rollback && !activePlan?.plan.decommission}
            approvalComment={approvalComment} onApprovalCommentChange={setApprovalComment} onApprove={approvePlan} onApply={applyPlan} onCreatePlan={() => void createPlan()}
            refresh={canDeploy || canApprove ? { label: refreshLabel, primary: refreshIsNextStep || (activePlan?.status === "preview" && !hasPendingOperation), disabled: createPlanDisabled, disabledReason: refreshReason } : undefined}
            operationDetails={reviewedOperation ? operationBar(false,reviewedOperation) : undefined}
            approvalPending={backgroundTasks.tasks.some((task) => task.kind === "approval" && taskPending(task))}
            planTask={backgroundTasks.tasks.find((task) => task.kind === "plan")}
            operation={reviewedOperation}
            progress={<>
              <BackgroundTaskStatus hideStages tasks={backgroundTasks.tasks.filter((task) => task.kind === "adopt" || (task.kind === "approval" && task.status === "failed"))} operations={operations} error={backgroundTasks.error} onRefresh={() => void backgroundTasks.refresh()} />
            </>} />
        </TabsContent>

        <TabsContent value="activity" className="outline-none">
          <HistoryTab key={application.id} application={application} operations={operations} operationsLoading={pendingData.operations} plans={plans} members={workspaceMembers} onViewPlan={(planId) => { const plan = plans.find((item) => item.id === planId); if (plan) { setApprovalSummary(null); setActivePlan(plan) } selectTab("changes") }} rollbackTargets={rollbackTargets} canDeploy={canDeploy} canApprove={canApprove} busy={busy} hasPendingOperation={hasPendingOperation} pendingAction={pendingAction} onRetryReconciliation={(operationId) => void retryReconciliation(operationId)} onCreateRollbackPlan={createRollbackPlan} />
        </TabsContent>

        <TabsContent value="pull-requests" className="outline-none">
          <PullRequestsWorkspace embedded canConfigure={canApprove} />
        </TabsContent>

        <TabsContent value="settings" keepMounted className="outline-none">
          <SettingsTab canUpgradeProfile={canDeploy} onOpenHistory={() => selectTab("activity")} section={settingsSection} onSectionChange={(section) => selectTab("settings", section)} schedule={<SettingsSection title="Deployment schedule" description="When deployments can start, and any freezes that take precedence."><DeploymentSchedulePanel key={application.id} scope="applications" id={application.id} canEdit={canApprove} layout="settings" /></SettingsSection>} application={application} kustomization={kustomization} kustomizationError={kustomizationError} canApprove={canApprove} busy={busy} hasPendingOperation={hasPendingOperation} pendingAction={pendingAction} rulesLoading={pendingData.rules || pendingData.selectors} ignoreRules={ignoreRules} ignoreSelectors={ignoreSelectors} managedResourceCount={resources.length} deletionApprovalCount={deletionApprovalCount} prefill={ignorePrefill} onSaveRenderSettings={saveRenderSettings} onAddIgnore={addIgnore} onRemoveRule={removeIgnoreRule} onRemoveSelector={removeIgnoreSelector} onDeleteApplication={deleteApplication} onCancelDecommission={() => void cancelDecommission()} onOwnersChanged={() => void loadData()} />
        </TabsContent>
    </>}
      </Tabs>
  </ScrollHeader>
}
