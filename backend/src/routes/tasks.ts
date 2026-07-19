/**
 * 任务路由
 *
 * 提供任务管理的 REST API
 */

import { Router, Request, Response } from 'express'
import { existsSync, realpathSync, statSync } from 'fs'
import { sessionManager } from '../services/session/session-manager.js'
import { orchestrator } from '../services/session/agent-orchestrator.js'
import { success, error } from '../utils/result.js'
import { isValidProjectPath } from '../utils/paths.js'
import { getSafeErrorMessage } from '../utils/http.js'
import type {
  CodeIssue,
  FinalPlan,
  HumanApproval,
  TaskSession,
  TaskStatus,
} from '../types/session.js'
import {
  countCharacters,
  getContentLimits,
  getTextLimitError,
} from '../services/content-limit-service.js'
import { getTaskMonitoring } from '../services/agent-invocation-service.js'

const router = Router()

// ============================================================
// 输入验证辅助函数
// ============================================================

/** 验证任务 ID 格式（BIGINT） */
export function isValidTaskId(id: string): boolean {
  if (!/^\d{1,19}$/.test(id)) return false
  const value = BigInt(id)
  return value > 0n && value <= 9223372036854775807n
}

/** 验证状态值是否合法 */
export const VALID_STATUSES: TaskStatus[] = [
  'planning',
  'plan_ready',
  'approved',
  'executing',
  'reviewing',
  'awaiting_acceptance',
  'completed',
  'failed',
  'cancelled',
]
export function isValidStatus(status: string): status is TaskStatus {
  return VALID_STATUSES.includes(status as TaskStatus)
}

export const VALID_RETRY_MODES = ['current', 'rollback', 'clean'] as const
export type RetryMode = (typeof VALID_RETRY_MODES)[number]

export function isValidRetryMode(value: unknown): value is RetryMode {
  return typeof value === 'string' && (VALID_RETRY_MODES as readonly string[]).includes(value)
}

export const EXECUTION_START_STATUSES: TaskStatus[] = [
  'approved',
  'reviewing',
  'awaiting_acceptance',
  'failed',
]

export function canStartExecutionFromStatus(status: TaskStatus): boolean {
  return EXECUTION_START_STATUSES.includes(status)
}

interface CreateTaskBody {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface ImportedTaskData {
  name: string
  requirement: string
  description?: string
  autoExecute?: boolean
  ultracode?: boolean
  workflow?: boolean
  projectName?: string
  projectPath?: string
  branch?: string
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isFinalPlan(value: unknown): value is FinalPlan {
  return (
    isRecord(value) &&
    typeof value.content === 'string' &&
    isStringArray(value.adoptedSuggestions) &&
    isStringArray(value.rejectedSuggestions)
  )
}

function parseHumanApproval(value: unknown): HumanApproval | null {
  if (!isRecord(value) || typeof value.approved !== 'boolean') return null
  if (value.feedback !== undefined && typeof value.feedback !== 'string') return null
  const timestamp = new Date(
    typeof value.timestamp === 'string' || value.timestamp instanceof Date
      ? value.timestamp
      : Date.now()
  )
  if (Number.isNaN(timestamp.getTime())) return null
  return {
    approved: value.approved,
    ...(typeof value.feedback === 'string' ? { feedback: value.feedback } : {}),
    timestamp,
  }
}

function invalidOptionalString(
  body: Record<string, unknown>,
  key: string,
  maxLength: number
): boolean {
  const value = body[key]
  return value !== undefined && (typeof value !== 'string' || countCharacters(value) > maxLength)
}

export function validateCreateTaskBody(value: unknown): string | null {
  const limits = getContentLimits().taskFields
  if (!isRecord(value)) return 'Request body must be an object'
  if (typeof value.name !== 'string' || !value.name.trim()) return 'name is required'
  if (value.name.length > 255) return 'name must be at most 255 characters'
  if (typeof value.requirement !== 'string' || !value.requirement.trim()) {
    return 'requirement is required'
  }
  const requirementLimitError = getTextLimitError(
    'requirement',
    value.requirement,
    limits.requirementChars
  )
  if (requirementLimitError) return requirementLimitError

  for (const [key, maxLength] of [
    ['description', limits.descriptionChars],
    ['projectName', 255],
    ['projectPath', 500],
    ['branch', 100],
  ] as const) {
    if (invalidOptionalString(value, key, maxLength)) {
      return `${key} must be a string of at most ${maxLength} characters`
    }
  }
  for (const key of ['autoExecute', 'ultracode', 'workflow'] as const) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') {
      return `${key} must be boolean`
    }
  }
  if (
    value.autoExecute === true &&
    (typeof value.projectPath !== 'string' || !value.projectPath.trim())
  ) {
    return 'projectPath is required when autoExecute is enabled'
  }
  return null
}

function isExistingAllowedProjectPath(projectPath?: string): projectPath is string {
  return Boolean(
    projectPath &&
    isValidProjectPath(projectPath) &&
    existsSync(projectPath) &&
    statSync(projectPath).isDirectory()
  )
}

export function buildTaskChatPrompt(task: TaskSession, message: string): string {
  const completeContext = task.messages
    .map(item => `${item.role}/${item.type}: ${item.content}`)
    .join('\n\n')

  return `请在只读模式下回复用户，不要修改任何文件。

任务需求：
${task.requirement}

任务状态：${task.status}

当前最终方案：
${task.finalPlan?.content || '尚无最终方案'}

最近对话：
${completeContext || '无'}

用户当前消息：
${message}

请结合工作目录中的实际代码和以上上下文回答。`
}

interface ReviewResumeRun {
  id: string
  runType: string
  status: string
}

