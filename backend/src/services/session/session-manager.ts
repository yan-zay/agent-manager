/**
 * 会话管理器
 *
 * 管理任务会话的生命周期，包括：
 * - 任务创建和查询
 * - 对话消息管理
 * - 方案版本控制
 * - 状态管理
 */

import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import { query, queryOne, execute } from '../../db.js'
import type {
  TaskSession,
  TaskStatus,
  ChatMessage,
  MessageType,
  AgentRole,
  PlanVersion,
  FinalPlan,
  HumanApproval,
  ExecutionVersion,
  CodeReview,
  TaskAgentConfig,
} from '../../types/session.js'

export type TaskRunStatus = 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'

export function isTerminalTaskRunStatus(status: TaskRunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

// ============================================================
// 数据库行类型
// ============================================================

/** tasks 表的行结构 */
interface TaskRow {
  id: string | number
  name: string
  description: string | null
  requirement: string
  status: string
  auto_execute: string | number | boolean
  ultracode: string | number | boolean
  workflow: string | number | boolean
  project_name: string | null
  project_path: string | null
  branch: string | null
  base_commit: string | null
  messages: string | null
  plan_versions: string | null
  final_plan: string | null
  human_approval: string | null
  execution_versions: string | null
  code_reviews: string | null
  agent_config: string | null
  token_usage: string | null
  created_at: string | Date
  updated_at: string | Date
  active_run_count?: string | number | boolean
}

/** 分页查询的摘要行结构（只包含部分字段 + 计算列） */
interface TaskSummaryRow {
  id: string | number
  name: string
  description: string | null
  status: string
  auto_execute: string | number | boolean
  ultracode: string | number | boolean
  workflow: string | number | boolean
  project_name: string | null
  project_path: string | null
  branch: string | null
  created_at: string | Date
  updated_at: string | Date
  message_count: string | number | null
  plan_count: string | number | null
  review_count: string | number | null
  has_final_plan: string | number | boolean
  active_run_count: string | number | boolean
}

function databaseBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === '1'
}

// ============================================================
// 会话管理器
// ============================================================

export class SessionManager extends EventEmitter {
  private taskLocks = new Map<string, Promise<void>>()

  constructor() {
    super()
  }

  // ----------------------------------------------------------
  // 任务 CRUD
  // ----------------------------------------------------------

