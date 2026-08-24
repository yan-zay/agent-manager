/**
 * 任务路由
 *
 * 提供任务管理的 REST API
 */

import { Router, Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { existsSync, realpathSync, statSync } from 'fs'
import {
  ProjectOperationConflictError,
  sessionManager
} from '../services/session/session-manager.js'
import { orchestrator } from '../services/session/agent-orchestrator.js'
import { success, error } from '../utils/result.js'
import { isValidProjectPath } from '../utils/paths.js'
import { getErrorStatus, getSafeErrorMessage } from '../utils/http.js'
import type {
  CodeIssue,
  FinalPlan,
  HumanApproval,
  TaskSession,
  TaskStatus,
  TaskPathPolicy,
  VerificationWaiver
} from '../types/session.js'
import {
  countCharacters,
  getContentLimits,
  getTextLimitError
} from '../services/content-limit-service.js'
import {
  getTaskMonitoring,
  listTaskAgentQueueEntries
} from '../services/agent-invocation-service.js'
import { hasAgentInvocationCapacity } from '../services/resource-governor.js'
import {
  getDefaultTaskResourceBudget,
  getTaskResourceBudgetSnapshot,
  listTaskResourceBudgetEvents,
  listTaskWorkspaceArtifactLedger
} from '../services/task-resource-budget-service.js'
import { getRequestId } from '../security/request-context.js'
import {
  listTaskAuditEvents,
  listTaskAuthorizations
} from '../services/task-audit-service.js'
import {
  buildEvidenceManifest,
  collectWorkspaceArtifacts
} from '../services/evidence-bundle-service.js'
import { listTaskLeaseEvidence } from '../services/durable-run-lease-service.js'
import {
  getVerificationProfileProjectPath,
  listTaskVerificationBaselines,
  resolveVerificationProfile
} from '../services/verification-baseline-service.js'
import {
  collectTaskImportedEvidenceArtifacts,
  listTaskImportedEvidence,
  TASK_HISTORY_STORAGE_VERSION
} from '../services/task-history-store.js'
import {
  ImportPackageIntegrityError,
  importTaskAtomically
} from '../services/task-import-service.js'
import {
  evaluateRiskPolicy,
  getActiveRiskPolicy,
  getTaskTemplate,
  listTaskPolicyDecisions,
  normalizeTaskRiskContext,
  type TaskRiskContext
} from '../services/risk-policy-service.js'
import { calculateReviewEfficiency } from '../services/review-efficiency-service.js'
import {
  cleanupTaskWorktree,
  createTaskWorktree,
  getTaskWorktree
} from '../services/task-worktree-service.js'
import {
  logRuntimeError,
  logRuntimeWarning
} from '../services/observability/runtime-log.js'
import {
  MAX_TASK_DEPENDENCIES,
  TaskDependencyConflictError,
  replaceTaskDependencies
} from '../services/task-dependency-service.js'
import { getProviderSelectionContractError } from '../services/agent/provider-registry.js'
import { isCanonicalPositiveBigIntId } from '../utils/positive-bigint-id.js'

const router = Router()

// ============================================================
// 输入验证辅助函数
// ============================================================

/** 验证任务 ID 格式（BIGINT） */
export function isValidTaskId(id: string): boolean {
  return isCanonicalPositiveBigIntId(id)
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
  'cancelled'
]
export function isValidStatus(status: string): status is TaskStatus {
  return VALID_STATUSES.includes(status as TaskStatus)
}

export const VALID_TASK_LIST_ORDERS = ['updated', 'dependency-readiness'] as const
export type TaskListOrder = (typeof VALID_TASK_LIST_ORDERS)[number]

export function isValidTaskListOrder(value: unknown): value is TaskListOrder {
  return (
    typeof value === 'string' &&
    (VALID_TASK_LIST_ORDERS as readonly string[]).includes(value)
  )
}

export function getTaskDependencyIdsValidationError(
  value: unknown,
  taskId?: string
): string | null {
  if (!Array.isArray(value)) return 'dependencyTaskIds must be an array'
  if (value.length > MAX_TASK_DEPENDENCIES) {
    return `dependencyTaskIds may contain at most ${MAX_TASK_DEPENDENCIES} task IDs`
  }
  if (!value.every(item => typeof item === 'string' && isValidTaskId(item))) {
    return 'dependencyTaskIds must contain only positive BIGINT-compatible string IDs'
  }
  if (new Set(value).size !== value.length) return 'dependencyTaskIds must not contain duplicates'
  if (taskId && value.includes(taskId)) return 'A task cannot depend on itself'
  return null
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
  'failed'
]

export function canStartExecutionFromStatus(status: TaskStatus): boolean {
  return EXECUTION_START_STATUSES.includes(status)
}

/**
 * plan_ready 通常必须先由人工批准。唯一例外是已显式开启无人值守执行的任务，
 * 允许从该持久化暂停点恢复，避免服务重启或启动竞争导致任务永久卡住。
 */
export function canStartTaskExecution(
  task: Pick<TaskSession, 'status' | 'autoExecute'>
): boolean {
  return canStartExecutionFromStatus(task.status) || (task.autoExecute && task.status === 'plan_ready')
}

interface CreateTaskBody {
  name: string
  description?: string
  requirement: string
  autoExecute?: boolean
  directExecutionRiskAccepted?: boolean
  ultracode?: boolean
  workflow?: boolean
  projectName?: string
  projectPath?: string
  branch?: string
  pathPolicy?: TaskPathPolicy
  verificationWaiver?: { reason: string; expiresAt: string }
  riskContext?: TaskRiskContext
  templateId?: string
  formStartedAt?: string
  workspaceMode?: 'strict_branch' | 'worktree'
  dependencyTaskIds?: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface ImportedTaskData {
  name: string
  requirement: string
  description?: string
  autoExecute?: boolean
  directExecutionRiskAccepted?: boolean
  ultracode?: boolean
  workflow?: boolean
  projectName?: string
  projectPath?: string
  branch?: string
  pathPolicy?: TaskPathPolicy
  verificationWaiver?: { reason: string; expiresAt: string }
  dependencyTaskIds?: string[]
}

const EMPTY_PATH_POLICY: TaskPathPolicy = { allow: [], deny: [] }

function normalizePolicyPattern(pattern: string): string {
  return pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

export function getTaskPathPolicyValidationError(value: unknown): string | null {
  if (value === undefined) return null
  if (!isRecord(value)) return 'pathPolicy must be an object'
  for (const key of ['allow', 'deny'] as const) {
    const patterns = value[key]
    if (!Array.isArray(patterns)) return `pathPolicy.${key} must be an array`
    if (patterns.length > 50) return `pathPolicy.${key} must contain at most 50 patterns`
    for (const pattern of patterns) {
      if (typeof pattern !== 'string' || !pattern.trim() || pattern.length > 500) {
        return `Each pathPolicy.${key} pattern must be a non-empty string of at most 500 characters`
      }
      const normalized = normalizePolicyPattern(pattern)
      if (
        normalized.startsWith('/') ||
        /^[a-zA-Z]:\//.test(normalized) ||
        normalized.split('/').includes('..') ||
        normalized.includes('\0')
      ) {
        return `pathPolicy.${key} patterns must be repository-relative and cannot contain ..`
      }
    }
  }
  return null
}

function normalizeTaskPathPolicy(value: TaskPathPolicy | undefined): TaskPathPolicy {
  if (!value) return { ...EMPTY_PATH_POLICY, allow: [], deny: [] }
  return {
    allow: value.allow.map(normalizePolicyPattern),
    deny: value.deny.map(normalizePolicyPattern)
  }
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
    timestamp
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
    ['templateId', 20],
    ['formStartedAt', 64]
  ] as const) {
    if (invalidOptionalString(value, key, maxLength)) {
      return `${key} must be a string of at most ${maxLength} characters`
    }
  }
  for (const key of [
    'autoExecute',
    'directExecutionRiskAccepted',
    'ultracode',
    'workflow'
  ] as const) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') {
      return `${key} must be boolean`
    }
  }
  if (
    value.workspaceMode !== undefined &&
    value.workspaceMode !== 'strict_branch' &&
    value.workspaceMode !== 'worktree'
  ) {
    return 'workspaceMode must be strict_branch or worktree'
  }
  if (
    value.workspaceMode === 'worktree' &&
    (typeof value.projectPath !== 'string' || value.projectPath.trim().length === 0)
  ) {
    return 'projectPath is required when workspaceMode is worktree'
  }
  const pathPolicyError = getTaskPathPolicyValidationError(value.pathPolicy)
  if (pathPolicyError) return pathPolicyError
  if (value.dependencyTaskIds !== undefined) {
    const dependencyError = getTaskDependencyIdsValidationError(value.dependencyTaskIds)
    if (dependencyError) return dependencyError
  }
  if (value.verificationWaiver !== undefined) {
    if (!isRecord(value.verificationWaiver)) return 'verificationWaiver must be an object'
    const reason = value.verificationWaiver.reason
    if (typeof reason !== 'string' || reason.trim().length < 10 || reason.length > 1000) {
      return 'verificationWaiver.reason must be a string between 10 and 1000 characters'
    }
    const expiresAt = value.verificationWaiver.expiresAt
    const expiryTime = typeof expiresAt === 'string' ? new Date(expiresAt).getTime() : Number.NaN
    const now = Date.now()
    if (
      !Number.isFinite(expiryTime) ||
      expiryTime <= now ||
      expiryTime > now + 30 * 24 * 60 * 60 * 1000
    ) {
      return 'verificationWaiver.expiresAt must be a future ISO timestamp within 30 days'
    }
    if (typeof value.projectPath !== 'string' || !value.projectPath.trim()) {
      return 'verificationWaiver requires projectPath for exact profile scope'
    }
  }
  if (
    value.autoExecute === true &&
    (typeof value.projectPath !== 'string' || !value.projectPath.trim())
  ) {
    return 'projectPath is required when unattended autoExecute is enabled'
  }
  if (value.autoExecute === true && value.directExecutionRiskAccepted !== true) {
    return 'directExecutionRiskAccepted=true is required when unattended autoExecute is enabled'
  }
  if (value.autoExecute === true && value.riskContext === undefined) {
    return 'riskContext is required when unattended autoExecute is enabled'
  }
  if (value.riskContext !== undefined) {
    try {
      normalizeTaskRiskContext(value.riskContext)
    } catch (err: unknown) {
      return err instanceof Error ? err.message : 'riskContext is invalid'
    }
  }
  if (value.templateId !== undefined && !/^\d{1,19}$/.test(String(value.templateId))) {
    return 'templateId must be a positive BIGINT string'
  }
  if (value.formStartedAt !== undefined) {
    const started =
      typeof value.formStartedAt === 'string'
        ? new Date(value.formStartedAt).getTime()
        : Number.NaN
    const now = Date.now()
    if (!Number.isFinite(started) || started > now + 60_000 || started < now - 24 * 60 * 60 * 1000) {
      return 'formStartedAt must be an ISO timestamp within the last 24 hours'
    }
  }
  return null
}