export function getReviewResumeState(
  task: Pick<TaskSession, 'codeReviews'>,
  runs: ReviewResumeRun[]
): {
  pausedRun?: ReviewResumeRun
  currentIssues: CodeIssue[]
  unresolved: CodeIssue[]
} {
  const pausedRun = runs.find(run => run.status === 'paused' && run.runType === 'execute')
  const currentIssues = pausedRun
    ? task.codeReviews
        .filter(review => review.runId === pausedRun.id)
        .flatMap(review => review.issues)
        .filter(issue => issue.source !== 'verification')
    : []
  const unresolved = currentIssues.filter(
    issue => issue.decision !== 'adopted' && issue.decision !== 'rejected'
  )
  return { pausedRun, currentIssues, unresolved }
}

// ============================================================
// 任务 CRUD
// ============================================================

/**
 * GET /tasks - 获取任务列表（支持分页）
 *
 * Query 参数：
 * - status: 按状态筛选
 * - projectPath: 按项目路径筛选
 * - search: 按名称或描述搜索
 * - page: 页码（默认 1）
 * - limit: 每页数量（默认 20，最大 100）
 * - summary: 是否返回摘要模式（默认 true）
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const getQueryString = (value: unknown): string | undefined => {
      if (value === undefined) return undefined
      if (typeof value === 'string') return value
      if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
      return undefined
    }
    const status = getQueryString(req.query.status)
    const projectPath = getQueryString(req.query.projectPath)
    const search = getQueryString(req.query.search)
    if (
      (req.query.status !== undefined && status === undefined) ||
      (req.query.projectPath !== undefined && projectPath === undefined) ||
      (req.query.search !== undefined && search === undefined)
    ) {
      res.status(400).json(error('status, projectPath, and search must be strings'))
      return
    }
    const page = Math.max(1, parseInt(req.query.page as string) || 1)
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20))
    const summary = req.query.summary !== 'false'

    // 验证 status 参数
    if (status && !isValidStatus(status)) {
      res.status(400).json(error(`Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}`))
      return
    }
    if (projectPath && projectPath.length > 500) {
      res.status(400).json(error('projectPath must be at most 500 characters'))
      return
    }
    if (search && search.length > 200) {
      res.status(400).json(error('search must be at most 200 characters'))
      return
    }

    if (summary) {
      // 摘要模式：分页返回，不包含完整消息
      const result = await sessionManager.listTasksPaginated({
        status: status as TaskStatus | undefined,
        projectPath,
        search,
        page,
        limit,
      })
      res.json(success(result))
    } else {
      // 完整模式：返回所有任务（向后兼容）
      const tasks = await sessionManager.listTasks(status as TaskStatus | undefined)
      res.json(success(tasks))
    }
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to fetch tasks')))
  }
})

/**
 * GET /tasks/:id - 获取任务详情
 */
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    // 验证任务 ID 格式
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }
    res.json(success(task))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to fetch task')))
  }
})

/**
 * POST /tasks - 创建新任务
 */
router.post('/', async (req: Request, res: Response) => {
  try {
    const validationError = validateCreateTaskBody(req.body)
    if (validationError) {
      res.status(400).json(error(validationError))
      return
    }

    const {
      name,
      description,
      requirement,
      autoExecute,
      ultracode,
      workflow,
      projectName,
      projectPath,
      branch,
    } = req.body as CreateTaskBody

    const normalizedProjectPath = projectPath?.trim() || undefined

    // 验证 projectPath 路径安全性
    if (!isValidProjectPath(normalizedProjectPath)) {
      res.status(400).json(error('Invalid project path. Path must be within allowed directories.'))
      return
    }
    if (
      normalizedProjectPath &&
      (!existsSync(normalizedProjectPath) || !statSync(normalizedProjectPath).isDirectory())
    ) {
      res.status(400).json(error('Project path must be an existing directory'))
      return
    }
    const canonicalProjectPath = normalizedProjectPath
      ? realpathSync.native(normalizedProjectPath)
      : undefined

    const task = await sessionManager.createTask(
      name.trim(),
      requirement.trim(),
      description?.trim() || undefined,
      autoExecute ?? false,
      ultracode ?? false,
      workflow ?? false,
      projectName?.trim() || undefined,
      canonicalProjectPath,
      branch?.trim() || undefined
    )
    res.status(201).json(success(task))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to create task')))
  }
})

/**
 * DELETE /tasks/:id - 删除任务
 */
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    // 验证任务 ID 格式
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }
    const activeRuns = await sessionManager.getActiveTaskRuns(taskId)
    if (
      orchestrator.isTaskActive(taskId) ||
      activeRuns.length > 0 ||
      ['executing', 'reviewing'].includes(task.status)
    ) {
      res.status(409).json(error('Active task cannot be deleted. Stop it first.'))
      return
    }

    await sessionManager.deleteTask(taskId)
    res.json(success({ deleted: true }))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to delete task')))
  }
})

// ============================================================
// 方案阶段操作
// ============================================================

/**
 * POST /tasks/:id/plan - A 生成方案
 */
router.post('/:id/plan', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    // 验证任务 ID 格式
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    const retryingFailedPlan = task.status === 'failed' && !task.finalPlan
    if (task.status !== 'planning' && !retryingFailedPlan) {
      res.status(400).json(error('Task is not in planning phase and has no failed plan to retry'))
      return
    }

    if (orchestrator.isTaskActive(taskId)) {
      res.status(409).json(error('Task already has an active run'))
      return
    }

    if (retryingFailedPlan) {
      const reset = await sessionManager.transitionStatus(taskId, ['failed'], 'planning')
      if (!reset) {
        res.status(409).json(error('Task status changed before plan retry could start'))
        return
      }
      await sessionManager.addMessage(taskId, 'system', 'action', '重新开始失败的方案生成...')
    }

    // 异步执行方案循环，失败时标记 failed
    let completion: Promise<void>
    try {
      completion = orchestrator.startPlanLoop(taskId)
    } catch (err) {
      if (retryingFailedPlan) {
        await sessionManager.transitionStatus(taskId, ['planning'], 'failed')
      }
      throw err
    }
    completion.catch(async err => {
      console.error('[Tasks] Plan loop failed:', err)
      try {
        await sessionManager.addMessage(
          taskId,
          'system',
          'action',
          `方案生成失败: ${err instanceof Error ? err.message : String(err)}`
        )
        await sessionManager.transitionStatus(taskId, ['planning'], 'failed')
      } catch (e) {
        console.error('[Tasks] Failed to update task status after plan loop error:', e)
      }
    })

    res.json(success({ message: 'Plan generation started' }))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to start plan generation')))
  }
})

