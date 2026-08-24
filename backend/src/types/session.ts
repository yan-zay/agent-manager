/**
 * 多模型协作平台 - 会话类型定义
 */

import type { WorkspaceSnapshotManifest } from '../services/workspace-snapshot-service.js'

// ============================================================
// 基础类型
// ============================================================

/** Agent 角色 */
export type AgentRole = 'A' | 'B' | 'C' | 'human' | 'system'

/** 任务状态 */
export type TaskStatus =
  | 'planning' // 方案生成中
  | 'plan_ready' // 方案待确认
  | 'approved' // 方案已批准，待执行
  | 'executing' // 执行阶段
  | 'reviewing' // 审查阶段
  | 'awaiting_acceptance' // AI 已收敛，等待人工最终验收
  | 'completed' // 人工验收通过，完成
  | 'failed' // 执行失败
  | 'cancelled' // 取消

/** 消息类型 */
export type MessageType =
  | 'thinking' // 思考过程
  | 'plan' // 方案
  | 'review' // 审查意见
  | 'decision' // 决策
  | 'action' // 操作
  | 'system' // 系统消息

// ============================================================
// 消息结构
// ============================================================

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
    /** Security-sensitive actions are trusted only when issued by this control plane. */
    provenance?: 'local-control' | 'imported-history'
    originalRole?: AgentRole
    originalAction?: string
    originalType?: MessageType
  }
  timestamp: Date
}