export function normalizeImportedTaskData(value: ImportedTaskData): ImportedTaskData {
  const taskData = { ...value }
  delete taskData.directExecutionRiskAccepted
  delete taskData.verificationWaiver
  delete taskData.dependencyTaskIds
  return { ...taskData, autoExecute: false }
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
        .filter(review => review.runId === pausedRun.id && !review.invalidatedAt)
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
    const orderBy = getQueryString(req.query.orderBy) || 'updated'
    if (
      (req.query.status !== undefined && status === undefined) ||
      (req.query.projectPath !== undefined && projectPath === undefined) ||
      (req.query.search !== undefined && search === undefined) ||
      (req.query.orderBy !== undefined && getQueryString(req.query.orderBy) === undefined)
    ) {
      res.status(400).json(error('status, projectPath, search, and orderBy must be strings'))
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
    if (!isValidTaskListOrder(orderBy)) {
      res
        .status(400)
        .json(error(`Invalid orderBy. Must be one of: ${VALID_TASK_LIST_ORDERS.join(', ')}`))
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
        orderBy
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
    const dependencyState = await sessionManager.getTaskDependencyState(taskId)
    res.json(success({ ...task, dependencyState }))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to fetch task')))
  }
})

/** Read the full, cross-project dependency projection for one composite task. */
router.get('/:id/dependencies', async (req: Request, res: Response) => {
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
    res.json(success(await sessionManager.getTaskDependencyState(taskId)))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to fetch task dependencies')))
  }
})