/**
 * POST /tasks/:id/stop - 停止任务执行
 */
router.post('/:id/stop', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    // 验证任务 ID 格式
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }
    const activeRuns = await sessionManager.getActiveTaskRuns(taskId)
    if (
      !orchestrator.isTaskActive(taskId) &&
      activeRuns.length === 0 &&
      task.status !== 'reviewing'
    ) {
      res.status(409).json(error('Task has no active run'))
      return
    }

    await sessionManager.addMessage(taskId, 'system', 'action', '正在停止任务...')
    await orchestrator.stopTask(taskId)
    await sessionManager.addMessage(taskId, 'system', 'action', '任务已取消，Agent 子进程已终止')
    res.json(success({ message: 'Task cancelled' }))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to stop task')))
  }
})

/**
 * POST /tasks/:id/approve - 人工确认方案
 */
router.post('/:id/approve', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    // 验证任务 ID 格式
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const body = isRecord(req.body) ? req.body : {}
    const { approved, feedback } = body

    if (typeof approved !== 'boolean') {
      res.status(400).json(error('approved must be boolean'))
      return
    }
    const feedbackLimit = getContentLimits().taskFields.feedbackChars
    if (feedback !== undefined && typeof feedback !== 'string') {
      res.status(400).json(error('feedback must be a string'))
      return
    }
    const feedbackLimitError =
      typeof feedback === 'string' ? getTextLimitError('feedback', feedback, feedbackLimit) : null
    if (feedbackLimitError) {
      res.status(400).json(error(feedbackLimitError))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    // 状态校验：只有 plan_ready 状态才能审批
    if (task.status !== 'plan_ready') {
      res.status(400).json(error('Task is not in plan_ready phase'))
      return
    }

    if (approved && task.autoExecute && !isExistingAllowedProjectPath(task.projectPath)) {
      res.status(400).json(error('Auto-execution requires an existing allowed project path'))
      return
    }

    const approvalSaved = await sessionManager.saveHumanApproval(taskId, {
      approved,
      feedback: typeof feedback === 'string' ? feedback.trim() : undefined,
      timestamp: new Date(),
    })
    if (!approvalSaved) {
      res.status(409).json(error('Task status changed before approval was saved'))
      return
    }

    if (approved) {
      // 批准：状态已由 saveHumanApproval 改为 approved
      // 若开启自动执行，立即启动执行循环；否则等待用户手动 /execute
      orchestrator.emit('plan:approved', taskId)
      if (task.autoExecute) {
        const transitioned = await sessionManager.transitionStatus(
          taskId,
          ['approved'],
          'executing'
        )
        if (!transitioned) {
          res.status(409).json(error('Task status changed before execution could start'))
          return
        }
        let completion: Promise<void>
        try {
          completion = orchestrator.startDevelopmentLoop(taskId, task.projectPath)
        } catch (err) {
          await sessionManager.transitionStatus(taskId, ['executing'], 'approved')
          throw err
        }
        completion.catch(async err => {
          console.error('[Tasks] Auto-execute after approval failed:', err)
          await sessionManager
            .transitionStatus(taskId, ['executing', 'reviewing'], 'failed')
            .catch(() => {})
          try {
            await sessionManager.addMessage(
              taskId,
              'system',
              'action',
              `执行失败: ${err.message || '未知错误'}`
            )
          } catch {
            // ignore message error
          }
        })
      }
    } else {
      // 拒绝：将反馈送回 A，重新进入方案循环
      await sessionManager.addMessage(
        taskId,
        'human',
        'action',
        `拒绝方案：${(typeof feedback === 'string' && feedback.trim()) || '无具体反馈'}`
      )
      await sessionManager.addMessage(
        taskId,
        'system',
        'action',
        '方案被拒绝，A 将根据反馈重新生成方案...'
      )

      // 异步执行新一轮方案循环，失败时标记 failed
      orchestrator.startPlanLoop(taskId).catch(async err => {
        console.error('[Tasks] Plan loop failed after rejection:', err)
        try {
          await sessionManager.addMessage(
            taskId,
            'system',
            'action',
            `方案重新生成失败: ${err instanceof Error ? err.message : String(err)}`
          )
          await sessionManager.transitionStatus(taskId, ['planning'], 'failed')
        } catch (e) {
          console.error('[Tasks] Failed to update task status:', e)
        }
      })
    }

    res.json(success({ approved, feedback }))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to approve task')))
  }
})

// ============================================================
// 执行阶段操作
// ============================================================

/**
 * POST /tasks/:id/execute - 开始执行
 */
