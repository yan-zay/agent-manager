/**
 * 任务 API 调用
 *
 * 提供统一的错误处理和加载状态管理
 */

import { ref, computed } from 'vue'
import { controlFetch } from '../services/control-session.js'
import type {
  TaskSession,
  CreateTaskRequest,
  TaskMonitoring,
  TaskRunRecord,
  VerificationBaselineRecord,
  VerificationWaiver,
  VerificationCommand,
  VerificationProfile,
  TaskTemplateRecord,
  RiskPolicyDecision,
  RiskAssessmentRequest,
  TaskDependencyState
} from '../types/task.js'

const API_BASE = '/api/v1/tasks'

/** API 响应信封 */
interface ApiResponse<T = unknown> {
  success: boolean
  data: T
  error?: string
  code?: string
}

/**
 * API 错误类型
 */
export class ApiError extends Error {
  constructor(
    message: string,
    public status?: number,
    public code?: string
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/**
 * 任务 API 组合式函数
 */
export function useTaskApi() {
  // 使用计数器跟踪并发请求
  const loadingCount = ref(0)
  const loading = computed(() => loadingCount.value > 0)
  const error = ref<string | null>(null)

  /**
   * 通用请求方法
   *
   * 统一处理 HTTP 错误、网络错误和业务错误
   */
  async function request<T>(url: string, options?: RequestInit): Promise<T> {
    loadingCount.value++
    error.value = null

    try {
      const response = await controlFetch(url, options)

      // 处理 HTTP 错误状态
      if (!response.ok) {
        let errorMessage = `HTTP ${response.status}: ${response.statusText}`
        try {
          const errorData = await response.json()
          if (errorData.error) {
            errorMessage = errorData.error
          }
        } catch {
          // JSON 解析失败，使用默认错误消息
        }

        const apiError = new ApiError(errorMessage, response.status)
        error.value = errorMessage
        throw apiError
      }

      // 解析响应
      let data: ApiResponse<T>
      try {
        data = await response.json()
      } catch {
        const apiError = new ApiError('响应格式错误：无法解析 JSON', undefined, 'PARSE_ERROR')
        error.value = apiError.message
        throw apiError
      }

      // 处理业务错误
      if (!data.success) {
        const apiError = new ApiError(
          data.error || '请求失败',
          undefined,
          data.code || 'BUSINESS_ERROR'
        )
        error.value = apiError.message
        throw apiError
      }

      return data.data
    } catch (err: unknown) {
      // 网络错误或其他非 ApiError 错误
      if (!(err instanceof ApiError)) {
        const message = err instanceof Error ? err.message : String(err)
        const apiError = new ApiError(
          message.includes('Failed to fetch') ? '网络连接失败，请检查网络' : message,
          undefined,
          'NETWORK_ERROR'
        )
        error.value = apiError.message
        throw apiError
      }
      throw err
    } finally {
      loadingCount.value--
    }
  }

  /**
   * 获取任务列表（分页摘要模式）
   */
  async function listTasks(options?: {
    status?: string
    projectPath?: string
    search?: string
    page?: number
    limit?: number
    summary?: boolean
  }): Promise<{
    tasks: TaskSession[]
    total: number
    page: number
    limit: number
    totalPages: number
  }> {
    const params = new URLSearchParams()
    if (options?.status) params.set('status', options.status)
    if (options?.projectPath) params.set('projectPath', options.projectPath)
    if (options?.search) params.set('search', options.search)
    if (options?.page) params.set('page', options.page.toString())
    if (options?.limit) params.set('limit', options.limit.toString())
    if (options?.summary !== undefined) params.set('summary', options.summary.toString())

    const queryString = params.toString()
    const url = queryString ? `${API_BASE}?${queryString}` : API_BASE
    return request(url)
  }

  /**
   * 获取任务详情
   */
  async function getTask(taskId: string): Promise<TaskSession> {
    return request<TaskSession>(`${API_BASE}/${taskId}`)
  }

  /**
   * 创建任务
   */
  async function createTask(data: CreateTaskRequest): Promise<TaskSession> {
    return request<TaskSession>(API_BASE, {
      method: 'POST',
      body: JSON.stringify(data)
    })
  }

  /** 获取控制面权威依赖准入投影。 */
  async function getTaskDependencies(taskId: string): Promise<TaskDependencyState> {
    return request<TaskDependencyState>(`${API_BASE}/${taskId}/dependencies`)
  }

  /** 原子替换尚未取得执行授权的任务依赖。 */
  async function updateTaskDependencies(
    taskId: string,
    dependencyTaskIds: string[]
  ): Promise<TaskDependencyState> {
    return request<TaskDependencyState>(`${API_BASE}/${taskId}/dependencies`, {
      method: 'PUT',
      body: JSON.stringify({ dependencyTaskIds })
    })
  }

  /**
   * 删除任务
   */
  async function deleteTask(taskId: string): Promise<void> {
    await request(`${API_BASE}/${taskId}`, {
      method: 'DELETE'
    })
  }

  /**
   * 生成方案
   */
  async function generatePlan(taskId: string): Promise<void> {
    await request(`${API_BASE}/${taskId}/plan`, {
      method: 'POST'
    })
  }

  /**
   * 停止任务
   */
  async function stopTask(taskId: string): Promise<void> {
    await request(`${API_BASE}/${taskId}/stop`, {
      method: 'POST'
    })
  }

  /**
   * 人工确认方案
   */
  async function approvePlan(taskId: string, approved: boolean, feedback?: string): Promise<void> {
    await request(`${API_BASE}/${taskId}/approve`, {
      method: 'POST',
      body: JSON.stringify({
        approved,
        feedback
      })
    })
  }

  /**
   * 开始执行
   */
  async function startExecution(taskId: string, retryMode?: string): Promise<void> {
    await request(`${API_BASE}/${taskId}/execute`, {
      method: 'POST',
      body: JSON.stringify(retryMode ? { retryMode } : {})
    })
  }

  /**
   * 持久化执行或验收阶段的人工指导。
   */
  async function addExecutionGuidance(taskId: string, guidance: string): Promise<void> {
    await request(`${API_BASE}/${taskId}/guidance`, {
      method: 'POST',
      body: JSON.stringify({ guidance })
    })
  }

  /**
   * 与 A 对话
   */
  async function chatWithA(taskId: string, message: string): Promise<void> {
    await request(`${API_BASE}/${taskId}/chat`, {
      method: 'POST',
      body: JSON.stringify({ message })
    })
  }

  /**
   * 标记任务完成
   */
  async function completeTask(taskId: string): Promise<void> {
    await request(`${API_BASE}/${taskId}/complete`, {
      method: 'POST'
    })
  }

  /**
   * 获取可用项目列表
   */
  async function getProjects(search?: string): Promise<
    Array<{
      name: string
      path: string
      isGitRepo: boolean
      currentBranch?: string
    }>
  > {
    const params = search ? `?search=${encodeURIComponent(search)}` : ''
    return request(`/api/v1/workspace/projects${params}`)
  }

  /**
   * 获取项目的 Git 分支列表
   */
  async function getBranches(projectPath: string): Promise<{
    current: string
    local: string[]
    remote: string[]
  }> {
    return request(`/api/v1/workspace/branches?path=${encodeURIComponent(projectPath)}`)
  }

  async function listTaskTemplates(): Promise<TaskTemplateRecord[]> {
    return request('/api/v1/governance/task-templates')
  }

  async function assessTaskRisk(input: RiskAssessmentRequest): Promise<RiskPolicyDecision> {
    return request('/api/v1/governance/risk-assessment', {
      method: 'POST',
      body: JSON.stringify(input)
    })
  }

  async function getVerificationProfile(projectPath: string): Promise<VerificationProfile | null> {
    return request(`/api/v1/workspace/verification?path=${encodeURIComponent(projectPath)}`)
  }

  async function saveVerificationProfile(
    projectPath: string,
    name: string,
    commands: VerificationCommand[]
  ): Promise<VerificationProfile> {
    return request('/api/v1/workspace/verification', {
      method: 'PUT',
      body: JSON.stringify({ projectPath, name, commands })
    })
  }

  /**
   * 更新任务级 Agent 配置
   */
  async function updateTaskAgentConfig(
    taskId: string,
    configs: Array<{
      role: string
      name?: string
      provider?: string
      cliPath?: string
      model?: string
      reasoningEffort?: string
      serviceTier?: string
      enabled?: boolean
      inheritGlobal?: boolean
    }>
  ): Promise<void> {
    await request(`/api/v1/tasks/${taskId}/agent-config`, {
      method: 'PUT',
      body: JSON.stringify(configs)
    })
  }

  /**
   * 获取任务的运行实例列表
   */
  async function getTaskRuns(taskId: string): Promise<TaskRunRecord[]> {
    return request(`/api/v1/tasks/${taskId}/runs`)
  }

  async function getTaskMonitoring(taskId: string): Promise<TaskMonitoring> {
    return request(`/api/v1/tasks/${taskId}/monitoring`)
  }

  async function getVerificationBaselines(taskId: string): Promise<VerificationBaselineRecord[]> {
    return request(`${API_BASE}/${taskId}/verification-baselines`)
  }

  async function saveVerificationWaiver(
    taskId: string,
    reason: string,
    expiresAt: string
  ): Promise<VerificationWaiver> {
    return request(`${API_BASE}/${taskId}/verification-waiver`, {
      method: 'PUT',
      body: JSON.stringify({ reason, expiresAt })
    })
  }

  async function revokeVerificationWaiver(taskId: string): Promise<void> {
    await request(`${API_BASE}/${taskId}/verification-waiver`, { method: 'DELETE' })
  }

  /**
   * 提交审查决策
   */
  async function reviewDecision(
    taskId: string,
    reviewIndex: number,
    issueIndex: number,
    decision: 'adopted' | 'rejected' | 'deferred',
    comment?: string
  ): Promise<void> {
    await request(`/api/v1/tasks/${taskId}/review-decision`, {
      method: 'POST',
      body: JSON.stringify({ reviewIndex, issueIndex, decision, comment })
    })
  }

  /**
   * 提交任务分支变更
   */
  async function commitTask(
    taskId: string,
    message: string
  ): Promise<{ success: boolean; currentBranch: string; headCommit: string }> {
    return request(`/api/v1/tasks/${taskId}/commit`, {
      method: 'POST',
      body: JSON.stringify({ message })
    })
  }

  /**
   * 回滚任务分支到基准 commit
   */
  async function rollbackTask(
    taskId: string
  ): Promise<{ success: boolean; currentBranch: string; headCommit: string }> {
    return request(`/api/v1/tasks/${taskId}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ confirm: true })
    })
  }

  async function cleanupTaskWorktree(taskId: string, force = false): Promise<void> {
    await request(`${API_BASE}/${taskId}/worktree/cleanup`, {
      method: 'POST',
      body: JSON.stringify({ confirm: true, force })
    })
  }

  return {
    loading,
    error,
    listTasks,
    getTask,
    createTask,
    getTaskDependencies,
    updateTaskDependencies,
    deleteTask,
    generatePlan,
    stopTask,
    approvePlan,
    startExecution,
    addExecutionGuidance,
    completeTask,
    chatWithA,
    getProjects,
    getBranches,
    listTaskTemplates,
    assessTaskRisk,
    getVerificationProfile,
    saveVerificationProfile,
    updateTaskAgentConfig,
    getTaskRuns,
    getTaskMonitoring,
    getVerificationBaselines,
    saveVerificationWaiver,
    revokeVerificationWaiver,
    reviewDecision,
    commitTask,
    rollbackTask,
    cleanupTaskWorktree
  }
}