/** Atomically replace dependency edges; omission/implicit inheritance is intentionally forbidden. */
router.put('/:id/dependencies', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }
    const dependencyTaskIds = isRecord(req.body) ? req.body.dependencyTaskIds : undefined
    const validationError = getTaskDependencyIdsValidationError(dependencyTaskIds, taskId)
    if (validationError) {
      res.status(400).json(error(validationError))
      return
    }
    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }
    const state = await replaceTaskDependencies({
      taskId,
      dependencyTaskIds: dependencyTaskIds as string[],
      actorLabel: 'local-user',
      requestId: getRequestId(res)
    })
    res.json(success(state))
  } catch (err: unknown) {
    if (err instanceof TaskDependencyConflictError) {
      res.status(err.statusCode).json(error(err.message))
      return
    }
    res
      .status(getErrorStatus(err))
      .json(error(getSafeErrorMessage(err, 'Failed to update task dependencies')))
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
      directExecutionRiskAccepted,
      ultracode,
      workflow,
      projectName,
      projectPath,
      branch,
      pathPolicy,
      verificationWaiver,
      riskContext,
      templateId,
      formStartedAt,
      workspaceMode,
      dependencyTaskIds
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
    if (workspaceMode === 'worktree' && !canonicalProjectPath) {
      res.status(400).json(error('A non-empty project path is required for worktree mode'))
      return
    }
    const normalizedPathPolicy = normalizeTaskPathPolicy(pathPolicy)
    const requestId = getRequestId(res)
    if (templateId) {
      const template = await getTaskTemplate(templateId)
      if (!template?.enabled) {
        res.status(400).json(error('Task template does not exist or is disabled'))
        return
      }
    }
    const profile = canonicalProjectPath
      ? await resolveVerificationProfile(canonicalProjectPath)
      : undefined
    let persistedWaiver: VerificationWaiver | null = null
    if (verificationWaiver && canonicalProjectPath) {
      if (!profile) throw new Error('Verification profile could not be resolved')
      if (profile.commands.length > 0) {
        res.status(400).json(
          error('Verification coverage waiver is allowed only when the exact profile has no commands')
        )
        return
      }
      persistedWaiver = {
        id: randomUUID(),
        reason: verificationWaiver.reason.trim(),
        approvedBy: 'human',
        actor: { type: 'human', label: 'local-user' },
        approvedAt: new Date(),
        expiresAt: new Date(verificationWaiver.expiresAt),
        scope: { kind: 'verification-coverage', profileSha256: profile.profileSha256 },
        auditRequestId: requestId
      }
    }

    const policy = await getActiveRiskPolicy()
    const defaultBudget = getDefaultTaskResourceBudget()
    const normalizedRiskContext = riskContext
      ? normalizeTaskRiskContext(riskContext)
      : {
          expectedPaths: normalizedPathPolicy.allow,
          expectedChangedFiles: 0,
          expectedChangedBytes: 0
        }
    const riskDecision = evaluateRiskPolicy(policy, {
      repositoryPath: canonicalProjectPath,
      pathPolicy: normalizedPathPolicy,
      riskContext: normalizedRiskContext,
      verificationCommandCount:
        profile?.commands.filter(command => command.required !== false).length || 0,
      hasVerificationWaiver: Boolean(persistedWaiver),
      budget: {
        estimatedCostUsd: defaultBudget.estimatedCostUsd,
        wallClockMs: defaultBudget.wallClockMs,
        artifactBytes: defaultBudget.artifactBytes
      },
      requestedDirectExecution: autoExecute === true
    })
    if (autoExecute && !riskDecision.directExecutionAllowed) {
      res.status(409).json(
        error(
          `风险策略 v${riskDecision.policyVersion} 要求人工批准：${riskDecision.reasons.join('；')}`
        )
      )
      return
    }
    const formStartMs = formStartedAt ? new Date(formStartedAt).getTime() : undefined

    const task = await sessionManager.createTask(
      name.trim(),
      requirement.trim(),
      description?.trim() || undefined,
      autoExecute ?? false,
      ultracode ?? false,
      workflow ?? false,
      projectName?.trim() || undefined,
      canonicalProjectPath,
      branch?.trim() || undefined,
      normalizedPathPolicy,
      persistedWaiver,
      {
        requestId,
        actorLabel: 'local-user',
        directExecutionRiskAccepted,
        source: 'api',
        riskDecision,
        templateId,
        ...(dependencyTaskIds !== undefined ? { dependencyTaskIds } : {}),
        creationDurationMs:
          formStartMs === undefined ? undefined : Math.max(0, Date.now() - formStartMs)
      }
    )
    if (workspaceMode === 'worktree') {
      try {
        if (!canonicalProjectPath) throw new Error('Worktree source project path is missing')
        const worktree = await createTaskWorktree({
          taskId: task.id,
          sourceProjectPath: canonicalProjectPath,
          branch: branch?.trim() || 'main',
          requestId
        })
        task.workspaceMode = 'worktree'
        task.sourceProjectPath = worktree.sourceProjectPath
        task.worktreePath = worktree.worktreePath
        task.projectPath = worktree.worktreePath
        task.baseCommit = worktree.baseCommit
      } catch (worktreeError) {
        try {
          await cleanupTaskWorktree({
            taskId: task.id,
            requestId: `${requestId}:compensate`,
            force: true
          })
        } finally {
          await sessionManager.deleteTask(task.id)
        }
        throw worktreeError
      }
    }
    res.status(201).json(success(task))
  } catch (err: unknown) {
    res
      .status(getErrorStatus(err))
      .json(error(getSafeErrorMessage(err, 'Failed to create task')))
  }
})