router.post('/:id/execute', async (req: Request, res: Response) => {
  let reservationHeld = false
  let reservedTaskId: string | undefined
  let pausedRunId: string | undefined
  let reviewDecisionMessage: string | undefined
  try {
    const taskId = req.params.id as string

    // 验证任务 ID 格式
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    // 人工模式必须先批准方案；失败任务可按选择的模式重试。
    if (!canStartExecutionFromStatus(task.status)) {
      res
        .status(400)
        .json(
          error(
            `Task is in ${task.status} phase, expected approved, reviewing, awaiting_acceptance, or failed`
          )
        )
      return
    }

    if (task.status === 'failed' && !task.finalPlan) {
      res.status(409).json(error('Task failed during planning; retry plan generation first'))
      return
    }

    if (!isExistingAllowedProjectPath(task.projectPath)) {
      res.status(400).json(error('Execution requires an existing allowed project path'))
      return
    }

    if (orchestrator.isTaskActive(taskId)) {
      res.status(409).json(error('Task already has an active run'))
      return
    }

    const rawRetryMode = (req.body as { retryMode?: unknown } | undefined)?.retryMode
    if (rawRetryMode !== undefined && !isValidRetryMode(rawRetryMode)) {
      res
        .status(400)
        .json(error(`Invalid retryMode. Must be one of: ${VALID_RETRY_MODES.join(', ')}`))
      return
    }
    if (task.status !== 'failed' && rawRetryMode !== undefined && rawRetryMode !== 'current') {
      res.status(400).json(error('rollback and clean retry modes are only valid for failed tasks'))
      return
    }
    const requestedRetryMode: RetryMode = rawRetryMode || 'current'
    let effectiveRetryMode: RetryMode | '' =
      task.status === 'reviewing' ? 'current' : requestedRetryMode

    if (task.status === 'reviewing') {
      const runs = await sessionManager.getTaskRuns(taskId)
      const { pausedRun, currentIssues, unresolved } = getReviewResumeState(task, runs)
      if (!pausedRun) {
        res
          .status(409)
          .json(error('Review pause record is missing; recover the task before resuming'))
        return
      }
      if (currentIssues.length === 0) {
        res.status(409).json(error('No review issues were found for the paused run'))
        return
      }
      if (unresolved.length > 0) {
        res
          .status(409)
          .json(error(`${unresolved.length} review issue(s) still require adopt/reject decisions`))
        return
      }
      pausedRunId = pausedRun.id
      reviewDecisionMessage = `人工决策完成：采纳 ${currentIssues.filter(i => i.decision === 'adopted').length} 个，拒绝 ${currentIssues.filter(i => i.decision === 'rejected').length} 个。开始新的修复运行实例。`
    }

    try {
      orchestrator.reserveDevelopmentRun(taskId, task.projectPath)
      reservationHeld = true
      reservedTaskId = taskId
    } catch (err) {
      res.status(409).json(error(err instanceof Error ? err.message : 'Project is already active'))
      return
    }

    // failed 重试：根据 retryMode 决定不同策略
    if (task.status === 'failed') {
      const retryMode = requestedRetryMode
      const { getGitStatus, rollbackToBase, verifyTaskBranch } =
        await import('../services/git-service.js')

      if (retryMode === 'rollback' || retryMode === 'clean') {
        // 回滚前校验分支 + baseCommit
        if (!task.baseCommit || !task.projectPath) {
          orchestrator.releaseRunReservation(taskId)
          reservationHeld = false
          res.status(400).json(error('Task has no base commit or project path, cannot rollback'))
          return
        }

        const check = verifyTaskBranch(task.projectPath, taskId, task.baseCommit)
        if (!check.ok) {
          const status = getGitStatus(task.projectPath)
          const canReinitialize =
            status.isRepo && status.branch === (task.branch || 'main') && !status.isDirty
          if (!canReinitialize) {
            orchestrator.releaseRunReservation(taskId)
            reservationHeld = false
            res.status(400).json(error(check.error || 'Branch verification failed'))
            return
          }
          effectiveRetryMode = ''
        } else {
          const rollbackResult = rollbackToBase(task.projectPath, task.baseCommit, true)
          if (!rollbackResult.success) {
            orchestrator.releaseRunReservation(taskId)
            reservationHeld = false
            res.status(400).json(error(rollbackResult.error || 'Rollback failed'))
            return
          }
          await sessionManager.addMessage(taskId, 'system', 'action', '⏪ 已回滚到基准 commit')
        }
      } else if (!task.baseCommit || !task.projectPath) {
        effectiveRetryMode = ''
      } else {
        const check = verifyTaskBranch(task.projectPath, taskId, task.baseCommit)
        if (!check.ok) {
          const status = getGitStatus(task.projectPath)
          if (status.isRepo && status.branch === (task.branch || 'main') && !status.isDirty) {
            effectiveRetryMode = ''
          } else {
            orchestrator.releaseRunReservation(taskId)
            reservationHeld = false
            res.status(400).json(error(check.error || 'Task branch cannot be continued safely'))
            return
          }
        }
      }

      if (!effectiveRetryMode) {
        await sessionManager.addMessage(
          taskId,
          'system',
          'action',
          '🔄 上次执行在任务分支创建前失败；基础分支干净，将重新初始化严格分支环境。'
        )
      } else if (retryMode === 'clean') {
        // 干净重试只清理工作区；历史运行、审查和 token 记录必须保留审计链。
        await sessionManager.addMessage(
          taskId,
          'system',
          'action',
          '🆕 干净重试：工作区已回到基准 commit；历史执行与审查记录已保留，将创建新的运行实例...'
        )
      } else if (retryMode === 'rollback') {
        await sessionManager.addMessage(taskId, 'system', 'action', '⏪ 回滚后重试：将继续执行...')
      } else {
        // current 模式：保留现场
        await sessionManager.addMessage(
          taskId,
          'system',
          'action',
          '🔄 继续修复：保留当前变更继续执行...'
        )
      }
    }

    const previousStatus = task.status
    const transitioned = await sessionManager.transitionStatus(
      taskId,
      [previousStatus],
      'executing'
    )
    if (!transitioned) {
      orchestrator.releaseRunReservation(taskId)
      reservationHeld = false
      res.status(409).json(error('Task status changed before execution could start'))
      return
    }

    if (pausedRunId !== undefined) {
      const resumed = await sessionManager.resumePausedTaskRun(pausedRunId)
      if (!resumed) {
        await sessionManager.transitionStatus(taskId, ['executing'], 'reviewing')
        orchestrator.releaseRunReservation(taskId)
        reservationHeld = false
        res.status(409).json(error('Review pause was already resumed or cancelled'))
        return
      }
      if (reviewDecisionMessage) {
        await sessionManager.addMessage(taskId, 'system', 'action', reviewDecisionMessage)
      }
    } else if (previousStatus === 'awaiting_acceptance') {
      await sessionManager.addMessage(
        taskId,
        'system',
        'action',
        '人工最终验收要求继续修改：保留任务分支现场，启动新的修复运行实例。'
      )
    }

    // 异步执行开发循环，失败时更新状态（传入 retryMode 让执行循环区分重试策略）
    const retryMode = effectiveRetryMode
    let completion: Promise<void>
    try {
      completion = orchestrator.runReservedDevelopmentLoop(taskId, retryMode || undefined)
      reservationHeld = false
    } catch (err) {
      orchestrator.releaseRunReservation(taskId)
      reservationHeld = false
      await sessionManager.transitionStatus(taskId, ['executing'], previousStatus)
      res.status(409).json(error(err instanceof Error ? err.message : 'Task could not be started'))
      return
    }
    completion.catch(async err => {
      console.error('[Tasks] Execution loop failed:', err)
      try {
        await sessionManager.addMessage(
          taskId,
          'system',
          'action',
          `执行失败: ${err instanceof Error ? err.message : String(err)}`
        )
        // 异常失败必须落到 failed，让任务可重试
        await sessionManager.transitionStatus(
          taskId,
          ['approved', 'executing', 'reviewing', 'failed'],
          'failed'
        )
      } catch (e) {
        console.error('[Tasks] Failed to update task status after execution error:', e)
      }
    })

    res.json(success({ message: 'Execution started' }))
  } catch (err: unknown) {
    if (reservationHeld && reservedTaskId) {
      orchestrator.releaseRunReservation(reservedTaskId)
    }
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to start execution')))
  }
})

