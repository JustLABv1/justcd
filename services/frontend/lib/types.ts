export type User = {
  id: string
  email: string
  displayName: string
  isAdmin: boolean
  /** False for a self-registered account an administrator has not approved yet. */
  emailVerified?: boolean
  disabled: boolean
  deletedAt?: string
  createdAt: string
}

export type Workspace = {
  id: string
  name: string
  description: string
  role: "owner" | "deployer" | "viewer"
  approvalPolicy: ApprovalPolicy
  createdAt: string
}

export type ApprovalRule = {
  requiredApprovals: number
  approverRoles: string[]
  approverUserIds: string[]
  /** Application owners may approve, whatever their workspace role. */
  applicationOwners?: boolean
  /** How many of the required approvals must come from application owners. */
  requiredOwnerApprovals?: number
}

export type ApprovalPolicy = {
  sync: ApprovalRule
  deletion: ApprovalRule
}

export type ApprovalPolicyOverride = {
  sync?: ApprovalRule
  deletion?: ApprovalRule
}

export type WorkspaceMember = {
  id: string
  email: string
  displayName: string
  role: string
  disabled: boolean
  managedBySSO: boolean
  editable: boolean
}

export type Credential = {
  id: string
  workspaceId?: string
  name: string
  kind: "git-ssh" | "git-https" | "kubernetes-token" | "kubeconfig" | "helm-registry"
  endpoint?: string
  username?: string
  expiresAt?: string
  createdAt: string
}

export type Cluster = {
  connectionMode: "direct" | "agent"
  id: string
  workspaceId?: string
  name: string
  apiServer: string
  insecureSkipVerify: boolean
  defaultCredentialId?: string
  clusterScopeCredentialId?: string
  maxConcurrentOperations: number
  operationsPerMinute: number
  shared?: boolean
  ownerWorkspaceName?: string
  /** Set while every deployment to the cluster is held. */
  syncPausedAt?: string
  syncPausedByName?: string
  syncPauseReason?: string
  createdAt: string
}

export type NamespaceBinding = { namespace: string; credentialId?: string }

export type OnboardingStep = {
  id: string
  title: string
  status: "complete" | "action_required" | "failed"
  category?: "configuration" | "permission" | "connectivity" | "service_health" | string
  summary: string
  remediation?: string
  href?: string
  docsHref?: string
}

export type OnboardingClusterState = "online" | "waiting" | "offline" | "revoked" | "not_enrolled" | "verified" | "partial" | "unverified" | "failed"
export type OnboardingCluster = {
  id: string
  name: string
  mode: "agent" | "direct"
  state: OnboardingClusterState
  message?: string
  lastSeenAt?: string
}

export type OnboardingStatus = {
  /** Workspace-scoped goals of the guided setup. */
  steps: OnboardingStep[]
  completed: number
  total: number
  nextStepId?: string
  workspaceId?: string
  firstWorkspaceId?: string
  clusters: OnboardingCluster[]
  /** Instance-wide operator checks; they never block the guided steps. */
  system: OnboardingStep[]
  systemAttention: number
}

export type KubernetesPermissionCheck = {
  id: string
  title: string
  scope: string
  namespace?: string
  apiGroup: string
  resource: string
  verb: string
  status: "passed" | "missing" | "unknown" | "failed"
  allowed: boolean
}

export type KubernetesPermissionFailure = {
  code: string
  category: string
  message: string
  remediation: string
  retryable: boolean
}

export type KubernetesPermissionScope = {
  status: string
  checks: KubernetesPermissionCheck[]
  failure?: KubernetesPermissionFailure
}

export type KubernetesPermissionReport = {
  deploymentCredentials?: {
    mode: string
    provisioning: string
    issuance: string
    deployment: string
    serviceAccount: string
    requestedLifetimeSeconds: number
    deleteNamespaces?: boolean
    deploymentClusterRole?: string
  }
  status: string
  namespace: string
  serverVersion?: string
  canReadPods: boolean
  checkedAt: string
  checks: KubernetesPermissionCheck[]
  clusterScope?: KubernetesPermissionScope
  suggestions: {
    roleYaml?: string
    roleBindingYaml?: string
    clusterRoleYaml?: string
    clusterRoleBindingYaml?: string
  }
  failure?: KubernetesPermissionFailure
}

export type KubernetesPermissionTest = {
  workspaceId: string
  clusterId: string
  namespace: string
  report: KubernetesPermissionReport
  checkedAt: string
}