router.get('/:id/worktree', async (req: Request, res: Response) => {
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
    res.json(success(await getTaskWorktree(taskId)))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to load task worktree')))
  }
})

router.post('/:id/worktree/cleanup', async (req: Request, res: Response) => {
  try {
    const taskId = req.params.id as string
    if (!isValidTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }
    if (!isRecord(req.body) || req.body.confirm !== true) {
      res.status(400).json(error('confirm=true is required for worktree cleanup'))
      return
    }
    const record = await cleanupTaskWorktree({
      taskId,
      requestId: getRequestId(res),
      force: req.body.force === true
    })
    res.json(success(record))
  } catch (err: unknown) {
    const status =
      err && typeof err === 'object' && 'statusCode' in err ? Number(err.statusCode) : 500
    res.status(status).json(error(getSafeErrorMessage(err, 'Failed to clean task worktree')))
  }
})

/** GET /tasks/:id/verification-baselines - immutable baseline evidence for UI/export. */
router.get('/:id/verification-baselines', async (req: Request, res: Response) => {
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
    res.json(success(await listTaskVerificationBaselines(taskId)))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to fetch verification baselines')))
  }
})

/** PUT /tasks/:id/verification-waiver - grant an expiring exact-profile coverage waiver. */
router.put('/:id/verification-waiver', async (req: Request, res: Response) => {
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
    const verificationProfileProjectPath = getVerificationProfileProjectPath(task)
    if (!verificationProfileProjectPath) {
      res.status(400).json(error('Task projectPath is required for exact profile scope'))
      return
    }
    const reason = isRecord(req.body) ? req.body.reason : undefined
    const expiresAt = isRecord(req.body) ? req.body.expiresAt : undefined
    const expiryTime = typeof expiresAt === 'string' ? new Date(expiresAt).getTime() : Number.NaN
    const now = Date.now()
    if (typeof reason !== 'string' || reason.trim().length < 10 || reason.length > 1000) {
      res.status(400).json(error('reason must be a string between 10 and 1000 characters'))
      return
    }
    if (
      !Number.isFinite(expiryTime) ||
      expiryTime <= now ||
      expiryTime > now + 30 * 24 * 60 * 60 * 1000
    ) {
      res.status(400).json(error('expiresAt must be a future ISO timestamp within 30 days'))
      return
    }
    const profile = await resolveVerificationProfile(
      verificationProfileProjectPath,
      task.projectPath || verificationProfileProjectPath
    )
    if (profile.commands.length > 0) {
      res.status(409).json(
        error('Verification coverage waiver is allowed only when the exact profile has no commands')
      )
      return
    }
    const requestId = getRequestId(res)
    const waiver: VerificationWaiver = {
      id: randomUUID(),
      reason: reason.trim(),
      approvedBy: 'human',
      actor: { type: 'human', label: 'local-user' },
      approvedAt: new Date(),
      expiresAt: new Date(expiresAt as string),
      scope: { kind: 'verification-coverage', profileSha256: profile.profileSha256 },
      auditRequestId: requestId
    }
    await sessionManager.setVerificationWaiver(taskId, waiver, {
      requestId,
      actorLabel: 'local-user'
    })
    res.json(success((await sessionManager.getTask(taskId))?.verificationWaiver || null))
  } catch (err: unknown) {
    const message = getSafeErrorMessage(err, 'Failed to save verification waiver')
    res.status(message.includes('active') ? 409 : 500).json(error(message))
  }
})