/**
 * POST /tasks/:id/guidance - 持久化执行阶段人工指导
 */
router.post('/:id/guidance', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const guidance = isRecord(req.body) ? req.body.guidance : undefined
    if (typeof guidance !== 'string' || !guidance.trim()) {
      res.status(400).json(error('guidance must be a non-empty string'))
      return
    }
    const guidanceLimitError = getTextLimitError(
      'guidance',
      guidance,
      getContentLimits().taskFields.feedbackChars
    )
    if (guidanceLimitError) {
      res.status(400).json(error(guidanceLimitError))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }
    if (
      !['approved', 'executing', 'reviewing', 'failed', 'awaiting_acceptance'].includes(task.status)
    ) {
      res.status(409).json(error(`Execution guidance is unavailable in ${task.status} phase`))
      return
    }

    const message = await sessionManager.addMessage(taskId, 'human', 'action', guidance.trim(), {
      action: 'execution-guidance',
    })
    res.json(
      success({
        message,
        appliesAt: orchestrator.isTaskActive(taskId) ? 'next-agent-boundary' : 'next-execution',
      })
    )
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to save execution guidance')))
  }
})

/**
 * POST /tasks/:id/chat - 与 A 对话
 */
router.post('/:id/chat', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    // 验证任务 ID 格式
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const message = isRecord(req.body) ? req.body.message : undefined

    if (typeof message !== 'string' || !message.trim()) {
      res.status(400).json(error('message must be a non-empty string'))
      return
    }
    const messageLimitError = getTextLimitError(
      'message',
      message,
      getContentLimits().taskFields.chatMessageChars
    )
    if (messageLimitError) {
      res.status(400).json(error(messageLimitError))
      return
    }
    const normalizedMessage = message.trim()

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    if (orchestrator.isTaskActive(taskId)) {
      res.status(409).json(error('Chat is unavailable while the task has an active run'))
      return
    }

    // 获取 A Agent（使用任务级配置）
    const agentA = await orchestrator.getAgentForTask('A', taskId)
    if (!agentA) {
      res.status(500).json(error('Agent A not registered or disabled for this task'))
      return
    }

    // 验证 projectPath 安全性
    if (task.projectPath && !isValidProjectPath(task.projectPath)) {
      res.status(400).json(error('Invalid project path'))
      return
    }

    // 通过所有前置检查后再持久化用户消息。
    await sessionManager.addUserMessage(taskId, normalizedMessage)

    const prompt = buildTaskChatPrompt(task, normalizedMessage)
    void (async () => {
      try {
        const result = await agentA.execute(prompt, {
          sessionId: taskId,
          taskId,
          workingDirectory: task.projectPath,
          readOnly: true,
          invocation: {
            phase: 'task_chat',
            iteration: task.currentIteration,
            sourceRoles: ['human'],
          },
        })
        if (result.success && result.content) {
          await sessionManager.addMessage(taskId, 'A', 'action', result.content)
        } else {
          await sessionManager.addMessage(
            taskId,
            'system',
            'action',
            `A 回复失败: ${result.error || '无输出'}`
          )
        }
      } catch (err) {
        console.error('[Tasks] Chat with A failed:', err)
        try {
          await sessionManager.addMessage(
            taskId,
            'system',
            'action',
            `与 A 对话失败: ${err instanceof Error ? err.message : String(err)}`
          )
        } catch (messageError) {
          console.error('[Tasks] Failed to persist chat error:', messageError)
        }
      }
    })()

    res.json(success({ message: 'Message sent to A' }))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to send message')))
  }
})