  /**
   * 创建新任务
   */
  async createTask(
    name: string,
    requirement: string,
    description?: string,
    autoExecute: boolean = false,
    ultracode: boolean = false,
    workflow: boolean = false,
    projectName?: string,
    projectPath?: string,
    branch?: string
  ): Promise<TaskSession> {
    const now = new Date()

    // 先插入数据库获取自增ID
    const result = await execute(
      `INSERT INTO tasks (name, description, requirement, status, auto_execute, ultracode, workflow, project_name, project_path, branch, base_commit, messages, plan_versions, final_plan, human_approval, execution_versions, code_reviews)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        description || null,
        requirement,
        'planning',
        autoExecute ? 1 : 0,
        ultracode ? 1 : 0,
        workflow ? 1 : 0,
        projectName || null,
        projectPath || null,
        branch || 'main',
        null, // base_commit — set when execution starts
        JSON.stringify([]),
        JSON.stringify([]),
        null,
        null,
        JSON.stringify([]),
        JSON.stringify([]),
      ]
    )

    const id = result.insertId.toString()

    const session: TaskSession = {
      id,
      name,
      description,
      requirement,
      status: 'planning',
      autoExecute,
      ultracode,
      workflow,
      projectName,
      projectPath,
      branch: branch || 'main',
      baseCommit: undefined, // set when execution starts
      createdAt: now,
      updatedAt: now,
      currentIteration: 0,
      currentAgent: null,
      isExecuting: false,
      agentConfig: [
        {
          role: 'A',
          name: 'Claude Code',
          provider: 'claude-code',
          enabled: true,
          inheritGlobal: true,
        },
        { role: 'B', name: 'Codex', provider: 'codex', enabled: true, inheritGlobal: true },
        { role: 'C', name: 'CodeWhale', provider: 'codewhale', enabled: true, inheritGlobal: true },
      ],
      tokenUsage: [],
      messages: [],
      planVersions: [],
      finalPlan: null,
      humanApproval: null,
      executionVersions: [],
      codeReviews: [],
    }

    // 添加系统消息
    session.messages.push({
      id: randomUUID(),
      role: 'system',
      type: 'system',
      content: `任务已创建：${name}`,
      timestamp: now,
    })

    // 更新消息到数据库
    await this.saveMessages(id, session.messages)

    return session
  }

  /**
   * 获取任务
   */
  async getTask(taskId: string): Promise<TaskSession | null> {
    const rows = await query<TaskRow>(
      `SELECT t.*,
        EXISTS(SELECT 1 FROM task_runs tr WHERE tr.task_id = t.id AND tr.status = 'running') AS active_run_count
       FROM tasks t WHERE t.id = ?`,
      [taskId]
    )

    if (rows.length === 0) return null

    return this.rowToSession(rows[0])
  }

  /**
   * 获取所有任务
   */
  async listTasks(status?: TaskStatus): Promise<TaskSession[]> {
    let sql = `SELECT t.*,
      EXISTS(SELECT 1 FROM task_runs tr WHERE tr.task_id = t.id AND tr.status = 'running') AS active_run_count
      FROM tasks t`
    const params: unknown[] = []

    if (status) {
      sql += ' WHERE t.status = ?'
      params.push(status)
    }

    sql += ' ORDER BY t.updated_at DESC'

    const rows = await query<TaskRow>(sql, params)
    return rows.map(row => this.rowToSession(row))
  }

  /**
   * 分页获取任务列表（摘要模式，不包含完整消息）
   */
  async listTasksPaginated(
    options: {
      status?: TaskStatus
      projectPath?: string
      search?: string
      page?: number
      limit?: number
    } = {}
  ): Promise<{
    tasks: Partial<TaskSession>[]
    total: number
    page: number
    limit: number
    totalPages: number
  }> {
    const { status, projectPath, search, page = 1, limit = 20 } = options
    const offset = (page - 1) * limit

    // 构建查询条件
    const conditions: string[] = []
    const params: unknown[] = []

    if (status) {
      conditions.push('status = ?')
      params.push(status)
    }
    if (projectPath) {
      conditions.push('project_path = ?')
      params.push(projectPath)
    }
    if (search) {
      conditions.push('(name LIKE ? OR description LIKE ? OR requirement LIKE ?)')
      const searchPattern = `%${search}%`
      params.push(searchPattern, searchPattern, searchPattern)
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

    // 查询总数
    const countSql = `SELECT COUNT(*) as total FROM tasks ${whereClause}`
    const countResult = await queryOne<Record<string, unknown>>(countSql, params)
    const total = Number(countResult?.total || 0)

    // 查询分页数据（只选择摘要字段，不包含大字段）
    const dataSql = `
      SELECT id, name, description, status, auto_execute, ultracode, workflow,
             project_name, project_path, branch, created_at, updated_at,
             JSON_LENGTH(COALESCE(messages, '[]')) as message_count,
             JSON_LENGTH(COALESCE(plan_versions, '[]')) as plan_count,
             final_plan IS NOT NULL as has_final_plan,
             JSON_LENGTH(COALESCE(code_reviews, '[]')) as review_count
             , EXISTS(SELECT 1 FROM task_runs tr WHERE tr.task_id = tasks.id AND tr.status = 'running') as active_run_count
      FROM tasks ${whereClause}
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?
    `

    const rows = await query<TaskSummaryRow>(dataSql, [...params, limit, offset])

    const tasks = rows.map(row => ({
      id: row.id.toString(),
      name: row.name,
      description: row.description ?? undefined,
      requirement: '', // 摘要模式不返回完整需求
      status: row.status as TaskStatus,
      autoExecute: databaseBoolean(row.auto_execute),
      ultracode: databaseBoolean(row.ultracode),
      workflow: databaseBoolean(row.workflow),
      projectName: row.project_name ?? undefined,
      projectPath: row.project_path ?? undefined,
      branch: row.branch ?? undefined,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      currentIteration: Number(row.plan_count || 0),
      currentAgent: null,
      isExecuting: databaseBoolean(row.active_run_count) || row.status === 'executing',
      agentConfig: [],
      tokenUsage: [],
      messages: [], // 摘要模式不返回消息
      planVersions: [],
      finalPlan: databaseBoolean(row.has_final_plan)
        ? { content: '', adoptedSuggestions: [], rejectedSuggestions: [] }
        : null,
      humanApproval: null,
      executionVersions: [],
      codeReviews: [],
      // 额外的摘要字段
      _summary: {
        messageCount: Number(row.message_count || 0),
        planCount: Number(row.plan_count || 0),
        reviewCount: Number(row.review_count || 0),
        hasFinalPlan: databaseBoolean(row.has_final_plan),
      },
    }))

    return {
      tasks,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    }
  }

  /**
   * 更新任务状态
   */
  async updateStatus(taskId: string, status: TaskStatus): Promise<void> {
    await execute('UPDATE tasks SET status = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [
      status,
      taskId,
    ])

    // 发射状态变更事件
    this.emit('status:changed', taskId, status)
    this.emit('task:updated', taskId)
  }

  /**
   * 仅当任务仍处于允许的源状态时迁移状态。
   * 返回 false 表示状态已被另一个请求改变，调用方不得继续启动工作。
   */
  async transitionStatus(
    taskId: string,
    fromStatuses: TaskStatus[],
    status: TaskStatus
  ): Promise<boolean> {
    if (fromStatuses.length === 0) return false

    const placeholders = fromStatuses.map(() => '?').join(', ')
    const result = await execute(
      `UPDATE tasks SET status = ?, updated_at = UTC_TIMESTAMP()
       WHERE id = ? AND status IN (${placeholders})`,
      [status, taskId, ...fromStatuses]
    )

    if (result.affectedRows > 0) {
      this.emit('status:changed', taskId, status)
      this.emit('task:updated', taskId)
      return true
    }
    return false
  }

  /**
   * 删除任务
   */
  async deleteTask(taskId: string): Promise<void> {
    const result = await execute('DELETE FROM tasks WHERE id = ?', [taskId])
    if (result.affectedRows === 0) throw new Error(`Task ${taskId} not found`)
  }

  // ----------------------------------------------------------
  // 消息管理
  // ----------------------------------------------------------

  /**
   * 添加消息（使用 JSON_ARRAY_APPEND 增量更新）
   *
   * @throws {Error} 如果任务不存在
   */
  async addMessage(
    taskId: string,
    role: AgentRole,
    type: MessageType,
    content: string,
    metadata?: ChatMessage['metadata']
  ): Promise<ChatMessage> {
    const message: ChatMessage = {
      id: randomUUID(),
      role,
      type,
      content,
      metadata,
      timestamp: new Date(),
    }

    // 使用 JSON_ARRAY_APPEND 增量追加，避免全量读写
    const result = await execute(
      `UPDATE tasks SET messages = JSON_ARRAY_APPEND(
        COALESCE(messages, '[]'),
        '$',
        CAST(? AS JSON)
      ), updated_at = UTC_TIMESTAMP() WHERE id = ?`,
      [JSON.stringify(message), taskId]
    )

    // 验证任务存在
    if (result.affectedRows === 0) {
      throw new Error(`Task ${taskId} not found`)
    }

    // 发射增量事件，由 WebSocket 模块监听并推送
    this.emit('message:added', taskId, message)

    return message
  }

  /**
   * 获取消息列表
   */
  async getMessages(taskId: string): Promise<ChatMessage[]> {
    const session = await this.getTask(taskId)
    if (!session) throw new Error('Task not found')
    return session.messages
  }

  // ----------------------------------------------------------
  // 方案管理
  // ----------------------------------------------------------

  /**
   * 添加方案版本（使用 JSON_ARRAY_APPEND 增量更新）
   */
  async addPlanVersion(taskId: string, content: string): Promise<PlanVersion> {
    // 获取当前版本数量以计算新版本号
    const row = await queryOne<Record<string, unknown>>(
      "SELECT JSON_LENGTH(COALESCE(plan_versions, '[]')) as count FROM tasks WHERE id = ?",
      [taskId]
    )
    if (!row) throw new Error('Task not found')

    const version: PlanVersion = {
      version: Number(row.count || 0) + 1,
      content,
      author: 'A',
      timestamp: new Date(),
    }

    // 使用 JSON_ARRAY_APPEND 增量追加
    await execute(
      `UPDATE tasks SET plan_versions = JSON_ARRAY_APPEND(
        COALESCE(plan_versions, '[]'),
        '$',
        CAST(? AS JSON)
      ), updated_at = UTC_TIMESTAMP() WHERE id = ?`,
      [JSON.stringify(version), taskId]
    )

    return version
  }

  /**
   * 保存最终方案
   */
  async saveFinalPlan(taskId: string, finalPlan: FinalPlan): Promise<void> {
    await this.withTaskLock(taskId, async () => {
      const session = await this.getTask(taskId)
      if (!session) throw new Error('Task not found')

      session.finalPlan = finalPlan
      await execute('UPDATE tasks SET final_plan = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [
        JSON.stringify(finalPlan),
        taskId,
      ])

      // 发射事件通知前端
      this.emit('task:updated', taskId)
    })
  }

  // ----------------------------------------------------------
  // 执行管理
  // ----------------------------------------------------------

  /**
   * 保存人工确认
   */
  async saveHumanApproval(taskId: string, approval: HumanApproval): Promise<boolean> {
    const nextStatus: TaskStatus = approval.approved ? 'approved' : 'planning'
    const clearRejectedPlan = approval.approved ? '' : ', final_plan = NULL'
    const result = await execute(
      `UPDATE tasks SET human_approval = ?, status = ?${clearRejectedPlan}, updated_at = UTC_TIMESTAMP()
       WHERE id = ? AND status = 'plan_ready'`,
      [JSON.stringify(approval), nextStatus, taskId]
    )
    if (result.affectedRows === 0) return false

    this.emit('status:changed', taskId, nextStatus)
    this.emit('task:updated', taskId)
    return true
  }

  /**
   * 添加执行版本（使用 JSON_ARRAY_APPEND 增量更新）
   */
  async addExecutionVersion(
    taskId: string,
    version: Omit<ExecutionVersion, 'version' | 'timestamp'>
  ): Promise<ExecutionVersion> {
    // 获取当前版本数量
    const row = await queryOne<Record<string, unknown>>(
      "SELECT JSON_LENGTH(COALESCE(execution_versions, '[]')) as count FROM tasks WHERE id = ?",
      [taskId]
    )
    if (!row) throw new Error('Task not found')

    const fullVersion: ExecutionVersion = {
      ...version,
      version: Number(row.count || 0) + 1,
      timestamp: new Date(),
    }

    // 使用 JSON_ARRAY_APPEND 增量追加
    await execute(
      `UPDATE tasks SET execution_versions = JSON_ARRAY_APPEND(
        COALESCE(execution_versions, '[]'),
        '$',
        CAST(? AS JSON)
      ), updated_at = UTC_TIMESTAMP() WHERE id = ?`,
      [JSON.stringify(fullVersion), taskId]
    )

    // 发射事件通知前端
    this.emit('task:updated', taskId)

    return fullVersion
  }

  /**
   * 添加代码审查（使用 JSON_ARRAY_APPEND 增量更新）
   */
  async addCodeReview(
    taskId: string,
    review: Omit<CodeReview, 'id' | 'timestamp'>
  ): Promise<CodeReview> {
    const fullReview: CodeReview = {
      ...review,
      issues: review.issues.map(issue => ({
        ...issue,
        id: issue.id || randomUUID(),
        source: issue.source || 'review',
      })),
      id: randomUUID(),
      timestamp: new Date(),
    }

    // 使用 JSON_ARRAY_APPEND 增量追加
    await execute(
      `UPDATE tasks SET code_reviews = JSON_ARRAY_APPEND(
        COALESCE(code_reviews, '[]'),
        '$',
        CAST(? AS JSON)
      ), updated_at = UTC_TIMESTAMP() WHERE id = ?`,
      [JSON.stringify(fullReview), taskId]
    )

    // 发射事件通知前端
    this.emit('task:updated', taskId)

    return fullReview
  }

  /**
   * 更新审查问题的决策
   */
  async updateIssueDecision(
    taskId: string,
    reviewIndex: number,
    issueIndex: number,
    decision: 'adopted' | 'rejected' | 'deferred',
    comment?: string
  ): Promise<void> {
    return this.withTaskLock(taskId, async () => {
      const session = await this.getTask(taskId)
      if (!session) throw new Error('Task not found')

      const review = session.codeReviews[reviewIndex]
      if (!review) throw new Error('Review not found')

      const issue = review.issues[issueIndex]
      if (!issue) throw new Error('Issue not found')

      // 更新 issue 的决策字段
      issue.decision = decision
      issue.comment = comment
      issue.decidedAt = new Date()

      // 写回数据库
      await execute(
        'UPDATE tasks SET code_reviews = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
        [JSON.stringify(session.codeReviews), taskId]
      )

      this.emit('task:updated', taskId)
    })
  }

  /** 使用稳定 ID 更新审查决策，避免数组追加后索引指向其他问题。 */
  async updateIssueDecisionById(
    taskId: string,
    reviewId: string,
    issueId: string,
    decision: 'adopted' | 'rejected' | 'deferred',
    comment?: string
  ): Promise<void> {
    return this.withTaskLock(taskId, async () => {
      const session = await this.getTask(taskId)
      if (!session) throw new Error('Task not found')
      const review = session.codeReviews.find(item => item.id === reviewId)
      if (!review) throw new Error('Review not found')
      const issue = review.issues.find(item => item.id === issueId)
      if (!issue) throw new Error('Issue not found')

      issue.decision = decision
      issue.comment = comment
      issue.decidedAt = new Date()
      await execute(
        'UPDATE tasks SET code_reviews = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
        [JSON.stringify(session.codeReviews), taskId]
      )
      this.emit('task:updated', taskId)
    })
  }

  /**
   * 标记任务完成
   */
  async completeTask(taskId: string): Promise<boolean> {
    return this.transitionStatus(taskId, ['awaiting_acceptance'], 'completed')
  }

  /**
   * 设置任务的基准 commit（严格分支模式）
   */
  async setBaseCommit(taskId: string, baseCommit: string): Promise<void> {
    await execute('UPDATE tasks SET base_commit = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [
      baseCommit,
      taskId,
    ])
  }

  /**
   * 更新任务级别的 Agent 配置覆盖
   */
  async updateAgentConfig(
    taskId: string,
    configs: Array<{
      role: string
      name?: string
      provider?: string
      cliPath?: string
      model?: string
      enabled?: boolean
      inheritGlobal?: boolean
    }>
  ): Promise<void> {
    await this.withTaskLock(taskId, async () => {
      const session = await this.getTask(taskId)
      if (!session) throw new Error('Task not found')

      // 合并到现有配置：保留未提及的角色
      const validRoles: AgentRole[] = ['A', 'B', 'C']
      const validProviders: TaskAgentConfig['provider'][] = ['claude-code', 'codex', 'codewhale']
      const merged = [...(session.agentConfig || [])]
      for (const cfg of configs) {
        // 收窄 role 类型
        if (!validRoles.includes(cfg.role as AgentRole)) {
          console.warn(`[SessionManager] Skipping invalid role: ${cfg.role}`)
          continue
        }
        const role: AgentRole = cfg.role as AgentRole
        const idx = merged.findIndex(e => e.role === role)
        const provider = validProviders.includes(cfg.provider as TaskAgentConfig['provider'])
          ? (cfg.provider as TaskAgentConfig['provider'])
          : idx >= 0
            ? merged[idx].provider
            : 'claude-code'
        if (idx >= 0) {
          merged[idx] = {
            ...merged[idx],
            role,
            name: cfg.name || merged[idx].name,
            provider: provider || merged[idx].provider,
            cliPath: cfg.cliPath ?? merged[idx].cliPath,
            model: cfg.model ?? merged[idx].model,
            enabled: cfg.enabled ?? merged[idx].enabled,
            inheritGlobal: cfg.inheritGlobal ?? merged[idx].inheritGlobal ?? true,
          }
        } else {
          merged.push({
            role,
            name: cfg.name || `Agent ${role}`,
            provider,
            cliPath: cfg.cliPath,
            model: cfg.model,
            enabled: cfg.enabled ?? true,
            inheritGlobal: cfg.inheritGlobal ?? true,
          })
        }
      }

      await execute(
        'UPDATE tasks SET agent_config = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
        [JSON.stringify(merged), taskId]
      )

      session.agentConfig = merged
      this.emit('task:updated', taskId)
    })
  }

  /**
   * 添加用户消息（与 A 对话）
   */
  async addUserMessage(taskId: string, content: string): Promise<ChatMessage> {
    return this.addMessage(taskId, 'human', 'action', content)
  }

  /**
   * 更新 Token 使用统计
   */
  async updateTokenUsage(
    taskId: string,
    agent: AgentRole,
    inputTokens: number,
    outputTokens: number,
    estimatedCost: number
  ): Promise<void> {
    return this.withTaskLock(taskId, async () => {
      const session = await this.getTask(taskId)
      if (!session) throw new Error('Task not found')

      // 查找或创建该 Agent 的统计
      const existing = session.tokenUsage.find(t => t.agent === agent)
      if (existing) {
        existing.inputTokens += inputTokens
        existing.outputTokens += outputTokens
        existing.totalTokens += inputTokens + outputTokens
        existing.estimatedCost += estimatedCost
      } else {
        session.tokenUsage.push({
          agent,
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
          estimatedCost,
        })
      }

      await execute('UPDATE tasks SET token_usage = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [
        JSON.stringify(session.tokenUsage),
        taskId,
      ])

      // 发射事件通知前端
      this.emit('task:updated', taskId)
    })
  }

  // ----------------------------------------------------------
  // 内部方法
  // ----------------------------------------------------------

  private async saveMessages(taskId: string, messages: ChatMessage[]): Promise<void> {
    await execute('UPDATE tasks SET messages = ? WHERE id = ?', [JSON.stringify(messages), taskId])
  }

  private async withTaskLock<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.taskLocks.get(taskId) || Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => {
      release = resolve
    })
    const tail = previous.then(
      () => current,
      () => current
    )

    this.taskLocks.set(taskId, tail)

    await previous.catch(() => undefined)

    try {
      return await operation()
    } finally {
      release()
      if (this.taskLocks.get(taskId) === tail) {
        this.taskLocks.delete(taskId)
      }
    }
  }

  /**
   * 安全的 JSON 解析
   */
  private safeJsonParse<T>(value: unknown, fallback: T): T {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value) as T
      } catch {
        return fallback
      }
    }
    return (value as T) || fallback
  }

  /**
   * 将数据库行转换为 TaskSession
   */
  private rowToSession(row: TaskRow): TaskSession {
    const messages: ChatMessage[] = this.safeJsonParse(row.messages, [])
    const planVersions: PlanVersion[] = this.safeJsonParse(row.plan_versions, [])
    const finalPlan = this.safeJsonParse(row.final_plan, null)
    const executionVersions = this.safeJsonParse<ExecutionVersion[]>(
      row.execution_versions,
      []
    ).map(version => ({
      ...version,
      runId: version.runId === undefined ? undefined : String(version.runId),
    }))
    const codeReviews = this.safeJsonParse<CodeReview[]>(row.code_reviews, []).map(review => ({
      ...review,
      runId: review.runId === undefined ? undefined : String(review.runId),
    }))

    // 从消息中计算当前轮次
    const planCount = messages.filter(m => m.type === 'plan').length
    const currentIteration = planCount

    // 从消息中推断当前执行的 Agent
    const lastMessage = messages[messages.length - 1]
    let currentAgent: string | null = null

    // isExecuting 仅在 status 为 'executing' 时为 true
    // planning 阶段无论是否有 Agent 活动都不应被视为执行中
    const isExecuting = databaseBoolean(row.active_run_count) || row.status === 'executing'

    if (lastMessage && isExecuting) {
      if (lastMessage.role === 'system' && lastMessage.type === 'action') {
        const content = lastMessage.content
        if (content.includes('A ') || content.includes('Claude')) currentAgent = 'A'
        else if (content.includes('B ') || content.includes('Codex')) currentAgent = 'B'
        else if (content.includes('C ') || content.includes('CodeWhale')) currentAgent = 'C'
      } else if (lastMessage.role === 'A' || lastMessage.role === 'B' || lastMessage.role === 'C') {
        currentAgent = lastMessage.role
      }
    }

    // 默认 Agent 配置
    const defaultAgentConfig: TaskAgentConfig[] = [
      {
        role: 'A',
        name: 'Claude Code',
        provider: 'claude-code',
        enabled: true,
        inheritGlobal: true,
      },
      { role: 'B', name: 'Codex', provider: 'codex', enabled: true, inheritGlobal: true },
      { role: 'C', name: 'CodeWhale', provider: 'codewhale', enabled: true, inheritGlobal: true },
    ]

    return {
      id: row.id.toString(),
      name: row.name,
      description: row.description ?? undefined,
      requirement: row.requirement,
      status: row.status as TaskStatus,
      autoExecute: databaseBoolean(row.auto_execute),
      ultracode: databaseBoolean(row.ultracode),
      workflow: databaseBoolean(row.workflow),
      projectName: row.project_name ?? undefined,
      projectPath: row.project_path ?? undefined,
      branch: row.branch ?? undefined,
      baseCommit: row.base_commit ?? undefined,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      currentIteration,
      currentAgent,
      isExecuting,
      agentConfig: this.safeJsonParse(row.agent_config, defaultAgentConfig),
      tokenUsage: this.safeJsonParse(row.token_usage, []),
      messages,
      planVersions,
      finalPlan,
      humanApproval: this.safeJsonParse(row.human_approval, null),
      executionVersions,
      codeReviews,
    }
  }

  // ============================================================
  // Task Runs（运行实例）
  // ============================================================

  /**
   * 创建运行实例
   */
  async createTaskRun(
    taskId: string,
    runType: 'plan' | 'execute',
    agentRole: 'A' | 'B' | 'C' = 'A'
  ): Promise<string> {
    const result = await execute(
      'INSERT INTO task_runs (task_id, run_type, agent_role) VALUES (?, ?, ?)',
      [taskId, runType, agentRole]
    )
    this.emit('task:updated', taskId)
    return String(result.insertId)
  }

  /**
   * 更新运行实例状态
   */
  async updateTaskRunStatus(
    runId: string,
    status: TaskRunStatus,
    errorMessage?: string
  ): Promise<void> {
    const completedAt = isTerminalTaskRunStatus(status) ? new Date() : null
    const transitionGuard =
      status === 'running'
        ? ''
        : status === 'cancelled'
          ? " AND status IN ('running', 'paused')"
          : " AND status = 'running'"
    await execute(
      `UPDATE task_runs SET status = ?, error_message = ?, completed_at = ? WHERE id = ?${transitionGuard}`,
      [status, errorMessage || null, completedAt, runId]
    )
    const row = await queryOne<{ task_id: string | number }>(
      'SELECT task_id FROM task_runs WHERE id = ?',
      [runId]
    )
    if (row) this.emit('task:updated', String(row.task_id))
  }

  /** Closes a durable human-review checkpoint before a new execute run starts. */
  async resumePausedTaskRun(runId: string): Promise<boolean> {
    const result = await execute(
      "UPDATE task_runs SET status = 'completed', completed_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'paused'",
      [runId]
    )
    if (result.affectedRows === 0) return false

    const row = await queryOne<{ task_id: string | number }>(
      'SELECT task_id FROM task_runs WHERE id = ?',
      [runId]
    )
    if (row) this.emit('task:updated', String(row.task_id))
    return true
  }

  /**
   * 更新运行实例结果
   */
  async updateTaskRunResult(runId: string, result: Record<string, unknown>): Promise<void> {
    await execute('UPDATE task_runs SET result = ? WHERE id = ?', [JSON.stringify(result), runId])
  }

  /**
   * 获取任务的所有运行实例
   */
  async getTaskRuns(taskId: string): Promise<
    {
      id: string
      taskId: string
      runType: string
      status: string
      agentRole: string
      result: Record<string, unknown> | null
      errorMessage: string | null
      startedAt: Date
      completedAt: Date | null
    }[]
  > {
    const rows = await query<Record<string, unknown>>(
      'SELECT * FROM task_runs WHERE task_id = ? ORDER BY started_at DESC, id DESC',
      [taskId]
    )
    return rows.map(row => ({
      id: String(row.id),
      taskId: String(row.task_id),
      runType: row.run_type as string,
      status: row.status as string,
      agentRole: row.agent_role as string,
      result: this.safeJsonParse(row.result, null),
      errorMessage: (row.error_message as string) || null,
      startedAt: new Date(row.started_at as string),
      completedAt: row.completed_at ? new Date(row.completed_at as string) : null,
    }))
  }

  /** 获取可停止的运行实例（正在运行或等待人工决策）。 */
  async getActiveTaskRuns(taskId?: string): Promise<
    {
      id: string
      taskId: string
      runType: string
      agentRole: string
    }[]
  > {
    let sql =
      "SELECT id, task_id, run_type, agent_role FROM task_runs WHERE status IN ('running', 'paused')"
    const params: unknown[] = []
    if (taskId) {
      sql += ' AND task_id = ?'
      params.push(taskId)
    }
    const rows = await query<Record<string, unknown>>(sql, params)
    return rows.map(row => ({
      id: String(row.id),
      taskId: String(row.task_id),
      runType: row.run_type as string,
      agentRole: row.agent_role as string,
    }))
  }
}

// 导出单例
export const sessionManager = new SessionManager()