export type GitSource = {
  id: string
  workspaceId: string
  name: string
  repositoryUrl: string
  credentialId?: string
  shared?: boolean
  ownerWorkspaceName?: string
  createdAt: string
}

export type WorkspaceConnectionShare = {
  id: string
  kind: "cluster" | "git-source"
  resourceId: string
  resourceName: string
  repositoryUrl?: string
  ownerWorkspaceId: string
  ownerWorkspaceName: string
  targetWorkspaceId: string
  targetWorkspaceName: string
  credentialId?: string
  status: "pending" | "accepted" | "declined" | "revoked"
  createdAt: string
  acceptedAt?: string
}

export type RepositoryPRSettings = {
  commentMode?: "" | "summary" | "action-required" | "off"
  commentOnDrafts?: boolean
  pipelineStatusReporting?: boolean
  enabled: boolean
  provider?: string
  apiUrl?: string
  credentialId: string
  mode: "review-only" | "isolated" | "existing"
  allowNamespaceCreation?: boolean
  destinations: { clusterId: string; namespace: string; namespacePattern?: string }[]
  profile: { enabled: boolean; confirmShared: boolean; namespacePrefix?: string; hostSuffix?: string; maxActive: number; maxLifetimeHours: number; quotaCpu?: string; quotaMemory?: string; databaseStrategy?: string; approvalActors: Record<string, string> }
}

export type EnvironmentSettings = {
  enabled: boolean
  credentialId: string
  apiUrl?: string
}

export type ApplicationEnvironmentInfo = {
  reporting: boolean
  environment?: { name: string; tier: string; url?: string }
  declared?: boolean
  latestDeployment?: {
    environment: string
    status: "success" | "failed" | "running" | "canceled"
    gitlabDeploymentId?: number
    sha?: string
    error?: string
    reportedAt: string
  }
}

export type ApplicationHealthGateInfo = {
  enabled: boolean
  gate?: { timeoutSeconds: number; onFailure: "mark-failed" | "prepare-rollback" }
  latest?: {
    operationId: string
    revision?: string
    status: "pending" | "passed" | "failed"
    startedAt: string
    deadline: string
    finishedAt?: string
    message?: string
    rollbackPlanId?: string
  }
}

export type RepositoryConfiguration = {
  prSettings: RepositoryPRSettings
  prError: string
  id: string
  workspaceId: string
  sourceId: string
  revision: string
  enabled: boolean
  lastCheckedAt?: string
  lastCommit: string
  lastError: string
  createdAt: string
}

export type HelmChartSource = { repository: string; chart: string; version: string }

export type Application = {
  helmChart?: HelmChartSource | null
  publishingProfile?: {
    profileId: string
    name: string
    revision: number
    latestRevision: number
    updateAvailable: boolean
    enabled: boolean
    needsBuild: boolean
    adoptionPending?: boolean
  }
  labels?: Record<string, string>
  branchTest?: { mode: "existing" | "isolated"; revision: string; baseRevision: string; parentApplicationId?: string; previouslyPaused: boolean; startedAt: string }
  createNamespaces: boolean
  helmReleaseName?: string
  repositoryConfigurationId?: string
  configurationPath?: string
  configurationCommit?: string
  configurationMissing?: boolean
  id: string
  workspaceId: string
  name: string
  sourceId: string
  revision: string
  manifestPath: string
  renderer: "yaml" | "kustomize" | "helm"
  kustomizeHelmEnabled: boolean
  kustomizeNamespaceOverride: boolean
  helmValuesFiles: string[]
  helmValuesYaml: string
  applicationGroupId?: string
  targetManifestPath: string
  namespaceManifestPaths: Record<string, string>
  targetHelmValuesFiles: string[]
  targetHelmValuesYaml: string
  namespaceHelmValues: Record<string, { files: string[]; yaml: string }>
  clusterId: string
  clusterName?: string
  namespaces: NamespaceBinding[]
  syncPolicy: "manual" | "auto-safe" | "auto"
  pollSeconds: number
  retryPolicy: RetryPolicy
  retryAttemptCount: number
  retryNextAt?: string
  retryTerminalReason?: string
  retryLastErrorCode?: string
  lastCheckedAt?: string
  lastSyncedRevision?: string
  health: string
  healthCondition?: ApplicationHealthCondition
  statusIssues: { source: string; summary: string; observedAt: string; code?: string; action?: string; resource?: Identity; remediation?: string; causes?: { field?: string; reason: string; message: string }[] }[]
  decommissioning: boolean
  autoSyncPaused?: boolean
  /** The target cluster is paused: deployments wait, the application's own pause state is unchanged. */
  clusterSyncPaused?: boolean
  /** Set while a person has paused the application. Unlike autoSyncPaused, JustCD never sets it itself. */
  pausedAt?: string
  pausedByName?: string
  pauseReason?: string
  rollbackResumeAvailable?: boolean
  rollbackResumeRequiresRevision?: boolean
  approvalPolicyOverride?: ApprovalPolicyOverride
  /** Workspace members responsible for this application. */
  ownerIds?: string[]
  /** "repository" when justcd.yaml defines the owners. */
  ownersSource?: "manual" | "repository"
  /** justcd.yaml proposes owners that wait for a decision. */
  ownerProposalPending?: boolean
  repositoryApprovalPolicy?: { sync: RepositoryApprovalRule; deletion: RepositoryApprovalRule }
  createdAt: string
}