/**
 * POST /tasks/:id/complete - 标记任务完成
 */
router.post('/:id/complete', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    // 验证任务 ID 格式
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    // 状态校验：awaiting_acceptance → completed（人工验收通过）
    if (task.status !== 'awaiting_acceptance') {
      res.status(400).json(error(`Task is in ${task.status} phase, expected awaiting_acceptance`))
      return
    }

    const completed = await sessionManager.completeTask(taskId)
    if (!completed) {
      res.status(409).json(error('Task status changed before completion'))
      return
    }

    await sessionManager.addMessage(taskId, 'system', 'action', '✅ 人工验收通过，任务完成。')

    res.json(success({ completed: true }))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to complete task')))
  }
})

// ============================================================
// 审查决策
// ============================================================

/**
 * POST /tasks/:id/review-decision - 对审查建议标记采纳/拒绝/稍后
 *
 * Body:
 * - reviewIndex: codeReviews 数组中的索引
 * - issueIndex: issues 数组中的索引
 * - decision: 'adopted' | 'rejected' | 'deferred'
 * - comment: 可选的决策说明
 */
router.post('/:id/review-decision', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const body = isRecord(req.body) ? req.body : {}
    const { reviewId, issueId, reviewIndex, issueIndex, decision, comment } = body

    const hasStableIds = typeof reviewId === 'string' && typeof issueId === 'string'
    const hasLegacyIndexes =
      Number.isInteger(reviewIndex) &&
      Number(reviewIndex) >= 0 &&
      Number.isInteger(issueIndex) &&
      Number(issueIndex) >= 0
    if ((!hasStableIds && !hasLegacyIndexes) || !decision) {
      res.status(400).json(error('reviewId/issueId (or legacy indexes) and decision are required'))
      return
    }

    const validDecisions = ['adopted', 'rejected', 'deferred'] as const
    if (
      typeof decision !== 'string' ||
      !validDecisions.includes(decision as (typeof validDecisions)[number])
    ) {
      res.status(400).json(error('decision must be adopted, rejected, or deferred'))
      return
    }
    const normalizedDecision = decision as (typeof validDecisions)[number]
    if (comment !== undefined && typeof comment !== 'string') {
      res.status(400).json(error('comment must be a string'))
      return
    }
    const commentLimitError =
      typeof comment === 'string'
        ? getTextLimitError(
            'comment',
            comment,
            getContentLimits().taskFields.reviewDecisionCommentChars
          )
        : null
    if (commentLimitError) {
      res.status(400).json(error(commentLimitError))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }
    if (task.status !== 'reviewing') {
      res.status(409).json(error('Review decisions are only accepted while the task is reviewing'))
      return
    }

    const resolvedReviewIndex: number = hasStableIds
      ? task.codeReviews.findIndex(review => review.id === reviewId)
      : Number(reviewIndex)
    const resolvedIssueIndex: number = hasStableIds
      ? task.codeReviews[resolvedReviewIndex]?.issues.findIndex(issue => issue.id === issueId)
      : Number(issueIndex)

    if (
      resolvedReviewIndex < 0 ||
      resolvedIssueIndex < 0 ||
      !task.codeReviews[resolvedReviewIndex]?.issues[resolvedIssueIndex]
    ) {
      res.status(404).json(error('Review issue not found'))
      return
    }

    // 回写决策到 issue
    const review = task.codeReviews[resolvedReviewIndex]
    const issue = review.issues[resolvedIssueIndex]
    const runs = await sessionManager.getTaskRuns(taskId)
    const { pausedRun } = getReviewResumeState(task, runs)
    if (!pausedRun || review.runId !== pausedRun.id) {
      res.status(409).json(error('Review issue does not belong to the current paused run'))
      return
    }
    if (issue.source === 'verification') {
      res.status(409).json(error('Verification gate decisions cannot be changed manually'))
      return
    }
    const normalizedComment = typeof comment === 'string' ? comment.trim() : undefined
    if (review.id && issue.id) {
      await sessionManager.updateIssueDecisionById(
        taskId,
        review.id,
        issue.id,
        normalizedDecision,
        normalizedComment
      )
    } else {
      await sessionManager.updateIssueDecision(
        taskId,
        resolvedReviewIndex,
        resolvedIssueIndex,
        normalizedDecision,
        normalizedComment
      )
    }

    // 保存决策消息
    const decisionLabel =
      normalizedDecision === 'adopted'
        ? '采纳'
        : normalizedDecision === 'rejected'
          ? '拒绝'
          : '稍后'
    await sessionManager.addMessage(
      taskId,
      'human',
      'decision',
      `${decisionLabel} [${issue.severity}] ${issue.description}${normalizedComment ? `: ${normalizedComment}` : ''}`,
      {
        adopted: normalizedDecision === 'adopted' ? [issue.description] : undefined,
        rejected: normalizedDecision === 'rejected' ? [issue.description] : undefined,
      }
    )

    res.json(
      success({
        decision: normalizedDecision,
        reviewId: review.id,
        issueId: issue.id,
        reviewIndex: resolvedReviewIndex,
        issueIndex: resolvedIssueIndex,
      })
    )
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to save review decision')))
  }
})

// ============================================================
// 任务级 Agent 配置覆盖
// ============================================================

/**
 * PUT /tasks/:id/agent-config - 设置任务级别的 Agent 配置覆盖
 *
 * 用于在任务执行前，覆盖全局 Settings 中的 Agent 默认配置。
 * 例如：禁用 C 角色，或将 B 从 Codex 改为 CodeWhale。
 * 不传则沿用全局默认。
 *
 * Body: TaskAgentConfig[]
 */
