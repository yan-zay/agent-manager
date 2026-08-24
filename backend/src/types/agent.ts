/**
 * Agent 适配器类型定义
 *
 * 统一的 Agent 调用接口，支持 Claude Code、Codex、CodeWhale
 */

import { AgentRole } from './session.js'

// ============================================================
// Agent 配置
// ============================================================

/** Agent 配置 */
export interface AgentConfig {
  role: AgentRole
  name: string
  enabled: boolean
  /** Provider id must resolve through the compiled provider registry. */
  provider: string
  /** CLI 路径或 API 地址 */
  endpoint: string
  /** 模型名称（可选） */
  model?: string
  /** 推理强度（Codex 的 model_reasoning_effort） */
  reasoningEffort?: string
  /** 服务等级（Codex 的 service_tier） */
  serviceTier?: string
  /** 最大轮次 */
  maxTurns?: number
  /** 超时时间（毫秒） */
  timeout?: number
}

/** Provider-specific runtime controls passed from global/task configuration. */
export interface AgentRuntimeConfig {
  reasoningEffort?: string
  serviceTier?: string
}

/** Agent 执行选项 */
export interface AgentExecuteOptions {
  /** 会话 ID（用于会话管理） */
  sessionId?: string
  /** 任务 ID（用于按任务取消子进程） */
  taskId?: string
  /** 输出格式 */
  outputFormat?: 'text' | 'json'
  /** 最大轮次 */
  maxTurns?: number
  /** 超时时间（毫秒） */
  timeout?: number
  /** 连续没有 stdout/stderr 进展时的独立超时（毫秒） */
  noProgressTimeout?: number
  /** 任务/服务取消信号；取消也必须中断 retry backoff */
  signal?: AbortSignal
  /** 工作目录 */
  workingDirectory?: string
  /** 审查/探测模式：禁止 Agent 修改工作区 */
  readOnly?: boolean
  /** 调用是否可安全原样重试；默认仅只读调用可重试 */
  retrySafe?: boolean
  /** Invocation span metadata used by the per-task monitoring module. */
  invocation?: {
    phase: string
    iteration?: number
    runId?: string
    /** HTTP request correlation; inherited automatically when omitted. */
    requestId?: string
    sourceRoles?: AgentRole[]
  }
  /** Internal correlation assigned after the durable invocation row is created. */
  runtimeCorrelation?: {
    invocationId?: string
  }
  /** Control-plane populated hard limits for one CLI attempt; callers must not supply these. */
  resourceBudget?: {
    maxOutputBytes: number
    maxProcessRssBytes: number
    rssPollIntervalMs: number
  }
}

// ============================================================
// Agent 执行结果
// ============================================================

/** Agent 执行结果 */
export interface AgentResult {
  /** 是否成功 */
  success: boolean
  /** 输出内容 */
  content: string
  /** 结构化数据（如果输出格式为 json） */
  data?: Record<string, unknown>
  /** 错误信息 */
  error?: string
  /** 执行时间（毫秒） */
  duration: number
  /** Token 使用情况 */
  usage?: {
    inputTokens: number
    outputTokens: number
  }
  /** Raw process measurements used by hard budgets; separate from provider token accounting. */
  resourceUsage?: {
    observedOutputBytes: number
    peakProcessRssBytes: number
  }
}

/** 方案生成结果 */
export interface PlanGenerationResult {
  /** 初始分析 */
  analysis: string
  /** 设计决策 */
  decisions: string[]
  /** 权衡考虑 */
  tradeoffs: string[]
  /** 详细方案 */
  plan: string
}

/** 审查结果 */
export interface ReviewResult {
  /** 整体评估 */
  assessment: string
  /** 建议列表 */
  suggestions: {
    type: 'adopt' | 'reject' | 'consider'
    content: string
    reasoning: string
  }[]
}

/** 执行结果 */
export interface ExecutionResult {
  /** 代码变更 */
  diff: string
  /** 测试结果 */
  tests: string
  /** 执行报告 */
  report: string
}

// ============================================================
// Agent 适配器接口
// ============================================================

/**
 * Agent 适配器接口
 *
 * 所有 Agent 都必须实现此接口
 */
export interface AgentAdapter {
  /** Agent 角色 */
  readonly role: AgentRole
  /** Agent 名称 */
  readonly name: string
  /** Agent 提供方 */
  readonly provider?: AgentConfig['provider']
  /** CLI 路径 */
  readonly cliPath: string
  /** 模型名称 */
  readonly model?: string
  /** 推理强度（Provider 支持时生效） */
  readonly reasoningEffort?: string
  /** 服务等级（Provider 支持时生效） */
  readonly serviceTier?: string
  /** 是否可用 */
  isAvailable(): Promise<boolean>
  /** 停止所有活跃的子进程 */
  stop?(): void | Promise<void>
  /** 停止指定任务的子进程 */
  stopByTaskId?(taskId: string): void | Promise<void>
  /** 已停止的旧 run 完全退出后，允许同一任务的显式新 run 创建新的取消域 */
  clearTaskCancellation?(taskId: string): void
  /** 清理指定任务关联的 CLI 会话 */
  clearSession?(sessionId: string): void

  /**
   * 执行通用任务
   */
  execute(prompt: string, options?: AgentExecuteOptions): Promise<AgentResult>

  /**
   * 生成方案
   */
  generatePlan(
    requirement: string,
    context: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult>

  /**
   * 审查方案
   */
  reviewPlan(plan: string, context: string, options?: AgentExecuteOptions): Promise<AgentResult>

  /**
   * 执行开发
   */
  executeDevelopment(
    plan: string,
    context: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult>

  /**
   * 代码审查
   */
  reviewCode(code: string, context: string, options?: AgentExecuteOptions): Promise<AgentResult>
}

// ============================================================
// Agent 状态
// ============================================================

/** Agent 状态 */
export interface AgentStatus {
  role: AgentRole
  name: string
  provider: string
  available: boolean
  currentTask?: string
  lastActive?: Date
}