export type RepositoryApprovalRule = { requiredApprovals?: number; requiredOwnerApprovals?: number; ownersOnly?: boolean }

export type ApplicationOwner = { id: string; email: string; displayName: string; role: string }

export type ApplicationOwnership = {
  source: "manual" | "repository"
  owners: ApplicationOwner[]
  /** justcd.yaml references that matched no active workspace member. */
  unresolved: string[]
  canManage: boolean
  proposal: { owners: ApplicationOwner[]; userIds: string[]; configurationCommit: string; status: "pending" | "rejected"; createdAt: string } | null
}

export type ApplicationHealthStatus = "Healthy" | "Progressing" | "Degraded" | "Suspended" | "Missing" | "Unknown" | "Partial"
export type KubernetesCondition = { type: string; status: string; reason?: string; message?: string; lastTransitionTime?: string; observedGeneration?: number }
export type ContainerDetails = {
  name: string
  image: string
  init?: boolean
  ready?: boolean
  restartCount?: number
  /** running, waiting or terminated; only reported for pods. */
  state?: string
  reason?: string
}
export type ResourceHealthSummary = {
  containers?: ContainerDetails[]
  waitingReason?: string
  terminating?: boolean
  restartCount?: number
  readyContainers?: number
  totalContainers?: number
  lastReconciledGeneration?: number
  desiredInstances?: number
  currentInstances?: number
  generation?: number
  desiredReplicas?: number
  readyReplicas?: number
  updatedReplicas?: number
  availableReplicas?: number
  desiredScheduled?: number
  numberScheduled?: number
  updatedScheduled?: number
  numberReady?: number
  numberAvailable?: number
  numberMisscheduled?: number
  completions?: number
  active?: number
  succeeded?: number
  failed?: number
  suspended?: boolean
  failureReason?: string
  failureMessage?: string
  conditions?: KubernetesCondition[]
}
export type ResourceHealthAssessment = {
  identity: Identity
  status: ApplicationHealthStatus
  reason: string
  message: string
  phase?: string
  readiness?: string
}
export type ApplicationHealthCondition = {
  status: ApplicationHealthStatus
  reason: string
  message: string
  lastTransitionTime: string
  observedAt?: string
  resources: ResourceHealthAssessment[]
  warnings: string[]
}
export type ApplicationHealthTransition = {
  id: number
  status: ApplicationHealthStatus
  reason: string
  message: string
  resources: ResourceHealthAssessment[]
  changedAt: string
}

export type ApplicationGroup = {
  helmChart?: HelmChartSource | null
  id: string
  workspaceId: string
  name: string
  sourceId: string
  revision: string
  manifestPath: string
  renderer: "helm" | "kustomize"
  kustomizeHelmEnabled: boolean
  kustomizeNamespaceOverride: boolean
  helmValuesFiles: string[]
  helmValuesYaml: string
  syncPolicy: "manual" | "auto-safe" | "auto"
  pollSeconds: number
  createdAt: string
  updatedAt: string
}

export type ApplicationGroupResponse = {
  group: ApplicationGroup
  applications: Application[]
}

export type Identity = {
  clusterId?: string
  apiVersion: string
  kind: string
  namespace: string
  name: string
  clusterScoped?: boolean
}

export type OwnershipConflict = {
  identity: Identity
  uid: string
  resourceVersion: string
  liveFingerprint?: string
  reviewFingerprint?: string
  owner?: string
  ownerMissing?: boolean
  desiredFingerprint: string
  hasOwnerReferences: boolean
}