// ============================================================
// 核心数据结构
// ============================================================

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
export interface VerificationResult {
  name: string
  passed: boolean
  output: string
  duration: number
  required: boolean
  command?: string
  /** 本次验证所对应的不可变工作区快照。 */
  workspaceSnapshotId?: string
  /** 无命令时是否由人工显式 waiver 覆盖。 */
  waived?: boolean
  /** Binds waiver evidence to the exact locally persisted authorization. */
  waiverId?: string
  waiverSha256?: string
  waiverAuditRequestId?: string
  /** Verification execution outcome before baseline comparison. */
  failureKind?: VerificationFailureKind
  /** Deterministic comparison against the exact base-commit profile run. */
  classification?: VerificationClassification
  profileSha256?: string
  profileVersion?: string
  commandSha256?: string
  outputSha256?: string
  resultSha256?: string
  baseCommit?: string
  executionVersion?: number
  baseline?: VerificationBaselineEvidence
  /** Hash of the complete current/baseline comparison evidence for offline recomputation. */
  comparisonSha256?: string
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

export interface ExecutionVersion {
  version: number
  /** 产生该版本的运行实例 */
  runId?: string
  diff: string
  tests: string
  changedFiles?: string
  untrackedFiles?: string[]
  baseCommit?: string
  headCommit?: string
  /** diff、验证和 reviewer 共同引用的稳定工作区快照。 */
  workspaceSnapshotId?: string
  /** 可在导出包中离线复算 workspaceSnapshotId 的完整、规范化 manifest。 */
  workspaceSnapshotManifest?: WorkspaceSnapshotManifest
  verificationResults?: VerificationResult[]
  /** 控制面路径策略门禁发现的违规文件。 */
  pathPolicyViolations?: string[]
  /** 使用的测试命令（便于复现） */
  testCommand?: string
  /** 执行失败时的错误/日志（独立于 stdout 的 stderr） */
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
  observedAt: Date | string
}

export interface IssueDecisionEvidence {
  decision: 'adopted' | 'rejected' | 'deferred'
  actor: 'human' | 'control-plane'
  runId?: string
  snapshotId?: string
  executionVersion?: number
  comment?: string
  decidedAt: Date | string
}

export interface IssueResolutionEvidence {
  runId?: string
  snapshotId?: string
  executionVersion?: number
  verificationNames?: string[]
  reviewerRoles?: AgentRole[]
  resolvedAt: Date | string
}

export interface CodeIssue {
  id?: string
  source?: 'review' | 'verification'
  /** 跨 reviewer、run 和 snapshot 稳定关联同一根因。 */
  fingerprint?: string
  /** Reviewer 输出的简短根因标识；用于跨 B/C 和跨行号变化稳定归并。 */
  rootCause?: string
  status?: IssueLifecycleStatus
  /** 每次观察到此根因的 reviewer/verification 来源，合并时不丢失。 */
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
  decidedAt?: Date | string
  decisionEvidence?: IssueDecisionEvidence
  /** 只有后续执行版本上的验证或 reviewer 复核才能生成解决证据。 */
  resolutionEvidence?: IssueResolutionEvidence
}

/** 代码审查 */
export interface CodeReview {
  id: string
  runId?: string
  /** reviewer 被要求审查的工作区快照。 */
  workspaceSnapshotId?: string
  /** reviewer prompt 中最后一条执行指导消息；用于阻止指导更新后的旧审查收敛。 */
  guidanceSnapshotId?: string
  agent: AgentRole
  version: number
  issues: CodeIssue[]
  suggestions: string[]
  overallAssessment: string
  timestamp: Date
  /** 快照或指导变更后，该审查只保留审计价值，不得参与生命周期/收敛。 */
  invalidatedAt?: Date | string
  invalidatedReason?: string
}

/** 任务级代码变更路径门禁；deny 优先于 allow。空 allow 表示允许仓库内所有路径。 */
export interface TaskPathPolicy {
  allow: string[]
  deny: string[]
}

/** 无可用验证命令时由用户显式批准、限 profile 且有期限的最小豁免。 */
export interface VerificationWaiver {
  id: string
  reason: string
  approvedBy: 'human'
  actor: { type: 'human'; label: string }
  approvedAt: Date
  expiresAt: Date
  scope: { kind: 'verification-coverage'; profileSha256: string }
  auditRequestId: string
}

// ============================================================
// 会话结构
// ============================================================

/** Agent 配置（任务级别，可覆盖全局默认） */
export interface TaskAgentConfig {
  /** Agent 角色 */
  role: AgentRole
  /** Agent 名称 */
  name: string
  /** Agent 类型 */
  /** Provider id must resolve through the compiled provider registry. */
  provider: string
  /** 是否继承全局 Settings；默认 true */
  inheritGlobal?: boolean
  /** CLI 路径（覆盖全局配置） */
  cliPath?: string
  /** 模型名称（覆盖全局配置） */
  model?: string
  /** 推理强度（覆盖全局配置） */
  reasoningEffort?: string
  /** 服务等级（覆盖全局配置） */
  serviceTier?: string
  /** 是否启用（false 则跳过该角色） */
  enabled: boolean
}

/** Token 消耗统计 */
export interface TokenUsage {
  /** Agent 角色 */
  agent: AgentRole
  /** 输入 Token 数 */
  inputTokens: number
  /** 输出 Token 数 */
  outputTokens: number
  /** 总 Token 数 */
  totalTokens: number
  /** 预估费用 (USD) */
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
   * 无人值守执行：跳过方案人工批准，并持续执行开发、审查和修复，
   * 直到等待人工最终验收、失败或取消。为兼容既有 API/数据库保留 autoExecute 名称。
   */
  autoExecute: boolean
  ultracode: boolean
  workflow: boolean
  projectName?: string
  projectPath?: string
  branch?: string
  /** 执行前的基准 commit（用于回滚和 diff 计算） */
  baseCommit?: string
  workspaceMode: 'strict_branch' | 'worktree'
  /** worktree 模式下的原始仓库；projectPath 指向隔离工作区。 */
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
  agentConfig: TaskAgentConfig[]
  /** Token 消耗统计 */
  tokenUsage: TokenUsage[]

  /** 对话消息列表 */
  messages: ChatMessage[]

  /** 方案版本历史 */
  planVersions: PlanVersion[]

  /** 最终方案 */
  finalPlan: FinalPlan | null

  /** 人工确认 */
  humanApproval: HumanApproval | null

  /** 执行版本历史 */
  executionVersions: ExecutionVersion[]

  /** 代码审查 */
  codeReviews: CodeReview[]
}

// ============================================================
// 创建/更新请求
// ============================================================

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
  /** API 只接受用户提供的理由；批准人和时间由控制面生成。 */
  verificationWaiver?: { reason: string; expiresAt: string }
  workspaceMode?: 'strict_branch' | 'worktree'
  /** Composite-task prerequisites, committed in the same transaction as task creation. */
  dependencyTaskIds?: string[]
}

/** 添加消息请求 */
export interface AddMessageRequest {
  role: AgentRole
  type: MessageType
  content: string
  metadata?: ChatMessage['metadata']
}
