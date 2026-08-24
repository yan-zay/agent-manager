/**
 * 任务相关类型定义
 */

/** Agent 角色 */
export type AgentRole = 'A' | 'B' | 'C' | 'human' | 'system'

/** 任务状态 */
export type TaskStatus =
  | 'planning'
  | 'plan_ready'
  | 'approved'
  | 'executing'
  | 'reviewing'
  | 'awaiting_acceptance'
  | 'completed'
  | 'failed'
  | 'cancelled'

/** 复合任务的上游依赖摘要。任务 ID 始终保留为 BIGINT 字符串。 */
export interface TaskDependencyReference {
  taskId: string
  name: string
  status: TaskStatus
  projectName?: string
  projectPath?: string
  createdAt: string | Date
  updatedAt: string | Date
}

/** 控制面计算的依赖准入状态；只有 completed 上游才计为满足。 */
export interface TaskDependencyState {
  taskId: string
  ready: boolean
  dependencyCount: number
  completedCount: number
  blockedReason: 'dependency_not_completed' | null
  dependencies: TaskDependencyReference[]
  blockedBy: TaskDependencyReference[]
}

/** 新建任务依赖选择器使用的轻量候选项。 */
export interface TaskDependencyCandidate {
  id: string
  name: string
  status: TaskStatus
  projectName?: string
  projectPath?: string
}

/** 消息类型 */
export type MessageType = 'thinking' | 'plan' | 'review' | 'decision' | 'action' | 'system'

/** 对话消息 */
export interface ChatMessage {
  id: string
  role: AgentRole
  type: MessageType
  content: string
  metadata?: {
    planVersion?: number
    adopted?: string[]
    rejected?: string[]
    action?: string
    provenance?: 'local-control' | 'imported-history'
    originalRole?: AgentRole
    originalAction?: string
    originalType?: MessageType
  }
  timestamp: Date
}

/** 方案版本 */
export interface PlanVersion {
  version: number
  content: string
  author: 'A'
  timestamp: Date
}

/** 最终方案 */
export interface FinalPlan {
  content: string
  adoptedSuggestions: string[]
  rejectedSuggestions: string[]
}

/** 人工确认 */
export interface HumanApproval {
  approved: boolean
  feedback?: string
  timestamp: Date
}

/** 执行版本 */
export interface ExecutionVersion {
  version: number
  runId?: string
  diff: string
  tests: string
  /** 变更文件列表 */
  changedFiles?: string
  untrackedFiles?: string[]
  baseCommit?: string
  workspaceMode?: 'strict_branch' | 'worktree'
  sourceProjectPath?: string
  worktreePath?: string
  headCommit?: string
  /** diff、验证和 reviewer 共同引用的稳定工作区快照。 */
  workspaceSnapshotId?: string
  verificationResults?: Array<{
    name: string
    command?: string
    passed: boolean
    output: string
    duration: number
    required: boolean
    workspaceSnapshotId?: string
    waived?: boolean
    waiverId?: string
    waiverSha256?: string
    waiverAuditRequestId?: string
    failureKind?: VerificationFailureKind
    classification?: VerificationClassification
    profileSha256?: string
    profileVersion?: string
    commandSha256?: string
    outputSha256?: string
    resultSha256?: string
    baseCommit?: string
    executionVersion?: number
    baseline?: VerificationBaselineEvidence
    comparisonSha256?: string
  }>
  pathPolicyViolations?: string[]
  /** 使用的测试命令 */
  testCommand?: string
  /** 执行失败时的错误日志 */
  failureLog?: string
  report: string
  author: 'A'
  timestamp: Date
}

/** 代码问题 */
export type IssueLifecycleStatus = 'open' | 'resolved' | 'reopened' | 'waived'

export interface IssueSourceEvidence {
  source: 'review' | 'verification'
  agent: AgentRole
  runId?: string
  snapshotId?: string
  executionVersion?: number
  verificationName?: string
  observedAt: string | Date
}

export interface CodeIssue {
  id?: string
  source?: 'review' | 'verification'
  fingerprint?: string
  rootCause?: string
  status?: IssueLifecycleStatus
  sources?: IssueSourceEvidence[]
  severity: 'critical' | 'major' | 'minor' | 'info'
  file?: string
  line?: number
  description: string
  suggestion?: string
  /** 人工决策 */
  decision?: 'adopted' | 'rejected' | 'deferred'
  /** 决策说明 */
  comment?: string
  /** 决策时间 */
  decidedAt?: string | Date
  decisionEvidence?: {
    decision: 'adopted' | 'rejected' | 'deferred'
    actor: 'human' | 'control-plane'
    runId?: string
    snapshotId?: string
    executionVersion?: number
    comment?: string
    decidedAt: string | Date
  }
  resolutionEvidence?: {
    runId?: string
    snapshotId?: string
    executionVersion?: number
    verificationNames?: string[]
    reviewerRoles?: AgentRole[]
    resolvedAt: string | Date
  }
}