export type RecreationSelection = { identity: Identity; propagationPolicy: "Orphan" | "Foreground" | "Background" }
export type Change = {
  origin?: "git" | "drift" | "both" | "missing" | "new" | "removed"
  validationBlocked?: string
  recreationRequired?: boolean
  recreationBlocked?: string
  recreation?: { propagationPolicy: RecreationSelection["propagationPolicy"]; dependencies?: { kind: string; name: string; uid: string; owners: unknown }[] }
  kind: "create" | "update" | "delete"
  takeover?: boolean
  identity: Identity
  liveUid?: string
  liveResourceVersion?: string
  desiredFingerprint?: string
  liveFingerprint?: string
  before?: unknown
  after?: unknown
  changedPaths?: string[]
  ignoredPaths?: string[]
  ignoreReason?: string
}

export type FieldExclusion = { identity: Identity; path: string }
export type PlanSelection = { recreations?: RecreationSelection[]; keepNamespaces?: boolean; resources?: Identity[]; fields?: FieldExclusion[] }
export type IgnoreRule = {
  managedByGit?: boolean
  id: string
  applicationId: string
  identity: Identity
  path?: string
  reason: string
  createdBy: string
  createdAt: string
}

export type IgnoreSelector = {
  managedByGit?: boolean
  id: string
  apiVersion?: string
  kind?: string
  labelKey?: string
  labelValue?: string
  reason: string
  createdBy?: string
  createdAt?: string
}

export type ApprovalReason = { code: string; rule: string; description: string; resources: Identity[] }

export type GuardrailPolicy = {
  mode: "audit" | "warn" | "block"
  forbiddenNamespaces?: string[]
  disabledRules?: string[]
}
export type PolicyEvaluation = {
  configDigest: string
  mode: GuardrailPolicy["mode"]
  results: { resource: Identity; rule: string; evidence: string; remediation: string }[]
}

export type Plan = {
  namespaceCreations?: Identity[]
  policyEvaluation?: PolicyEvaluation
  approvalReasons?: ApprovalReason[]
  applicationId: string
  decommission?: boolean
  revision: string
  bindings: { clusterId: string; namespace: string; credentialRef: string; clusterScope?: boolean }[]
  changes: Change[]
  ignored?: Change[]
  selection?: PlanSelection
  ignoreRulesDigest?: string
  requiresApproval: boolean
  approvalKind?: "sync" | "deletion" | string
  requiredApprovals?: number
  approverRoles?: string[]
  approverUserIds?: string[]
  ownerApproval?: { approverIds?: string[]; required?: number; fallback?: boolean }
  rollback?: {
    kind: "successful_sync" | "pre_operation" | "git_revision"
    id?: string
    operationId?: string
    revision?: string
    createdAt?: string
    resourceCount?: number
    settings: { sourceId: string; revision: string; manifestPath: string; targetManifestPath?: string; namespaceManifestPaths?: Record<string, string>; renderer: string; kustomizeHelmEnabled: boolean; kustomizeNamespaceOverride: boolean; clusterId: string; namespaces: string[] }
  }
  digest: string
}

export type PlanApproval = {
  id: string
  actorId: string
  displayName: string
  email: string
  comment?: string
  role?: string
  eligible: boolean
  /** The approval counts as an application owner approval. */
  applicationOwner?: boolean
  expiresAt: string
  /** When the approval was recorded. */
  createdAt?: string
  /** Set once an apply has consumed the approval. */
  usedAt?: string
}

export type PlanApprovalSummary = {
  planId: string
  planDigest: string
  approvalKind: string
  requiredApprovals: number
  approvedApprovals: number
  approverRoles: string[]
  approverUserIds: string[]
  requiredOwnerApprovals?: number
  approvedOwnerApprovals?: number
  approvalsComplete?: boolean
  ownerApproverIds?: string[]
  /** Workspace owners stand in because the application has too few owners. */
  ownerApprovalFallback?: boolean
  currentUserApproved: boolean
  currentUserOwner?: boolean
  canApprove: boolean
  approvals: PlanApproval[]
}

export type PlanRecord = {
  partialExclusions?: Identity[]
  id: string
  plan: Plan
  trigger?: { sourceKey: string; provider: string; deliveryId: string; ref: string; reportedCommit: string }
  resources?: Identity[]
  createdBy: string
  createdAt: string
  expiresAt: string
  status: string
}

