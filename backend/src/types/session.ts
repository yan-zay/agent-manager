/**
 * 多模型协作平台 - 会话类型定义
 */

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
  verificationResults?: VerificationResult[]
  /** 使用的测试命令（便于复现） */
  testCommand?: string
  /** 执行失败时的错误/日志（独立于 stdout 的 stderr） */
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
  decidedAt?: Date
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
  provider: 'claude-code' | 'codex' | 'codewhale'
  /** 是否继承全局 Settings；默认 true */
  inheritGlobal?: boolean
  /** CLI 路径（覆盖全局配置） */
  cliPath?: string
  /** 模型名称（覆盖全局配置） */
  model?: string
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
  autoExecute: boolean
  ultracode: boolean
  workflow: boolean
  projectName?: string
  projectPath?: string
  branch?: string
  /** 执行前的基准 commit（用于回滚和 diff 计算） */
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
  autoExecute?: boolean
  ultracode?: boolean
  workflow?: boolean
  projectName?: string
  projectPath?: string
  branch?: string
}

/** 添加消息请求 */
export interface AddMessageRequest {
  role: AgentRole
  type: MessageType
  content: string
  metadata?: ChatMessage['metadata']
}