/** 代码审查 */
export interface CodeReview {
  id: string
  runId?: string
  workspaceSnapshotId?: string
  agent: AgentRole
  version: number
  issues: CodeIssue[]
  suggestions: string[]
  overallAssessment: string
  timestamp: Date
  invalidatedAt?: string | Date
  invalidatedReason?: string
}

export interface TaskPathPolicy {
  allow: string[]
  deny: string[]
}

export interface VerificationWaiver {
  id: string
  reason: string
  approvedBy: 'human'
  actor: { type: 'human'; label: string }
  approvedAt: string | Date
  expiresAt: string | Date
  scope: { kind: 'verification-coverage'; profileSha256: string }
  auditRequestId: string
}

export type VerificationFailureKind =
  | 'process_exit'
  | 'aborted'
  | 'total_timeout'
  | 'no_progress_timeout'
  | 'output_limit'
  | 'resource_blocked'
  | 'invalid_command'
  | 'profile_error'
  | 'coverage_missing'
  | 'workspace_mutation'

export type VerificationClassification =
  | 'passed'
  | 'new_failure'
  | 'historical_failure'
  | 'interactive_blocked'
  | 'environment_blocked'
  | 'waived'

export interface VerificationBaselineEvidence {
  profileSha256: string
  profileVersion: string
  commandSha256: string
  baseCommit: string
  workspaceSnapshotId: string
  passed: boolean
  failureKind?: VerificationFailureKind
  outputSha256: string
  resultSha256: string
}

export interface VerificationBaselineRecord {
  taskId: string
  runId: string
  projectPath: string
  baseCommit: string
  workspaceSnapshotId: string
  profile: {
    source: 'stored' | 'auto-detected'
    name: string
    version: string
    profileSha256: string
    commands: VerificationCommand[]
  }
  results: NonNullable<ExecutionVersion['verificationResults']>
  evidenceSha256: string
  createdAt?: string | Date
}

export interface VerificationCommand {
  name: string
  command: string
  required: boolean
  timeout: number
}

export interface VerificationProfile {
  projectPath: string
  name: string
  commands: VerificationCommand[]
}

/** 一次持久化任务运行（方案或执行）。 */
export interface TaskRunRecord {
  id: string
  taskId: string
  runType: 'plan' | 'execute' | string
  status: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled' | string
  agentRole: string
  result?: {
    iterations?: number
    converged?: boolean
    paused?: boolean
    reason?: string
    [key: string]: unknown
  } | null
  errorMessage?: string | null
  startedAt: string | Date
  completedAt?: string | Date | null
}

/** 单次真实 Agent CLI 调用的监控记录。 */
export interface AgentInvocationRecord {
  id: string
  runId?: string
  agentRole: 'A' | 'B' | 'C'
  sourceRoles: AgentRole[]
  phase: string
  iteration: number
  provider: string
  model?: string
  readOnly: boolean
  status: 'running' | 'completed' | 'failed' | 'rejected' | 'cancelled' | string
  inputChars: number
  outputChars: number
  inputTokens: number
  outputTokens: number
  rawOutputBytes?: number
  peakProcessRssBytes?: number
  duration: number
  errorMessage?: string
  startedAt: string | Date
  completedAt?: string | Date
}

/** 任务运行与真实 Agent 调用聚合监控。 */
export interface TaskMonitoring {
  summary: {
    planIterations: number
    executionIterations: number
    totalIterations: number
    totalInvocations: number
    completedInvocations: number
    failedInvocations: number
    inputChars: number
    outputChars: number
    inputBytes: number
    outputBytes: number
    inputTokens: number
    outputTokens: number
    duration: number
  }
  roles: Array<{
    role: 'A' | 'B' | 'C'
    invocations: number
    failures: number
    inputChars: number
    outputChars: number
    inputTokens: number
    outputTokens: number
    duration: number
  }>
  rounds: Array<{
    runId?: string
    runType: 'plan' | 'execute' | 'other'
    runStatus?: string
    iteration: number
    invocations: AgentInvocationRecord[]
  }>
  invocations: AgentInvocationRecord[]
  reviewEfficiency?: {
    reviewerOnlyRetry: {
      attempts: number
      failedAttempts: number
      avoidedAInvocations: number
      aInvocationsDuringRetry: number
      invariantSatisfied: boolean
    }
    verificationReuse: {
      observations: number
      duplicateExecutionsOnSameSnapshot: number
      invariantSatisfied: boolean
    }
    issueDecisions: {
      uniqueIssues: number
      decisionEligibleObservations: number
      humanDecisions: number
      duplicateDecisionsAvoided: number
      avoidanceRate: number
    }
    adoptedIssueEvidence: {
      adopted: number
      withResolutionEvidence: number
      coverageRate: number
      invariantSatisfied: boolean
    }
  }
  resourceBudget?: {
    limits: {
      tokens: number
      estimatedCostUsd: number
      wallClockMs: number
      artifactBytes: number
      outputBytes: number
      processRssBytes: number
    }
    usage: {
      tokens: number
      estimatedCostUsd: number
      wallClockMs: number
      artifactBytes: number
      outputBytes: number
      peakProcessRssBytes: number
    }
    costBasis: 'estimated_from_provider_reported_tokens'
    blocked?: { dimension: string; reason: string; at?: string | Date }
    startedAt: string | Date
  } | null
}