export type ManagedResource = { identity: Identity; uid: string; resourceVersion: string; adopted?: boolean }

export type RoutingHealth = {
  status: "healthy" | "progressing" | "degraded" | "unknown"
  reason: string; label: string; message: string; readyPods: number; totalPods: number
  available?: boolean
  backends?: { serviceName: string; namespace: string; port?: string; status: RoutingHealth["status"]; reason: string; message: string; readyPods: number; totalPods: number }[]
}
export type TopologyNode = {
  routingHealth?: RoutingHealth
  urls?: string[]
  tracked?: boolean
  health?: ResourceHealthAssessment
  id: string
  identity: Identity
  source: "desired" | "managed" | "kubernetes" | "sample" | "reference"
  uid?: string
  resourceVersion?: string
  phase?: string
  readiness?: string
  healthSummary?: ResourceHealthSummary
  observedAt?: string
}

export type TopologyEdge = { from: string; to: string; relation: string }
export type ResourceTopology = { planId?: string; nodes: TopologyNode[]; edges: TopologyEdge[]; warnings: string[] }

export type Operation = {
 waitingReasons?: string[]
 nextAllowedAt?: string
 scheduleOverrideReason?: string
 scheduleOverrideActorId?: string
 scheduleDeferred?: boolean
  id: string
  applicationId: string
  planId?: string
  actorId?: string
  /** The actor's name, also for people outside the workspace. */
  actorName?: string
  type?: "sync" | "rollback" | "resource_action"
  rollbackCheckpointId?: string
  status: string
  message: string
  progress?: {
    phase?: string
    total: number
    completed: Identity[]
    current?: Identity
    cancelRequested?: boolean
    resources?: {
      identity: Identity
      action: string
      status: "queued" | "running" | "retrying" | "succeeded" | "failed" | "skipped"
      propagationPolicy?: "Orphan" | "Foreground" | "Background"
      mutationApplied?: boolean
      reasonCode?: string
      changedPaths?: string[]
      stage?: string
      attemptCount: number
      startedAt?: string
      finishedAt?: string
      message?: string
      /** Kubernetes' own reason for rejecting the resource, already stripped of submitted values. */
      failureDetail?: string
    }[]
  }
  attemptCount: number
  errorCode?: string
  nextRetryAt?: string
  terminalReason?: string
  startedAt: string
  finishedAt?: string
}

export type RetryPolicy = {
  enabled: boolean
  maxAttempts: number
  initialDelaySeconds: number
  maxDelaySeconds: number
  jitterPercent: number
}

export type RollbackTarget = {
  id: string
  kind: "successful_sync" | "pre_operation"
  operationId?: string
  revision?: string
  resourceCount: number
  createdAt: string
}

export type OIDCProvider = {
  id: string
  name: string
  issuer?: string
  clientId?: string
  redirectUrl?: string
  groupsClaim?: string
  enabled?: boolean
}

/** A group or role claim value that grants a workspace role at sign-in. */
export type OIDCGroupRole = {
  group: string
  workspaceId: string
  workspaceName: string
  role: "viewer" | "deployer" | "owner"
}

export type ListResponse<T> = { items: T[] }
export type BackgroundTask<T = unknown> = {
  id: string
  applicationId: string
  kind: "plan" | "approval" | "adopt"
  status: "queued" | "running" | "succeeded" | "failed"
  result?: T
  httpStatus?: number
  createdAt: string
  startedAt?: string
  finishedAt?: string
}

export type DeploymentWindow = {
  timeZone: string
  days: number[]
  start: string
  end: string
}
export type DeploymentFreeze = {
  reason: string
  start?: string
  end?: string
  schedule?: DeploymentWindow
}
export type DeploymentPolicy = {
  windows: DeploymentWindow[]
  freezes: DeploymentFreeze[]
}
export type DeploymentSchedule = {
  policy: DeploymentPolicy
  managedByGit: boolean
  decision: { allowed: boolean; reasons: string[]; nextAllowedAt?: string }
}

export type TriageSeverity = "critical" | "high" | "medium" | "low"
export type TriageItem = {
  applicationId: string
  applicationName: string
  severity: TriageSeverity
  category: string
  headline: string
  detail?: string
  impact: string
  action: string
  actionTab: string
  facts?: string[]
  evidenceIds?: string[]
}
export type Triage = {
  state: "idle" | "running" | "ready" | "error"
  stage?: string
  source: "ai" | "rules"
  stale: boolean
  available: boolean
  autoTriage: boolean
  trigger?: string
  model?: string
  generatedAt?: string
  summary?: string
  items: TriageItem[]
  limitations: string[]
  attentionCount: number
  error?: string
}