router.put('/:id/agent-config', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }
    if (orchestrator.isTaskActive(taskId)) {
      res.status(409).json(error('Agent configuration cannot change during an active run'))
      return
    }

    const configs = req.body as Array<{
      role: string
      name?: string
      provider?: string
      cliPath?: string
      model?: string
      enabled?: boolean
      inheritGlobal?: boolean
    }>

    if (!Array.isArray(configs)) {
      res.status(400).json(error('Body must be an array of agent config objects'))
      return
    }

    const validRoles = ['A', 'B', 'C']
    const validProviders = ['claude-code', 'codex', 'codewhale']
    const seenRoles = new Set<string>()
    if (configs.length === 0) {
      res.status(400).json(error('At least one agent config is required'))
      return
    }
    for (const c of configs) {
      if (!isRecord(c)) {
        res.status(400).json(error('Each agent config must be an object'))
        return
      }
      if (!validRoles.includes(c.role)) {
        res.status(400).json(error(`Invalid role: ${c.role}. Must be A, B, or C`))
        return
      }
      if (seenRoles.has(c.role)) {
        res.status(400).json(error(`Duplicate role: ${c.role}`))
        return
      }
      seenRoles.add(c.role)
      if (c.provider !== undefined && !validProviders.includes(c.provider)) {
        res.status(400).json(error(`Invalid provider: ${c.provider}`))
        return
      }
      if (c.inheritGlobal !== undefined && typeof c.inheritGlobal !== 'boolean') {
        res.status(400).json(error('inheritGlobal must be boolean'))
        return
      }
      if (c.enabled !== undefined && typeof c.enabled !== 'boolean') {
        res.status(400).json(error('enabled must be boolean'))
        return
      }
      for (const key of ['name', 'cliPath', 'model'] as const) {
        if (c[key] !== undefined && typeof c[key] !== 'string') {
          res.status(400).json(error(`${key} must be a string`))
          return
        }
      }
    }

    const enabledByRole = new Map(task.agentConfig.map(config => [config.role, config.enabled]))
    for (const config of configs) {
      if (config.enabled !== undefined)
        enabledByRole.set(config.role as 'A' | 'B' | 'C', config.enabled)
    }
    if (enabledByRole.get('A') === false) {
      res.status(400).json(error('Agent A cannot be disabled for a task'))
      return
    }
    if (enabledByRole.get('B') === false && enabledByRole.get('C') === false) {
      res.status(400).json(error('At least one reviewer (B or C) must remain enabled'))
      return
    }

    // 持久化到 tasks.agent_config JSON 列
    await sessionManager.updateAgentConfig(taskId, configs)

    await sessionManager.addMessage(
      taskId,
      'system',
      'action',
      `Agent 配置已更新：${configs.map(c => `${c.role}=${c.provider || '默认'}`).join(', ')}`
    )

    res.json(success(configs))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to update agent config')))
  }
})

// ============================================================
// 严格分支模式：commit / rollback
// ============================================================

/**
 * POST /tasks/:id/commit - 提交任务分支上的所有变更
 */
router.post('/:id/commit', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    if (!task.projectPath) {
      res.status(400).json(error('Task has no project path'))
      return
    }
    if (orchestrator.isTaskActive(taskId) || ['executing', 'reviewing'].includes(task.status)) {
      res.status(409).json(error('Active task cannot be committed'))
      return
    }

    const { commitChanges, verifyTaskBranch } = await import('../services/git-service.js')

    // 校验当前分支是任务分支
    const branchCheck = verifyTaskBranch(task.projectPath, taskId, task.baseCommit)
    if (!branchCheck.ok) {
      res.status(400).json(error(branchCheck.error || 'Branch verification failed'))
      return
    }

    const requestedMessage = isRecord(req.body) ? req.body.message : undefined
    if (
      requestedMessage !== undefined &&
      (typeof requestedMessage !== 'string' || !requestedMessage.trim())
    ) {
      res.status(400).json(error('message must be a non-empty string'))
      return
    }
    const commitMessageLimitError =
      typeof requestedMessage === 'string'
        ? getTextLimitError(
            'message',
            requestedMessage,
            getContentLimits().taskFields.commitMessageChars
          )
        : null
    if (commitMessageLimitError) {
      res.status(400).json(error(commitMessageLimitError))
      return
    }
    const message =
      typeof requestedMessage === 'string'
        ? requestedMessage.trim()
        : `AI task #${taskId}: ${task.name}`

    const result = commitChanges(task.projectPath, message)
    if (!result.success) {
      res.status(400).json(error(result.error || 'Commit failed'))
      return
    }

    await sessionManager.addMessage(
      taskId,
      'system',
      'action',
      `📝 已提交任务分支 \`${result.currentBranch}\` 的变更（commit: \`${result.headCommit}\`）\n\n提交消息: ${message}`
    )
    res.json(success(result))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to commit')))
  }
})

/**
 * POST /tasks/:id/rollback - 回滚到基准 commit（硬重置，丢弃所有任务变更）
 */
router.post('/:id/rollback', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    if (!task.projectPath) {
      res.status(400).json(error('Task has no project path'))
      return
    }

    if (!task.baseCommit) {
      res.status(400).json(error('Task has no base commit recorded, cannot rollback'))
      return
    }

    if (orchestrator.isTaskActive(taskId) || ['executing', 'reviewing'].includes(task.status)) {
      res.status(409).json(error('Active task cannot be rolled back. Stop it first.'))
      return
    }
    if (task.status === 'completed') {
      res.status(409).json(error('Completed tasks cannot be rolled back'))
      return
    }
    if ((req.body as { confirm?: boolean }).confirm !== true) {
      res.status(400).json(error('confirm=true is required for destructive rollback'))
      return
    }

    const { rollbackToBase, verifyTaskBranch } = await import('../services/git-service.js')

    // 校验当前分支是任务分支
    const branchCheck = verifyTaskBranch(task.projectPath, taskId, task.baseCommit)
    if (!branchCheck.ok) {
      res.status(400).json(error(branchCheck.error || 'Branch verification failed'))
      return
    }

    const result = rollbackToBase(task.projectPath, task.baseCommit, true)
    if (!result.success) {
      res.status(400).json(error(result.error || 'Rollback failed'))
      return
    }

    await sessionManager.addMessage(
      taskId,
      'system',
      'action',
      `⏪ 已回滚到基准 commit \`${task.baseCommit}\`（当前 HEAD: \`${result.headCommit}\`）。所有任务变更已丢弃。`
    )
    await sessionManager.updateStatus(taskId, 'failed')
    res.json(success(result))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to rollback')))
  }
})

