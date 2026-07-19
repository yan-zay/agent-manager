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
  headCommit?: string
  verificationResults?: Array<{
    name: string
    command?: string
    passed: boolean
    output: string
    duration: number
    required: boolean
  }>
  /** 使用的测试命令 */
  testCommand?: string
  /** 执行失败时的错误日志 */
  failureLog?: string
  report: string
  author: 'A'
  timestamp: Date
}

/** 代码问题 */
export interface CodeIssue {
  id?: string
  source?: 'review' | 'verification'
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
  decidedAt?: string
}

/** 代码审查 */
export interface CodeReview {
  id: string
  runId?: string
  agent: AgentRole
  version: number
  issues: CodeIssue[]
  suggestions: string[]
  overallAssessment: string
  timestamp: Date
}

/** Agent 配置（任务级别，可覆盖全局默认） */
export interface AgentConfig {
  role: AgentRole
  name: string
  provider: 'claude-code' | 'codex' | 'codewhale'
  /** 默认继承全局 Settings */
  inheritGlobal?: boolean
  /** CLI 路径（覆盖全局配置） */
  cliPath?: string
  /** 模型名称（覆盖全局配置） */
  model?: string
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
  autoExecute: boolean
  ultracode: boolean
  workflow: boolean
  projectName?: string
  projectPath?: string
  branch?: string
  baseCommit?: string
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
}

/** 创建任务请求 */
export interface CreateTaskRequest {
  name: string
  description?: string
  requirement: string
  autoExecute?: boolean
  ultracode?: boolean
  workflow?: boolean
  projectName?: string
  projectPath?: string
  branch?: string
}