export type PlanRisk = { level: "high" | "medium" | "low"; title: string; detail: string; resource?: string }
export type PlanReview = {
  planId: string
  level: "high" | "medium" | "low"
  risks: PlanRisk[]
  counts: { create: number; update: number; delete: number }
  images: string[]
  source: "ai" | "rules"
  stale: boolean
  available: boolean
  summary?: string
  concerns: { level: "high" | "medium" | "low"; title: string; detail: string }[]
  checks: string[]
  limitations: string[]
  model?: string
  generatedAt?: string
}

export type ConflictGroup = {
  key: string
  category: "orphaned" | "other_application" | "controller_child" | "unmanaged"
  title: string
  owner?: string
  recommendation: "adopt" | "leave" | "exclude" | "investigate"
  safe: boolean
  reason: string
  impact: string
  count: number
  matching: number
  kinds: Record<string, number>
  identities: Identity[]
  source: "rules" | "ai"
}
export type ConflictGuidance = {
  applicationId: string
  source: "rules" | "ai"
  available: boolean
  summary?: string
  groups: ConflictGroup[]
  model?: string
  generatedAt?: string
}

export type DigestStats = {
  period: "day" | "week"
  since: string
  until: string
  operations: number
  succeeded: number
  failed: number
  rollbacks: number
  applications: { applicationId: string; name: string; succeeded: number; failed: number; rollbacks: number; lastMessage?: string }[]
  attention: TriageItem[]
  waiting: { applicationId: string; name: string; planId: string; changes: number; expiresAt: string }[]
}
export type Digest = {
  period: "day" | "week"
  stats: DigestStats
  source: "ai" | "rules"
  stale: boolean
  available: boolean
  summary?: string
  items: { section: "deployed" | "failed" | "attention" | "waiting"; title: string; detail: string; applicationId?: string; applicationName?: string; evidenceIds?: string[] }[]
  limitations: string[]
  model?: string
  generatedAt?: string
}

/** One finished sync or rollback run in the rollout history (`/applications/{id}/deployments`). */
/** One resource's result in a sync or rollback run. */
export type ResourceResult = NonNullable<NonNullable<Operation["progress"]>["resources"]>[number]
/** What one rollout-history entry deployed; diffs come from its plan. */
export type DeploymentDetail = {
  changes: { kind: "create" | "update" | "delete"; identity: Identity; changedPaths?: string[]; takeover?: boolean }[]
  resources: ResourceResult[]
}

/** Whether a successful run landed: the application became healthy afterwards. */
export type RolloutVerification = {
  status: "healthy" | "unhealthy" | "progressing" | "verifying" | "superseded" | "unknown"
  /** "gate" for a declared health gate, "observed" for the recorded health history. */
  source: "gate" | "observed"
  reason?: string
  message?: string
  at?: string
  resources?: ResourceHealthAssessment[]
}

export type Deployment = {
  operationId: string
  planId?: string
  type: "sync" | "rollback"
  status: "succeeded" | "failed" | "cancelled"
  message: string
  actorId?: string
  /** Display name or email, also for actors outside the workspace. */
  actorName?: string
  revision?: string
  startedAt: string
  finishedAt?: string
  errorCode?: string
  creates: number
  updates: number
  deletes: number
  resourceCount: number
  /** Restores the state this run produced (successful runs). */
  rollbackTargetId?: string
  /** Restores the state before this run (failed runs with a checkpoint). */
  checkpointId?: string
  rollbackRevision?: string
  trigger?: { provider: string; ref: string; reportedCommit: string }
  failedResources: number
  verification?: RolloutVerification
}

/** Result of `POST /applications/{id}/resource-sync`. */
export type ResourceSyncResult = { status: "queued" | "review_required" | "up_to_date"; operation?: Operation; plan?: PlanRecord }

/** One live Kubernetes event about a resource or something it created. */
export type ResourceEvent = {
  type: "Normal" | "Warning" | string
  reason: string
  message: string
  count: number
  firstSeen?: string
  lastSeen?: string
  source?: string
  object: Identity
}
export type ResourceEvents = { events: ResourceEvent[]; truncated?: boolean }
