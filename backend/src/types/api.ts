/**
 * API 类型定义
 *
 * REST API 请求/响应类型
 */

// ============================================================
// 通用响应格式
// ============================================================

/** API 响应格式 */
export interface ApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
  meta?: {
    total?: number
    page?: number
    limit?: number
  }
}

// ============================================================
// 任务相关 API
// ============================================================

/** 创建任务请求 */
export interface CreateTaskApiRequest {
  name: string
  description?: string
  requirement: string
}

/** 更新方案请求 */
export interface UpdatePlanApiRequest {
  content: string
}

/** 请求审查请求 */
export interface RequestReviewApiRequest {
  agents: ('A' | 'B' | 'C')[]
}

/** 提交审查请求 */
export interface SubmitReviewApiRequest {
  agent: 'A' | 'B' | 'C'
  suggestions: {
    type: 'adopt' | 'reject' | 'consider'
    content: string
    reasoning: string
  }[]
  overallAssessment: string
}

/** 决策请求 */
export interface MakeDecisionApiRequest {
  decisions: {
    suggestionId: string
    decision: 'adopted' | 'rejected'
    reasoning: string
  }[]
  updatedPlan: string
}

/** 人工确认请求 */
export interface ApprovePlanApiRequest {
  approved: boolean
  feedback?: string
}

/** 提交执行版本请求 */
export interface SubmitExecutionApiRequest {
  diff: string
  tests: string
  report: string
}

/** 请求代码审查请求 */
export interface RequestCodeReviewApiRequest {
  agents: ('A' | 'B' | 'C')[]
}

/** 提交代码审查请求 */
export interface SubmitCodeReviewApiRequest {
  agent: 'A' | 'B' | 'C'
  issues: {
    severity: 'critical' | 'major' | 'minor' | 'info'
    file?: string
    line?: number
    description: string
    suggestion?: string
  }[]
  suggestions: {
    type: 'adopt' | 'reject' | 'consider'
    content: string
    reasoning: string
  }[]
  overallAssessment: string
}

// ============================================================
// WebSocket 事件
// ============================================================

/** WebSocket 事件类型 */
export type WsEventType =
  | 'task:created'
  | 'task:updated'
  | 'task:status-changed'
  | 'plan:generated'
  | 'plan:review-requested'
  | 'plan:review-completed'
  | 'plan:decision-made'
  | 'plan:waiting-approval'
  | 'plan:approved'
  | 'plan:rejected'
  | 'execution:started'
  | 'execution:completed'
  | 'execution:review-requested'
  | 'execution:review-completed'
  | 'agent:status-changed'

/** WebSocket 事件 */
export interface WsEvent<T = unknown> {
  type: WsEventType
  taskId: string
  data: T
  timestamp: Date
}