/** Agent 配置（任务级别，可覆盖全局默认） */
export interface AgentConfig {
  role: AgentRole
  name: string
  /** Provider id from the control plane's compiled Agent Harness registry. */
  provider: string
  /** 默认继承全局 Settings */
  inheritGlobal?: boolean
  /** CLI 路径（覆盖全局配置） */
  cliPath?: string
  /** 模型名称（覆盖全局配置） */
  model?: string
  /** Codex 推理强度（覆盖全局配置） */
  reasoningEffort?: string
  /** Codex 服务等级（覆盖全局配置） */
  serviceTier?: string
  enabled: boolean
}

/** Token 消耗统计 */
export interface TokenUsage {
  agent: AgentRole
  inputTokens: number
  outputTokens: number
  totalTokens: number
  estimatedCost: number
}

/** 任务会话 */
export interface TaskSession {
  id: string
  name: string
  description?: string
  requirement: string
  status: TaskStatus
  /**
   * 无人值守执行：跳过方案人工批准，并持续执行到待人工验收、失败或取消。
   * 为兼容既有 API/数据库保留 autoExecute 名称。
   */
  autoExecute: boolean
  ultracode: boolean
  workflow: boolean
  projectName?: string
  projectPath?: string
  branch?: string
  baseCommit?: string
  workspaceMode?: 'strict_branch' | 'worktree'
  sourceProjectPath?: string
  worktreePath?: string
  pathPolicy: TaskPathPolicy
  verificationWaiver: VerificationWaiver | null
  createdAt: Date
  updatedAt: Date
  /** 当前循环轮次 */
  currentIteration: number
  /** 当前执行的 Agent */
  currentAgent: string | null
  /** 是否正在执行 */
  isExecuting: boolean
  /** Agent 配置 */
  agentConfig: AgentConfig[]
  /** Token 消耗统计 */
  tokenUsage: TokenUsage[]
  messages: ChatMessage[]
  planVersions: PlanVersion[]
  finalPlan: FinalPlan | null
  humanApproval: HumanApproval | null
  executionVersions: ExecutionVersion[]
  codeReviews: CodeReview[]
  /** 详情接口提供的权威复合任务依赖投影。 */
  dependencyState?: TaskDependencyState
  /** 分页摘要只提供计数，不替代详情依赖投影。 */
  _summary?: {
    messageCount: number
    planCount: number
    reviewCount: number
    hasFinalPlan: boolean
    dependencyCount: number
    blockedDependencyCount: number
    dependencyReady: boolean
    dependencyBlockedReason: 'dependency_not_completed' | null
  }
}

/** 创建任务请求 */
export interface CreateTaskRequest {
  name: string
  description?: string
  requirement: string
  /** 开启无人值守执行（高风险，默认 false）。 */
  autoExecute?: boolean
  /** 仅在开启无人值守执行时由用户二次确认；后端要求值必须为 true。 */
  directExecutionRiskAccepted?: boolean
  ultracode?: boolean
  workflow?: boolean
  projectName?: string
  projectPath?: string
  branch?: string
  pathPolicy?: TaskPathPolicy
  verificationWaiver?: { reason: string; expiresAt: string }
  workspaceMode?: 'strict_branch' | 'worktree'
  riskContext?: {
    expectedPaths: string[]
    expectedChangedFiles: number
    expectedChangedBytes: number
  }
  templateId?: string
  formStartedAt?: string
  /** 与任务创建及无人值守授权在同一事务落库；不得使用 number 传 BIGINT。 */
  dependencyTaskIds?: string[]
}

export interface TaskTemplateRecord {
  id: string
  name: string
  description?: string
  template: Partial<CreateTaskRequest> & {
    requirement: string
    workspaceMode?: 'strict_branch' | 'worktree'
  }
  version: number
  enabled: boolean
  builtIn: boolean
}

export interface RiskPolicyDecision {
  policyVersion: number
  policySha256: string
  inputSha256: string
  riskLevel: 'low' | 'medium' | 'high'
  requestedDirectExecution: boolean
  directExecutionAllowed: boolean
  reasons: string[]
}

/** 风险预览请求。服务端会补充当前 Verification Profile、策略和硬预算后重新计算。 */
export interface RiskAssessmentRequest {
  projectPath: string
  pathPolicy: TaskPathPolicy
  riskContext: {
    expectedPaths: string[]
    expectedChangedFiles: number
    expectedChangedBytes: number
  }
  hasVerificationWaiver: boolean
  requestedDirectExecution: boolean
}