// ============================================================
// 运行实例
// ============================================================

/**
 * GET /tasks/:id/runs - 获取任务的运行实例列表
 */
router.get('/:id/runs', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    const runs = await sessionManager.getTaskRuns(taskId)
    res.json(success(runs))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to get task runs')))
  }
})

/** GET /tasks/:id/monitoring - per-run, per-iteration Agent invocation metrics. */
router.get('/:id/monitoring', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }
    if (!(await sessionManager.getTask(taskId))) {
      res.status(404).json(error('Task not found'))
      return
    }
    res.json(success(await getTaskMonitoring(taskId)))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to get task monitoring data')))
  }
})

// ============================================================
// 导出
// ============================================================

/**
 * GET /tasks/:id/export - 导出任务数据（JSON 格式）
 */
router.get('/:id/export', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    const exportData = {
      version: '1.0',
      exportedAt: new Date().toISOString(),
      task: {
        name: task.name,
        description: task.description,
        requirement: task.requirement,
        status: task.status,
        autoExecute: task.autoExecute,
        ultracode: task.ultracode,
        workflow: task.workflow,
        projectName: task.projectName,
        projectPath: task.projectPath,
        branch: task.branch,
      },
      messages: task.messages,
      planVersions: task.planVersions,
      finalPlan: task.finalPlan,
      humanApproval: task.humanApproval,
      executionVersions: task.executionVersions,
      codeReviews: task.codeReviews,
      tokenUsage: task.tokenUsage,
    }

    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Content-Disposition', `attachment; filename="task-${taskId}-export.json"`)
    res.json(success(exportData))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to export task')))
  }
})

/**
 * POST /tasks/import - 导入任务数据（JSON 格式）
 */
router.post('/import', async (req: Request, res: Response) => {
  try {
    if (!isRecord(req.body) || !isRecord(req.body.task)) {
      res.status(400).json(error('task must be an object'))
      return
    }
    const payload = req.body
    const taskData = payload.task as unknown as ImportedTaskData
    const { messages, planVersions, executionVersions, codeReviews } = payload

    const taskValidationError = validateCreateTaskBody(taskData)
    if (taskValidationError) {
      res.status(400).json(error(taskValidationError))
      return
    }

    const finalPlan = payload.finalPlan
    if (finalPlan !== undefined && finalPlan !== null && !isFinalPlan(finalPlan)) {
      res.status(400).json(error('finalPlan has an invalid structure'))
      return
    }
    const humanApproval =
      payload.humanApproval === undefined || payload.humanApproval === null
        ? undefined
        : parseHumanApproval(payload.humanApproval)
    if (payload.humanApproval !== undefined && payload.humanApproval !== null && !humanApproval) {
      res.status(400).json(error('humanApproval has an invalid structure'))
      return
    }

    // 验证导入的 projectPath 路径安全性
    if (taskData.projectPath && !isValidProjectPath(taskData.projectPath)) {
      res.status(400).json(error('Invalid project path. Path must be within allowed directories.'))
      return
    }

    // 创建任务
    const task = await sessionManager.createTask(
      taskData.name,
      taskData.requirement,
      taskData.description,
      taskData.autoExecute,
      taskData.ultracode,
      taskData.workflow,
      taskData.projectName,
      taskData.projectPath,
      taskData.branch
    )

    const taskId = String(task.id)

    // 导入消息
    if (Array.isArray(messages)) {
      for (const msg of messages) {
        await sessionManager.addMessage(taskId, msg.role, msg.type, msg.content, msg.metadata)
      }
    }

    // 导入方案版本
    if (Array.isArray(planVersions)) {
      for (const pv of planVersions) {
        await sessionManager.addPlanVersion(taskId, pv.content)
      }
    }

    // 导入最终方案
    if (finalPlan) {
      await sessionManager.saveFinalPlan(taskId, finalPlan)
    }

    // 导入执行版本
    if (Array.isArray(executionVersions)) {
      for (const ev of executionVersions) {
        await sessionManager.addExecutionVersion(taskId, ev)
      }
    }

    // 导入代码审查
    if (Array.isArray(codeReviews)) {
      for (const cr of codeReviews) {
        await sessionManager.addCodeReview(taskId, cr)
      }
    }

    // 导入人工确认
    if (humanApproval) {
      await sessionManager.saveHumanApproval(taskId, humanApproval)
    }

    res.json(success({ id: taskId, name: taskData.name, imported: true }))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to import task')))
  }
})

// ============================================================
// 日志
// ============================================================

/**
 * GET /tasks/:id/logs - 获取任务操作日志
 */
router.get('/:id/logs', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string

    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }

    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }

    // 从消息中提取日志（system 和 action 类型的消息）
    const logs = task.messages
      .filter(m => m.role === 'system' || m.type === 'action')
      .map(m => ({
        timestamp: m.timestamp,
        role: m.role,
        type: m.type,
        content: m.content,
      }))

    res.json(success(logs))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to get task logs')))
  }
})

export default router