/** DELETE /tasks/:id/verification-waiver - revoke without erasing its audit history. */
router.delete('/:id/verification-waiver', async (req: Request, res: Response) => {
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
    await sessionManager.setVerificationWaiver(taskId, null, {
      requestId: getRequestId(res),
      actorLabel: 'local-user'
    })
    res.json(success(null))
  } catch (err: unknown) {
    const message = getSafeErrorMessage(err, 'Failed to revoke verification waiver')
    res.status(message.includes('active') ? 409 : 500).json(error(message))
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
    const worktree = await getTaskWorktree(taskId)
    if (worktree && worktree.state !== 'removed') {
      res.status(409).json(error('Managed worktree must be cleaned before deleting the task.'))
      return
    }

    const deleteResult = await sessionManager.deleteTask(taskId)
    if (deleteResult === 'not_found') {
      res.status(404).json(error('Task not found'))
      return
    }
    if (deleteResult === 'active') {
      res.status(409).json(error('Active task cannot be deleted. Stop it first.'))
      return
    }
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

    const dependencyState = await sessionManager.getTaskDependencyState(taskId)
    if (!dependencyState.ready) {
      res
        .status(409)
        .json(
          error(
            `Task dependencies are incomplete: ${dependencyState.blockedBy
              .map(dependency => `${dependency.taskId} (${dependency.status})`)
              .join(', ')}`
          )
        )
      return
    }

    if (orchestrator.isTaskActive(taskId)) {
      res.status(409).json(error('Task already has an active run'))
      return
    }
    if (!hasAgentInvocationCapacity('A')) {
      res.status(429).json(error('Agent capacity is currently exhausted; retry later'))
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
        await sessionManager.transitionStatus(taskId, ['planning', 'plan_ready'], 'failed')
      }
      throw err
    }
    completion.catch(async err => {
      logRuntimeError({
        eventType: 'task.plan_loop_failed',
        taskId,
        phase: 'plan',
        error: err,
        attributes: { operation: 'plan_loop' }
      })
      try {
        await sessionManager.addMessage(
          taskId,
          'system',
          'action',
          `方案生成失败: ${err instanceof Error ? err.message : String(err)}`
        )
        await sessionManager.transitionStatus(taskId, ['planning', 'plan_ready'], 'failed')
      } catch (e) {
        logRuntimeWarning({
          eventType: 'task.plan_failure_persistence_failed',
          taskId,
          phase: 'plan',
          error: e,
          attributes: { operation: 'persist_plan_failure' }
        })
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

    const approvalSaved = await sessionManager.saveHumanApproval(taskId, {
      approved,
      feedback: typeof feedback === 'string' ? feedback.trim() : undefined,
      timestamp: new Date()
    }, {
      requestId: getRequestId(res),
      actorLabel: 'local-user',
      planContent: task.finalPlan?.content,
      downgradeUnattended: approved && task.autoExecute
    })
    if (!approvalSaved) {
      res.status(409).json(error('Task status changed before approval was saved'))
      return
    }

    if (approved) {
      // 批准：状态已由 saveHumanApproval 改为 approved。
      // 对无人值守任务执行人工批准，会原子恢复为人工模式并停在 approved。
      orchestrator.emit('plan:approved', taskId)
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
        logRuntimeError({
          eventType: 'task.rejected_plan_loop_failed',
          taskId,
          phase: 'plan',
          error: err,
          attributes: { operation: 'rejected_plan_loop' }
        })
        try {
          await sessionManager.addMessage(
            taskId,
            'system',
            'action',
            `方案重新生成失败: ${err instanceof Error ? err.message : String(err)}`
          )
          await sessionManager.transitionStatus(taskId, ['planning'], 'failed')
        } catch (e) {
          logRuntimeWarning({
            eventType: 'task.plan_failure_persistence_failed',
            taskId,
            phase: 'plan',
            error: e,
            attributes: { operation: 'persist_rejected_plan_failure' }
          })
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
  let admittedRunId: string | undefined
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

    // 人工模式必须先批准方案；无人值守任务可从 plan_ready 暂停点恢复。
    if (!canStartTaskExecution(task)) {
      res
        .status(400)
        .json(
          error(
            `Task is in ${task.status} phase, expected approved, reviewing, awaiting_acceptance, failed, or unattended plan_ready`
          )
        )
      return
    }

    if (task.status === 'failed' && !task.finalPlan) {
      res.status(409).json(error('Task failed during planning; retry plan generation first'))
      return
    }

    const dependencyState = await sessionManager.getTaskDependencyState(taskId)
    if (!dependencyState.ready) {
      res
        .status(409)
        .json(
          error(
            `Task dependencies are incomplete: ${dependencyState.blockedBy
              .map(dependency => `${dependency.taskId} (${dependency.status})`)
              .join(', ')}`
          )
        )
      return
    }

    if (task.status === 'failed' && !(await sessionManager.hasExecutionContinuationBasis(taskId))) {
      const restored = await sessionManager.transitionStatus(taskId, ['failed'], 'plan_ready')
      if (restored) {
        await sessionManager.addMessage(
          taskId,
          'system',
          'action',
          '检测到最终方案尚未取得当前执行授权，已恢复到方案待确认；请先人工批准。'
        )
      }
      res.status(409).json(error('Current final plan requires human approval before execution'))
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
    if (!hasAgentInvocationCapacity('A')) {
      res.status(429).json(error('Agent capacity is currently exhausted; retry later'))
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
    if (previousStatus === 'plan_ready') {
      const planContent = task.finalPlan?.content
      if (!planContent) {
        orchestrator.releaseRunReservation(taskId)
        reservationHeld = false
        res.status(409).json(error('Unattended task has no final plan to authorize'))
        return
      }
      await sessionManager.recordDirectExecutionPlanGrant(
        taskId,
        planContent,
        getRequestId(res),
        'human'
      )
    } else if (previousStatus !== 'approved') {
      await sessionManager.recordExecutionContinuationAuthorization(
        taskId,
        getRequestId(res),
        previousStatus === 'failed' ? 'retry_execution' : 'continue_execution',
        { previousStatus, retryMode: effectiveRetryMode || null }
      )
    }
    try {
      admittedRunId = await sessionManager.admitTaskRun(taskId, 'execute', 'A', {
        transitionFrom: [previousStatus],
        ...(pausedRunId ? { pausedRunId } : {}),
        requestId: getRequestId(res)
      })
    } catch (admissionError) {
      orchestrator.releaseRunReservation(taskId)
      reservationHeld = false
      res
        .status(409)
        .json(
          error(
            admissionError instanceof Error
              ? admissionError.message
              : 'Task status or durable lease changed before execution could start'
          )
        )
      return
    }
    if (!admittedRunId) throw new Error('Atomic run admission returned no run id')

    if (pausedRunId !== undefined) {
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
      completion = orchestrator.runReservedDevelopmentLoop(
        taskId,
        retryMode || undefined,
        admittedRunId
      )
      reservationHeld = false
    } catch (err) {
      orchestrator.releaseRunReservation(taskId)
      reservationHeld = false
      // Admission is already an atomic durable boundary (including review checkpoint closure).
      // Do not reopen a completed pause as compensation; fail the current fenced run instead.
      await sessionManager
        .failExecutingTaskRun(
          taskId,
          admittedRunId,
          err instanceof Error ? err.message : 'Task could not be started'
        )
        .catch(() => false)
      res.status(409).json(error(err instanceof Error ? err.message : 'Task could not be started'))
      return
    }
    const admittedExecutionRunId = admittedRunId
    completion.catch(async err => {
      logRuntimeError({
        eventType: 'task.execution_loop_failed',
        taskId,
        runId: admittedExecutionRunId,
        phase: 'execute',
        error: err,
        attributes: { operation: 'execution_loop' }
      })
      try {
        await sessionManager
          .failExecutingTaskRun(
            taskId,
            admittedExecutionRunId,
            err instanceof Error ? err.message : String(err)
          )
          .catch(() => false)
        await sessionManager.addMessage(
          taskId,
          'system',
          'action',
          `执行失败: ${err instanceof Error ? err.message : String(err)}`
        )
      } catch (e) {
        logRuntimeWarning({
          eventType: 'task.execution_failure_persistence_failed',
          taskId,
          runId: admittedExecutionRunId,
          phase: 'execute',
          error: e,
          attributes: { operation: 'persist_execution_failure' }
        })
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
      provenance: 'local-control'
    })
    res.json(
      success({
        message,
        appliesAt: orchestrator.isTaskActive(taskId) ? 'next-agent-boundary' : 'next-execution'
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
    if (!hasAgentInvocationCapacity('A')) {
      res.status(429).json(error('Agent capacity is currently exhausted; retry later'))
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
            sourceRoles: ['human']
          }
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
        logRuntimeError({
          eventType: 'task.chat_agent_failed',
          taskId,
          phase: 'task_chat',
          error: err,
          attributes: { operation: 'task_chat' }
        })
        try {
          await sessionManager.addMessage(
            taskId,
            'system',
            'action',
            `与 A 对话失败: ${err instanceof Error ? err.message : String(err)}`
          )
        } catch (messageError) {
          logRuntimeWarning({
            eventType: 'task.chat_failure_persistence_failed',
            taskId,
            phase: 'task_chat',
            error: messageError,
            attributes: { operation: 'persist_task_chat_failure' }
          })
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

    const completed = await sessionManager.acceptTask(taskId, {
      requestId: getRequestId(res),
      actorLabel: 'local-user'
    })
    if (!completed) {
      res.status(409).json(error('Task status changed before completion'))
      return
    }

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
        rejected: normalizedDecision === 'rejected' ? [issue.description] : undefined
      }
    )

    res.json(
      success({
        decision: normalizedDecision,
        reviewId: review.id,
        issueId: issue.id,
        reviewIndex: resolvedReviewIndex,
        issueIndex: resolvedIssueIndex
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
      reasoningEffort?: string
      serviceTier?: string
      enabled?: boolean
      inheritGlobal?: boolean
    }>

    if (!Array.isArray(configs)) {
      res.status(400).json(error('Body must be an array of agent config objects'))
      return
    }

    const validRoles = ['A', 'B', 'C']
    const validReasoningEfforts = [
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra'
    ]
    const validServiceTiers = ['default', 'priority', 'flex', 'fast']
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
      if (c.provider !== undefined) {
        const providerContractError = getProviderSelectionContractError({
          providerId: c.provider,
          role: c.role as 'A' | 'B' | 'C',
          model: c.model,
          reasoningEffort: c.reasoningEffort,
          serviceTier: c.serviceTier
        })
        if (providerContractError) {
          res.status(400).json(error(`Invalid provider: ${c.provider}. ${providerContractError}`))
          return
        }
      }
      if (c.inheritGlobal !== undefined && typeof c.inheritGlobal !== 'boolean') {
        res.status(400).json(error('inheritGlobal must be boolean'))
        return
      }
      if (c.enabled !== undefined && typeof c.enabled !== 'boolean') {
        res.status(400).json(error('enabled must be boolean'))
        return
      }
      for (const key of ['name', 'cliPath', 'model', 'reasoningEffort', 'serviceTier'] as const) {
        if (c[key] !== undefined && typeof c[key] !== 'string') {
          res.status(400).json(error(`${key} must be a string`))
          return
        }
      }
      if (c.reasoningEffort !== undefined && !validReasoningEfforts.includes(c.reasoningEffort)) {
        res.status(400).json(error('Invalid reasoningEffort'))
        return
      }
      if (c.serviceTier !== undefined && !validServiceTiers.includes(c.serviceTier)) {
        res.status(400).json(error('Invalid serviceTier'))
        return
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

    const releaseConfigurationLease = orchestrator.tryAcquireTaskConfigurationUpdate(taskId)
    if (!releaseConfigurationLease) {
      res.status(409).json(error('Agent configuration cannot change during an active run'))
      return
    }
    try {
      // 持久化到 tasks.agent_config JSON 列；lease 阻止同一任务在 await 期间启动。
      await sessionManager.updateAgentConfig(taskId, configs)

      await sessionManager.addMessage(
        taskId,
        'system',
        'action',
        `Agent 配置已更新：${configs.map(c => `${c.role}=${c.provider || '默认'}`).join(', ')}`
      )

      res.json(success(configs))
    } finally {
      releaseConfigurationLease()
    }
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

    const outcome = await sessionManager.withProjectOperationBoundary(taskId, {
      operation: 'commit',
      requestId: getRequestId(res),
      actorLabel: 'local-user'
    }, async lockedTask => {
      const { commitChanges, verifyTaskBranch } = await import('../services/git-service.js')
      if (!lockedTask.projectPath) return { status: 400, message: 'Task has no project path' }
      const branchCheck = verifyTaskBranch(
        lockedTask.projectPath,
        taskId,
        lockedTask.baseCommit
      )
      if (!branchCheck.ok) {
        return { status: 400, message: branchCheck.error || 'Branch verification failed' }
      }
      const result = commitChanges(lockedTask.projectPath, message)
      if (!result.success) return { status: 400, message: result.error || 'Commit failed' }
      await sessionManager.addMessage(
        taskId,
        'system',
        'action',
        `📝 已提交任务分支 \`${result.currentBranch}\` 的变更（commit: \`${result.headCommit}\`）\n\n提交消息: ${message}`
      )
      return { status: 200, result }
    })
    if (!('result' in outcome)) {
      res.status(outcome.status).json(error(outcome.message || 'Commit failed'))
      return
    }
    res.json(success(outcome.result))
  } catch (err: unknown) {
    if (err instanceof ProjectOperationConflictError) {
      res.status(409).json(error(err.message))
      return
    }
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

    const outcome = await sessionManager.withProjectOperationBoundary(taskId, {
      operation: 'rollback',
      requestId: getRequestId(res),
      actorLabel: 'local-user'
    }, async lockedTask => {
      const { rollbackToBase, verifyTaskBranch } = await import('../services/git-service.js')
      if (!lockedTask.projectPath || !lockedTask.baseCommit) {
        return { status: 400, message: 'Task has no project path or base commit' }
      }
      if (lockedTask.status === 'completed') {
        return { status: 409, message: 'Completed tasks cannot be rolled back' }
      }
      const branchCheck = verifyTaskBranch(
        lockedTask.projectPath,
        taskId,
        lockedTask.baseCommit
      )
      if (!branchCheck.ok) {
        return { status: 400, message: branchCheck.error || 'Branch verification failed' }
      }
      const result = rollbackToBase(lockedTask.projectPath, lockedTask.baseCommit, true)
      if (!result.success) return { status: 400, message: result.error || 'Rollback failed' }
      await sessionManager.addMessage(
        taskId,
        'system',
        'action',
        `⏪ 已回滚到基准 commit \`${lockedTask.baseCommit}\`（当前 HEAD: \`${result.headCommit}\`）。所有任务变更已丢弃。`
      )
      if (lockedTask.status !== 'cancelled') {
        const transitioned = await sessionManager.transitionStatus(
          taskId,
          [lockedTask.status],
          'failed'
        )
        if (!transitioned) {
          return { status: 409, message: 'Task status changed while rollback was recorded' }
        }
      }
      return { status: 200, result }
    })
    if (!('result' in outcome)) {
      res.status(outcome.status).json(error(outcome.message || 'Rollback failed'))
      return
    }
    res.json(success(outcome.result))
  } catch (err: unknown) {
    if (err instanceof ProjectOperationConflictError) {
      res.status(409).json(error(err.message))
      return
    }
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
    const task = await sessionManager.getTask(taskId)
    if (!task) {
      res.status(404).json(error('Task not found'))
      return
    }
    const [monitoring, resourceBudget] = await Promise.all([
      getTaskMonitoring(taskId),
      getTaskResourceBudgetSnapshot(taskId)
    ])
    res.json(
      success({
        ...monitoring,
        resourceBudget,
        reviewEfficiency: calculateReviewEfficiency(
          monitoring.invocations,
          task.executionVersions,
          task.codeReviews
        )
      })
    )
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

    const taskSnapshot = await sessionManager.getTaskHistoryExportSnapshot(taskId)
    if (!taskSnapshot) {
      res.status(404).json(error('Task not found'))
      return
    }
    const { task, historyLedger } = taskSnapshot
    if (historyLedger.storageVersion !== TASK_HISTORY_STORAGE_VERSION) {
      res.status(409).json(
        error('Task history must be migrated before exporting a schema v3 evidence package')
      )
      return
    }

    const [
      runs,
      monitoring,
      authorizations,
      auditEvents,
      resourceBudget,
      budgetEvents,
      queueEntries,
      leases,
      verificationBaselines,
      workspaceArtifactLedger,
      workspaceArtifacts,
      importedEvidence,
      policyDecisions,
      worktreeLifecycle
    ] = await Promise.all([
      sessionManager.getTaskRuns(taskId),
      getTaskMonitoring(taskId),
      listTaskAuthorizations(taskId),
      listTaskAuditEvents(taskId),
      getTaskResourceBudgetSnapshot(taskId),
      listTaskResourceBudgetEvents(taskId),
      listTaskAgentQueueEntries(taskId),
      listTaskLeaseEvidence(taskId),
      listTaskVerificationBaselines(taskId),
      listTaskWorkspaceArtifactLedger(taskId),
      collectWorkspaceArtifacts(task.executionVersions),
      listTaskImportedEvidence(taskId),
      listTaskPolicyDecisions(taskId),
      getTaskWorktree(taskId)
    ])
    const importedEvidenceArtifacts = await collectTaskImportedEvidenceArtifacts(importedEvidence)
    const allWorkspaceArtifacts = { ...workspaceArtifacts }
    for (const [hash, imported] of Object.entries(importedEvidenceArtifacts)) {
      const existing = allWorkspaceArtifacts[hash]
      allWorkspaceArtifacts[hash] = existing
        ? {
            ...existing,
            mediaTypes: [...new Set([...existing.mediaTypes, ...imported.mediaTypes])].sort()
          }
        : imported
    }
    const exportedAt = new Date().toISOString()
    const evidenceSections = {
      exportMetadata: {
        schemaVersion: '3.0',
        exportedAt,
        attestation: {
          status: 'unsigned',
          authenticity: 'not_authenticated',
          integrityClaim: 'internal_self_consistency_only',
          warning:
            '哈希验证只能证明此包内部自洽；此包没有数字签名，不能认证来源或排除整体伪造。'
        }
      },
      task: {
        id: task.id,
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
        baseCommit: task.baseCommit,
        workspaceMode: task.workspaceMode,
        sourceProjectPath: task.sourceProjectPath,
        worktreePath: task.worktreePath,
        pathPolicy: task.pathPolicy,
        verificationWaiver: task.verificationWaiver,
        agentConfig: task.agentConfig,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        importedEvidence,
        historyLedger,
        policyDecisions,
        worktreeLifecycle
      },
      messages: task.messages,
      planVersions: task.planVersions,
      finalPlan: task.finalPlan,
      humanApproval: task.humanApproval,
      executionVersions: task.executionVersions,
      codeReviews: task.codeReviews,
      tokenUsage: task.tokenUsage,
      runs,
      monitoring: {
        ...monitoring,
        reviewEfficiency: calculateReviewEfficiency(
          monitoring.invocations,
          task.executionVersions,
          task.codeReviews
        )
      },
      authorizations,
      auditEvents,
      resourceBudget,
      budgetEvents,
      queueEntries,
      leases,
      verificationBaselines,
      workspaceArtifactLedger,
      workspaceArtifacts: allWorkspaceArtifacts
    }
    const exportData = {
      version: '3.0',
      exportedAt,
      ...evidenceSections,
      evidenceManifest: buildEvidenceManifest(evidenceSections)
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
    // 导入文件是历史数据，不是当前用户对高风险无人值守执行的实时授权。
    // 无论载荷如何声明，均剥离二次确认并降级为人工批准模式。
    const taskData = normalizeImportedTaskData(payload.task as unknown as ImportedTaskData)
    const { messages, planVersions } = payload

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

    if (messages !== undefined && !Array.isArray(messages)) {
      res.status(400).json(error('messages must be an array'))
      return
    }
    if (Array.isArray(messages)) {
      const validRoles = new Set(['A', 'B', 'C', 'human', 'system'])
      const validTypes = new Set(['thinking', 'plan', 'review', 'decision', 'action', 'system'])
      const invalidMessage = messages.find(
        msg =>
          !isRecord(msg) ||
          !validRoles.has(String(msg.role)) ||
          !validTypes.has(String(msg.type)) ||
          typeof msg.content !== 'string' ||
          !msg.content.trim() ||
          countCharacters(msg.content) > getContentLimits().taskFields.chatMessageChars
      )
      if (invalidMessage) {
        res.status(400).json(error('messages contains an invalid historical message'))
        return
      }
    }
    if (planVersions !== undefined && !Array.isArray(planVersions)) {
      res.status(400).json(error('planVersions must be an array'))
      return
    }
    if (
      Array.isArray(planVersions) &&
      planVersions.some(
        version =>
          !isRecord(version) ||
          typeof version.content !== 'string' ||
          !version.content.trim() ||
          countCharacters(version.content) > getContentLimits().agents.A.outputChars
      )
    ) {
      res.status(400).json(error('planVersions contains an invalid historical plan'))
      return
    }

    // 验证导入的 projectPath 路径安全性
    if (taskData.projectPath && !isValidProjectPath(taskData.projectPath)) {
      res.status(400).json(error('Invalid project path. Path must be within allowed directories.'))
      return
    }

    const taskId = await importTaskAtomically({
      task: {
        name: taskData.name,
        requirement: taskData.requirement,
        ...(taskData.description !== undefined ? { description: taskData.description } : {}),
        ultracode: taskData.ultracode,
        workflow: taskData.workflow,
        ...(taskData.projectName !== undefined ? { projectName: taskData.projectName } : {}),
        ...(taskData.projectPath !== undefined ? { projectPath: taskData.projectPath } : {}),
        ...(taskData.branch !== undefined ? { branch: taskData.branch } : {}),
        pathPolicy: normalizeTaskPathPolicy(taskData.pathPolicy)
      },
      messages: Array.isArray(messages)
        ? messages.map(message => ({
            role: String(message.role),
            type: String(message.type),
            content: String(message.content),
            ...(isRecord(message.metadata) ? { metadata: message.metadata } : {}),
            ...(typeof message.timestamp === 'string' || message.timestamp instanceof Date
              ? { timestamp: message.timestamp }
              : {})
          }))
        : [],
      planVersions: Array.isArray(planVersions)
        ? planVersions.map(plan => ({
            content: String(plan.content),
            ...(typeof plan.timestamp === 'string' || plan.timestamp instanceof Date
              ? { timestamp: plan.timestamp }
              : {})
          }))
        : [],
      ...(finalPlan ? { finalPlan } : {}),
      rawPackage: payload,
      requestId: getRequestId(res),
      actorLabel: 'local-user'
    })

    res.json(success({ id: taskId, name: taskData.name, imported: true }))
  } catch (err: unknown) {
    res
      .status(err instanceof ImportPackageIntegrityError ? 400 : 500)
      .json(error(getSafeErrorMessage(err, 'Failed to import task')))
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
        content: m.content
      }))

    res.json(success(logs))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to get task logs')))
  }
})

export default router
