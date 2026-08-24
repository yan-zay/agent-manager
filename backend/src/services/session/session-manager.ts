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
import { logRuntimeWarning } from '../observability/runtime-log.js'
import {
  query,
  queryOne,
  execute,
  withNamedDatabaseLock,
  withTransaction,
  type DbClient
} from '../../db.js'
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
  TaskPathPolicy,
  VerificationWaiver
} from '../../types/session.js'
import { applyIssueDecision, createIssueFingerprint } from '../issue-lifecycle.js'
import {
  appendTaskAuditEvent,
  appendTaskAuditEventWithClient,
  canonicalJson,
  createTaskAuthorizationWithClient,
  sha256
} from '../task-audit-service.js'
import { assertLegalTaskTransitions } from '../task-state-machine.js'
import { evaluateAcceptanceEvidence } from '../acceptance-gate.js'
import {
  DurableRunLeaseService,
  StaleRunWriterError,
  canonicalizeProjectLeasePath
} from '../durable-run-lease-service.js'
import {
  appendTaskHistoryRecordWithClient,
  listTaskHistoryExportLedger,
  loadTaskHistoryCollections,
  replaceTaskHistoryKindWithClient,
  TASK_HISTORY_STORAGE_VERSION,
  type TaskHistoryCollections,
  type TaskHistoryExportLedger
} from '../task-history-store.js'
import {
  enforceDirectExecutionPolicyWithClient,
  recordTaskPolicyDecisionWithClient,
  type RiskPolicyDecision
} from '../risk-policy-service.js'
import {
  assertTaskWorktreeReadyWithClient,
  getTaskWorktree
} from '../task-worktree-service.js'
import {
  getVerificationProfileProjectPath,
  resolveVerificationProfileWithClient
} from '../verification-baseline-service.js'
import {
  getProviderContractBinding,
  getProviderDefaultExecutable,
  getProviderRoleContractError,
  getProviderSelectionContractError
} from '../agent/provider-registry.js'
import type { ProviderContractBinding } from '../agent/provider-contract.js'
import {
  assertTaskDependenciesCompletedWithClient,
  getTaskDependencyAdmissionProjection,
  getTaskDependencyState,
  initializeTaskDependenciesWithClient,
  type TaskDependencyState
} from '../task-dependency-service.js'
import {
  assertTaskEvidenceReferencesValidWithClient,
  getTaskEvidenceReferenceAdmissionProjection
} from '../task-evidence-reference-service.js'
import { isCanonicalPositiveBigIntId } from '../../utils/positive-bigint-id.js'

export type TaskRunStatus = 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'

export interface AdmittedExecutionRunEvidence {
  taskId: string
  runType: 'plan' | 'execute'
  status: string
  authorizationId: string | null
  configSnapshot: unknown
}

function isEvidenceRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const EVIDENCE_HASH = /^[a-f0-9]{64}$/
const EVIDENCE_SNAPSHOT_ID = /^sha256:[a-f0-9]{64}$/

/** Pure validation for the context-only evidence projection persisted at run admission. */
export function getEvidenceReferenceAdmissionProjectionError(value: unknown): string | null {
  if (!isEvidenceRecord(value)) return 'execute run has no evidence reference gate'
  if (
    value.validationPolicy !== 'local-accepted-evidence-v1' ||
    value.usageScope !== 'context_only'
  ) {
    return 'execute run evidence reference policy or scope is invalid'
  }
  if (!Number.isSafeInteger(value.referenceCount) || Number(value.referenceCount) < 0) {
    return 'execute run evidence reference count is invalid'
  }
  if (!Array.isArray(value.references) || value.references.length !== value.referenceCount) {
    return 'execute run evidence reference count is inconsistent'
  }
  const upstreamTaskIds = new Set<string>()
  let previousUpstreamTaskId: string | undefined
  for (const candidate of value.references) {
    if (
      !isEvidenceRecord(candidate) ||
      !isCanonicalPositiveBigIntId(candidate.upstreamTaskId) ||
      typeof candidate.bindingSha256 !== 'string' ||
      !EVIDENCE_HASH.test(candidate.bindingSha256) ||
      typeof candidate.evidenceRootSha256 !== 'string' ||
      !EVIDENCE_HASH.test(candidate.evidenceRootSha256) ||
      typeof candidate.workspaceSnapshotId !== 'string' ||
      !EVIDENCE_SNAPSHOT_ID.test(candidate.workspaceSnapshotId)
    ) {
      return 'execute run evidence reference identity is invalid'
    }
    if (
      upstreamTaskIds.has(candidate.upstreamTaskId) ||
      (previousUpstreamTaskId !== undefined &&
        BigInt(previousUpstreamTaskId) >= BigInt(candidate.upstreamTaskId))
    ) {
      return 'execute run evidence references are duplicated or not canonically ordered'
    }
    upstreamTaskIds.add(candidate.upstreamTaskId)
    previousUpstreamTaskId = candidate.upstreamTaskId
  }
  const authorities = value.inheritedAuthorities
  const expectedAuthorityKeys = [
    'executionAuthorization',
    'humanAcceptance',
    'reviewerApproval',
    'verificationWaiver'
  ]
  if (
    !isEvidenceRecord(authorities) ||
    canonicalJson(Object.keys(authorities).sort()) !== canonicalJson(expectedAuthorityKeys) ||
    expectedAuthorityKeys.some(key => authorities[key] !== false)
  ) {
    return 'execute run evidence references contain inherited authority'
  }
  return null
}

/** Pure shape validation used before an admitted run may reach Git or an Agent process. */
export function getAdmittedExecutionRunEvidenceError(
  expectedTaskId: string,
  evidence: AdmittedExecutionRunEvidence
): string | null {
  if (evidence.taskId !== expectedTaskId) return 'run belongs to a different task'
  if (evidence.runType !== 'execute') return 'run is not an execute run'
  if (evidence.status !== 'running') return 'execute run is not running'
  if (!evidence.authorizationId || !isCanonicalPositiveBigIntId(evidence.authorizationId)) {
    return 'execute run has no valid persisted authorization'
  }
  if (!isEvidenceRecord(evidence.configSnapshot)) return 'execute run has no config snapshot'
  const gate = evidence.configSnapshot.dependencyGate
  if (!isEvidenceRecord(gate) || gate.admittedReady !== true) {
    return 'execute run dependency gate was not admitted ready'
  }
  const dependencyTaskIds = gate.dependencyTaskIds
  if (
    !Array.isArray(dependencyTaskIds) ||
    !dependencyTaskIds.every(isCanonicalPositiveBigIntId)
  ) {
    return 'execute run dependency gate contains invalid task IDs'
  }
  if (!Number.isInteger(gate.completedCount) || gate.completedCount !== dependencyTaskIds.length) {
    return 'execute run dependency gate completion evidence is inconsistent'
  }
  const canonicalDependencyTaskIds = [...dependencyTaskIds].sort((left, right) => {
    const leftId = BigInt(left)
    const rightId = BigInt(right)
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0
  })
  if (
    new Set(dependencyTaskIds).size !== dependencyTaskIds.length ||
    canonicalJson(canonicalDependencyTaskIds) !== canonicalJson(dependencyTaskIds)
  ) {
    return 'execute run dependency gate is duplicated or not canonically ordered'
  }
  const evidenceReferenceGate = evidence.configSnapshot.evidenceReferenceGate
  const evidenceReferenceError = getEvidenceReferenceAdmissionProjectionError(
    evidenceReferenceGate
  )
  if (evidenceReferenceError) return evidenceReferenceError
  const referencedTaskIds = new Set(
    (evidenceReferenceGate as { references: Array<{ upstreamTaskId: string }> }).references.map(
      reference => reference.upstreamTaskId
    )
  )
  if ([...referencedTaskIds].some(taskId => !dependencyTaskIds.includes(taskId))) {
    return 'execute run evidence reference is not a declared dependency'
  }
  return null
}

/** Raised when a legacy/untrusted unattended task has no persisted human risk consent. */
export class DirectExecutionConsentRequiredError extends Error {
  constructor() {
    super('Unattended execution is blocked because no explicit risk acknowledgement was found')
    this.name = 'DirectExecutionConsentRequiredError'
  }
}

export class ExecutionApprovalRequiredError extends Error {
  constructor() {
    super('Execution cannot continue without an approved current plan or a prior execute run')
    this.name = 'ExecutionApprovalRequiredError'
  }
}

export class ProjectOperationConflictError extends Error {
  constructor(message = 'Project is currently owned by an active task run') {
    super(message)
    this.name = 'ProjectOperationConflictError'
  }
}

interface ExecutionAuthorizationEvidence {
  authorization_type: string
  risk_acknowledged: string | number | boolean
  plan_sha256: string | null
  parent_authorization_type?: string | null
  parent_risk_acknowledged?: string | number | boolean | null
  parent_plan_sha256?: string | null
}

export function isExecutionAuthorizationCompatible(
  directExecution: boolean,
  authorization: ExecutionAuthorizationEvidence | undefined,
  expectedPlanSha256: string
): boolean {
  if (!authorization || authorization.plan_sha256 !== expectedPlanSha256) return false
  if (directExecution) {
    if (authorization.authorization_type === 'direct_execution_plan_grant') {
      return databaseBoolean(authorization.risk_acknowledged)
    }
    return (
      ['continue_execution', 'retry_execution'].includes(authorization.authorization_type) &&
      authorization.parent_authorization_type === 'direct_execution_plan_grant' &&
      databaseBoolean(authorization.parent_risk_acknowledged) &&
      authorization.parent_plan_sha256 === expectedPlanSha256
    )
  }
  return ['plan_approval', 'continue_execution', 'retry_execution'].includes(
    authorization.authorization_type
  )
}

export function isTerminalTaskRunStatus(status: TaskRunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

export interface TaskAgentConfigUpdate {
  role: string
  name?: string
  provider?: string
  cliPath?: string
  model?: string
  reasoningEffort?: string
  serviceTier?: string
  enabled?: boolean
  inheritGlobal?: boolean
}

export interface TaskCreationContext {
  requestId: string
  actorLabel: string
  directExecutionRiskAccepted?: boolean
  source?: 'api' | 'import' | 'internal'
  riskDecision?: RiskPolicyDecision
  templateId?: string
  creationDurationMs?: number
  /** Explicit dependency set committed atomically with task creation. */
  dependencyTaskIds?: string[]
}

export interface HumanAuthorizationContext {
  requestId: string
  actorLabel: string
  planContent?: string
  /** Human approval of a previously unattended task permanently restores manual policy. */
  downgradeUnattended?: boolean
}

export interface TaskRunAdmissionOptions {
  /** Atomically move an authorized task into executing while acquiring leases and creating run. */
  transitionFrom?: TaskStatus[]
  /**
   * When resuming human review, close this exact paused execute run in the same transaction as
   * the replacement run admission. This prevents executing + running + paused split-brain state.
   */
  pausedRunId?: string
  requestId?: string
}

export interface TaskRunBoundaryInput {
  taskId: string
  runId: string
  fromTaskStatuses: TaskStatus[]
  taskStatus: TaskStatus
  runStatus: Extract<TaskRunStatus, 'paused' | 'completed' | 'failed' | 'cancelled'>
  result?: Record<string, unknown>
  errorMessage?: string
  requestId?: string
  eventType?: string
  /** Permanently restore plan approval when a direct run crosses a policy boundary. */
  downgradeDirectExecution?: boolean
}

export interface AcceptanceCheckpointInput {
  taskId: string
  runId: string
  result: Record<string, unknown>
  expectedExecutionVersion: number
  expectedSnapshotId: string
  /** Preserve an explicitly absent guidance revision as part of the optimistic predicate. */
  expectedGuidanceId?: string
  requestId?: string
  captureLiveSnapshot: (task: TaskSession) => Promise<string | undefined>
}

export interface HumanAcceptanceContext {
  requestId: string
  actorLabel: string
}

export interface ProjectOperationContext {
  operation: 'commit' | 'rollback'
  requestId: string
  actorLabel: string
}

function createDefaultTaskAgentConfig(): TaskAgentConfig[] {
  return (['A', 'B', 'C'] as const).map(role => ({
    role,
    name: 'Codex',
    provider: 'codex',
    enabled: true,
    inheritGlobal: true
  }))
}

/**
 * Merge task-level Agent settings while preserving roles omitted from the update.
 * Explicitly restoring global inheritance removes all task-level runtime overrides.
 */
export function mergeTaskAgentConfigs(
  existingConfigs: TaskAgentConfig[],
  updates: TaskAgentConfigUpdate[]
): TaskAgentConfig[] {
  const validRoles: Array<'A' | 'B' | 'C'> = ['A', 'B', 'C']
  const merged = existingConfigs.map(config => ({ ...config }))

  for (const update of updates) {
    if (!validRoles.includes(update.role as 'A' | 'B' | 'C')) {
      logRuntimeWarning({
        eventType: 'session.invalid_agent_role_skipped',
        attributes: { operation: 'merge_agent_config' }
      })
      continue
    }

    const role = update.role as 'A' | 'B' | 'C'
    const index = merged.findIndex(config => config.role === role)
    const current = index >= 0 ? merged[index] : undefined
    const requestedProvider = typeof update.provider === 'string' ? update.provider : undefined
    const provider =
      requestedProvider && !getProviderRoleContractError(requestedProvider, role)
        ? requestedProvider
        : current?.provider || 'codex'
    const clearOverrides = update.inheritGlobal === true

    const next: TaskAgentConfig = {
      ...(current || {}),
      role,
      name: update.name || current?.name || `Agent ${role}`,
      provider,
      cliPath: clearOverrides ? undefined : (update.cliPath ?? current?.cliPath),
      model: clearOverrides ? undefined : (update.model ?? current?.model),
      reasoningEffort: clearOverrides
        ? undefined
        : (update.reasoningEffort ?? current?.reasoningEffort),
      serviceTier: clearOverrides ? undefined : (update.serviceTier ?? current?.serviceTier),
      enabled: update.enabled ?? current?.enabled ?? true,
      inheritGlobal: update.inheritGlobal ?? current?.inheritGlobal ?? true
    }

    if (next.inheritGlobal === false) {
      const providerContractError = getProviderSelectionContractError({
        providerId: next.provider,
        role,
        model: next.model,
        reasoningEffort: next.reasoningEffort,
        serviceTier: next.serviceTier
      })
      if (providerContractError) {
        throw new Error(`Invalid Agent ${role} provider configuration: ${providerContractError}`)
      }
    }

    if (index >= 0) merged[index] = next
    else merged.push(next)
  }

  return merged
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
  workspace_mode?: 'strict_branch' | 'worktree' | null
  source_project_path?: string | null
  worktree_path?: string | null
  path_policy: string | null
  verification_waiver: string | null
  messages: string | null
  plan_versions: string | null
  final_plan: string | null
  human_approval: string | null
  execution_versions: string | null
  code_reviews: string | null
  agent_config: string | null
  token_usage: string | null
  history_storage_version?: string | number
  message_count?: string | number
  plan_version_count?: string | number
  execution_version_count?: string | number
  code_review_count?: string | number
  created_at: string | Date
  updated_at: string | Date
  active_run_count?: string | number | boolean
}

export interface PersistedGlobalAgentConfig {
  role: 'A' | 'B' | 'C'
  name: string
  provider: TaskAgentConfig['provider']
  cliPath: string
  model?: string
  reasoningEffort?: string
  serviceTier?: string
  enabled: boolean
}

function parseGlobalAgentConfig(value: unknown): PersistedGlobalAgentConfig[] {
  let parsed: unknown = value
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      throw new Error('Persisted global Agent configuration is malformed')
    }
  }
  if (!Array.isArray(parsed)) throw new Error('Persisted global Agent configuration is missing')
  const roles = ['A', 'B', 'C'] as const
  const entries = roles.map(role => {
    const candidate = parsed.find(
      item => typeof item === 'object' && item !== null && (item as { role?: unknown }).role === role
    ) as Record<string, unknown> | undefined
    if (
      !candidate ||
      typeof candidate.name !== 'string' ||
      !candidate.name ||
      typeof candidate.provider !== 'string' ||
      getProviderSelectionContractError({
        providerId: candidate.provider,
        role,
        model: typeof candidate.model === 'string' ? candidate.model : undefined,
        reasoningEffort:
          typeof candidate.reasoningEffort === 'string' ? candidate.reasoningEffort : undefined,
        serviceTier: typeof candidate.serviceTier === 'string' ? candidate.serviceTier : undefined
      }) !== null ||
      typeof candidate.cliPath !== 'string' ||
      !candidate.cliPath ||
      typeof candidate.enabled !== 'boolean'
    ) {
      throw new Error(`Persisted global Agent configuration for role ${role} is invalid`)
    }
    for (const key of ['model', 'reasoningEffort', 'serviceTier'] as const) {
      if (candidate[key] !== undefined && typeof candidate[key] !== 'string') {
        throw new Error(`Persisted global Agent ${role} ${key} is invalid`)
      }
    }
    return {
      role,
      name: candidate.name,
      provider: candidate.provider as TaskAgentConfig['provider'],
      cliPath: candidate.cliPath,
      ...(candidate.model !== undefined ? { model: candidate.model as string } : {}),
      ...(candidate.reasoningEffort !== undefined
        ? { reasoningEffort: candidate.reasoningEffort as string }
        : {}),
      ...(candidate.serviceTier !== undefined
        ? { serviceTier: candidate.serviceTier as string }
        : {}),
      enabled: candidate.enabled
    }
  })
  if (!entries[0].enabled || !entries.some(entry => entry.role !== 'A' && entry.enabled)) {
    throw new Error('Persisted global Agent configuration violates required role policy')
  }
  return entries
}

export function resolveEffectiveAgentConfig(
  globalConfig: PersistedGlobalAgentConfig[],
  taskConfig: TaskAgentConfig[],
  runType: 'plan' | 'execute'
): Array<
  PersistedGlobalAgentConfig & {
    readOnly: boolean
    source: 'global' | 'task'
    providerContract: ProviderContractBinding
  }
> {
  return (['A', 'B', 'C'] as const).map(role => {
    const global = globalConfig.find(entry => entry.role === role)
    if (!global) throw new Error(`Global Agent ${role} is missing`)
    const task = taskConfig.find(entry => entry.role === role)
    const globalProviderContract = getProviderContractBinding(global.provider)
    if (!globalProviderContract) {
      throw new Error(`Provider ${global.provider} has no registered contract`)
    }
    const hasLegacyOverride = Boolean(
      task?.cliPath || task?.model || task?.reasoningEffort || task?.serviceTier ||
      (task?.provider && task.provider !== global.provider)
    )
    if (!task || task.inheritGlobal === true || (task.inheritGlobal !== false && !hasLegacyOverride)) {
      return {
        ...global,
        readOnly: role !== 'A' || runType === 'plan',
        source: 'global',
        providerContract: globalProviderContract
      }
    }
    const provider = task.provider || global.provider
    const defaultExecutable = getProviderDefaultExecutable(provider)
    const cliPath = task.cliPath || defaultExecutable
    if (!cliPath) throw new Error(`Provider ${provider} has no default executable`)
    const providerContract = getProviderContractBinding(provider)
    if (!providerContract) throw new Error(`Provider ${provider} has no registered contract`)
    return {
      role,
      name: task.name || global.name,
      provider,
      cliPath,
      ...(task.model !== undefined ? { model: task.model } : {}),
      ...(task.reasoningEffort !== undefined ? { reasoningEffort: task.reasoningEffort } : {}),
      ...(task.serviceTier !== undefined ? { serviceTier: task.serviceTier } : {}),
      enabled: task.enabled ?? global.enabled,
      readOnly: role !== 'A' || runType === 'plan',
      source: 'task',
      providerContract
    }
  })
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
  workspace_mode?: 'strict_branch' | 'worktree' | null
  source_project_path?: string | null
  worktree_path?: string | null
  created_at: string | Date
  updated_at: string | Date
  message_count: string | number | null
  plan_count: string | number | null
  review_count: string | number | null
  has_final_plan: string | number | boolean
  active_run_count: string | number | boolean
  dependency_count: string | number
  blocked_dependency_count: string | number
}

function databaseBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === '1'
}

// ============================================================
// 会话管理器
// ============================================================

export class SessionManager extends EventEmitter {
  private taskLocks = new Map<string, Promise<void>>()
  private readonly locallyOwnedRuns = new Map<string, string>()
  private readonly runLeaseService: DurableRunLeaseService
  private readonly leaseLostRunIds = new Set<string>()

  constructor(runLeaseService: DurableRunLeaseService = new DurableRunLeaseService()) {
    super()
    this.runLeaseService = runLeaseService
  }

  /**
   * Fail-safe migration for tasks created before durable execution authorizations existed.
   * Historical flags/approvals are evidence, not permission: unattended tasks without a
   * risk-bearing consent are downgraded, and never-started approved/failed plans are sent back
   * to plan_ready unless an exact-plan authorization already exists.
   */
  async repairLegacyAuthorizationGaps(): Promise<number> {
    const candidates = await query<{ id: string | number }>(
      `SELECT id FROM tasks
       WHERE status NOT IN ('completed', 'cancelled')
         AND (auto_execute = 1 OR status IN ('approved', 'failed'))`
    )
    let repaired = 0
    for (const candidate of candidates) {
      const changed = await withTransaction(async client => {
        const task = await client.queryOne<{
          status: TaskStatus
          auto_execute: string | number | boolean
          final_plan: string | FinalPlan | null
        }>('SELECT status, auto_execute, final_plan FROM tasks WHERE id = ? FOR UPDATE', [candidate.id])
        if (!task || ['completed', 'cancelled'].includes(task.status)) return false

        const finalPlan = this.safeJsonParse<FinalPlan | null>(task.final_plan, null)
        const planSha256 = finalPlan?.content ? sha256(finalPlan.content) : null
        const riskAuthorization = await client.queryOne<{ id: string | number }>(
          `SELECT id FROM task_authorizations
           WHERE task_id = ? AND risk_acknowledged = 1
             AND authorization_type IN ('direct_execution_consent', 'direct_execution_plan_grant')
           ORDER BY id DESC LIMIT 1 FOR UPDATE`,
          [candidate.id]
        )
        const exactPlanAuthorization = planSha256
          ? await client.queryOne<{ id: string | number }>(
              `SELECT id FROM task_authorizations
               WHERE task_id = ? AND plan_sha256 = ?
                 AND authorization_type IN ('plan_approval', 'direct_execution_plan_grant')
               ORDER BY id DESC LIMIT 1 FOR UPDATE`,
              [candidate.id, planSha256]
            )
          : undefined
        const priorExecuteRun = await client.queryOne<{ id: string | number }>(
          "SELECT id FROM task_runs WHERE task_id = ? AND run_type = 'execute' ORDER BY id DESC LIMIT 1 FOR UPDATE",
          [candidate.id]
        )

        const downgradeUnattended = databaseBoolean(task.auto_execute) && !riskAuthorization
        const restorePlanApproval =
          Boolean(finalPlan?.content) &&
          ['approved', 'failed'].includes(task.status) &&
          !exactPlanAuthorization &&
          !priorExecuteRun
        if (!downgradeUnattended && !restorePlanApproval) return false

        await client.execute(
          `UPDATE tasks SET auto_execute = ?, status = ?, updated_at = UTC_TIMESTAMP()
           WHERE id = ?`,
          [downgradeUnattended ? 0 : databaseBoolean(task.auto_execute) ? 1 : 0,
           restorePlanApproval ? 'plan_ready' : task.status,
           candidate.id]
        )
        await appendTaskAuditEventWithClient(client, {
          taskId: String(candidate.id),
          eventType: 'execution_policy.legacy_gap_repaired',
          actorType: 'system',
          requestId: `startup-repair:${randomUUID()}`,
          payload: {
            downgradeUnattended,
            fromStatus: task.status,
            toStatus: restorePlanApproval ? 'plan_ready' : task.status,
            reason: 'legacy_task_missing_compatible_authorization'
          }
        })
        return true
      })
      if (changed) repaired++
    }
    return repaired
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
    branch?: string,
    pathPolicy: TaskPathPolicy = { allow: [], deny: [] },
    verificationWaiver: VerificationWaiver | null = null,
    creationContext?: TaskCreationContext
  ): Promise<TaskSession> {
    const now = new Date()
    if (autoExecute && creationContext?.directExecutionRiskAccepted !== true) {
      throw new Error('Direct execution requires a persisted risk acknowledgement')
    }
    const requestId = creationContext?.requestId || `internal:${randomUUID()}`
    const actorLabel = creationContext?.actorLabel || 'internal'
    const creationSource = creationContext?.source || 'internal'
    const createdMessage: ChatMessage = {
      id: randomUUID(),
      role: 'system',
      type: 'system',
      content: `任务已创建：${name}`,
      timestamp: now
    }

    const id = await withTransaction(async client => {
      const result = await client.execute(
        `INSERT INTO tasks (name, description, requirement, status, auto_execute, ultracode, workflow, project_name, project_path, branch, base_commit, path_policy, verification_waiver, messages, plan_versions, final_plan, human_approval, execution_versions, code_reviews, history_storage_version, message_count, plan_version_count, execution_version_count, code_review_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0)`,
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
          null,
          JSON.stringify(pathPolicy),
          verificationWaiver ? JSON.stringify(verificationWaiver) : null,
          JSON.stringify([]),
          JSON.stringify([]),
          null,
          null,
          JSON.stringify([]),
          JSON.stringify([]),
          TASK_HISTORY_STORAGE_VERSION
        ]
      )
      const taskId = String(result.insertId)
      const dependencyTaskIds = creationContext?.dependencyTaskIds || []
      let riskDecisionId: string | undefined
      if (creationContext?.riskDecision) {
        riskDecisionId = await recordTaskPolicyDecisionWithClient(
          client,
          taskId,
          'creation',
          creationContext.riskDecision,
          requestId,
          creationContext.templateId,
          creationContext.creationDurationMs
        )
      }
      await appendTaskHistoryRecordWithClient(client, {
        taskId,
        kind: 'message',
        logicalId: createdMessage.id,
        payload: createdMessage
      })
      const metadata = {
        source: creationSource,
        approvalPolicy: autoExecute ? 'direct_execution' : 'required',
        projectPath: projectPath || null,
        requirementSha256: sha256(requirement),
        pathPolicy,
        verificationWaiver: verificationWaiver
          ? {
              id: verificationWaiver.id,
              reasonSha256: sha256(verificationWaiver.reason),
              approvedAt: verificationWaiver.approvedAt,
              expiresAt: verificationWaiver.expiresAt,
              actor: verificationWaiver.actor,
              scope: verificationWaiver.scope,
              auditRequestId: verificationWaiver.auditRequestId
            }
          : null,
        riskPolicy: creationContext?.riskDecision
          ? {
              decisionId: riskDecisionId,
              version: creationContext.riskDecision.policyVersion,
              policySha256: creationContext.riskDecision.policySha256,
              inputSha256: creationContext.riskDecision.inputSha256,
              riskLevel: creationContext.riskDecision.riskLevel,
              directExecutionAllowed: creationContext.riskDecision.directExecutionAllowed,
              reasons: creationContext.riskDecision.reasons
            }
          : null,
        templateId: creationContext?.templateId || null,
        dependencyTaskIds
      }
      if (creationContext?.dependencyTaskIds !== undefined) {
        await initializeTaskDependenciesWithClient(client, {
          taskId,
          dependencyTaskIds,
          actorLabel,
          actorType: creationSource === 'internal' ? 'system' : 'human',
          requestId
        })
      }
      if (autoExecute) {
        await createTaskAuthorizationWithClient(client, {
          taskId,
          authorizationType: 'direct_execution_consent',
          actorType: 'human',
          actorLabel,
          requestId,
          riskAcknowledged: true,
          metadata
        })
      } else {
        await appendTaskAuditEventWithClient(client, {
          taskId,
          eventType: creationSource === 'import' ? 'task.imported' : 'task.created',
          actorType: creationSource === 'internal' ? 'system' : 'human',
          requestId,
          payload: { actorLabel, ...metadata }
        })
      }
      return taskId
    })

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
      workspaceMode: 'strict_branch',
      sourceProjectPath: undefined,
      worktreePath: undefined,
      pathPolicy,
      verificationWaiver,
      createdAt: now,
      updatedAt: now,
      currentIteration: 0,
      currentAgent: null,
      isExecuting: false,
      agentConfig: createDefaultTaskAgentConfig(),
      tokenUsage: [],
      messages: [createdMessage],
      planVersions: [],
      finalPlan: null,
      humanApproval: null,
      executionVersions: [],
      codeReviews: []
    }

    return session
  }

  /** Grant or revoke the narrowly scoped verification coverage waiver while no run is active. */
  async setVerificationWaiver(
    taskId: string,
    waiver: VerificationWaiver | null,
    context: { requestId: string; actorLabel: string }
  ): Promise<void> {
    await this.withTaskMutationTransaction(taskId, async client => {
      const task = await client.queryOne<{ status: TaskStatus }>(
        'SELECT status FROM tasks WHERE id = ? FOR UPDATE',
        [taskId]
      )
      const activeRun = await client.queryOne<{ id: string | number }>(
        "SELECT id FROM task_runs WHERE task_id = ? AND status IN ('running','paused') LIMIT 1 FOR UPDATE",
        [taskId]
      )
      if (!task) throw new Error(`Task ${taskId} not found`)
      if (
        activeRun ||
        !(['planning', 'plan_ready', 'approved', 'failed'] as TaskStatus[]).includes(task.status)
      ) {
        throw new Error('Verification waiver cannot change during or after an active execution')
      }
      await client.execute(
        'UPDATE tasks SET verification_waiver = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ?',
        [waiver ? JSON.stringify(waiver) : null, taskId]
      )
      await appendTaskAuditEventWithClient(client, {
        taskId,
        eventType: waiver ? 'verification.waiver_granted' : 'verification.waiver_revoked',
        actorType: 'human',
        requestId: context.requestId,
        payload: waiver
          ? {
              actorLabel: context.actorLabel,
              verificationWaiver: {
                id: waiver.id,
                actor: waiver.actor,
                reasonSha256: sha256(waiver.reason),
                approvedAt: waiver.approvedAt,
                expiresAt: waiver.expiresAt,
                scope: waiver.scope,
                auditRequestId: waiver.auditRequestId
              }
            }
          : { actorLabel: context.actorLabel }
      })
    })
    this.emit('task:updated', taskId)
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

    const normalized =
      Number(rows[0].history_storage_version || 0) === TASK_HISTORY_STORAGE_VERSION
        ? await loadTaskHistoryCollections(taskId)
        : undefined
    return this.rowToSession(rows[0], normalized)
  }

  /**
   * Reads the materialized normalized collections and their immutable export ledger under the
   * same task-row transaction. Review decisions/revisions take this row lock, so a valid export
   * can only observe the complete state before or after a concurrent mutation, never a mixture.
   */
  async getTaskHistoryExportSnapshot(
    taskId: string
  ): Promise<{ task: TaskSession; historyLedger: TaskHistoryExportLedger } | null> {
    return withTransaction(async client => {
      const row = await client.queryOne<TaskRow>(
        `SELECT t.*,
          EXISTS(SELECT 1 FROM task_runs tr
            WHERE tr.task_id = t.id AND tr.status = 'running') AS active_run_count
         FROM tasks t WHERE t.id = ? FOR UPDATE`,
        [taskId]
      )
      if (!row) return null
      const normalized =
        Number(row.history_storage_version || 0) === TASK_HISTORY_STORAGE_VERSION
          ? await loadTaskHistoryCollections(taskId, client)
          : undefined
      const historyLedger = await listTaskHistoryExportLedger(taskId, client)
      return { task: this.rowToSession(row, normalized), historyLedger }
    })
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
    return Promise.all(
      rows.map(async row =>
        this.rowToSession(
          row,
          Number(row.history_storage_version || 0) === TASK_HISTORY_STORAGE_VERSION
            ? await loadTaskHistoryCollections(String(row.id))
            : undefined
        )
      )
    )
  }

  /** Read-only dependency projection used by task detail and admission preflight APIs. */
  async getTaskDependencyState(taskId: string): Promise<TaskDependencyState> {
    return getTaskDependencyState(taskId)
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
      orderBy?: 'updated' | 'dependency-readiness'
    } = {}
  ): Promise<{
    tasks: Partial<TaskSession>[]
    total: number
    page: number
    limit: number
    totalPages: number
  }> {
    const {
      status,
      projectPath,
      search,
      page = 1,
      limit = 20,
      orderBy = 'updated'
    } = options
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
    const orderClause =
      orderBy === 'dependency-readiness'
        ? `CASE
             WHEN status IN ('completed', 'cancelled') THEN 2
             WHEN blocked_dependency_count = 0 THEN 0
             ELSE 1
           END ASC,
           updated_at ASC, id ASC`
        : 'updated_at DESC, id DESC'
    const dataSql = `
      SELECT id, name, description, status, auto_execute, ultracode, workflow,
             project_name, project_path, branch, workspace_mode, source_project_path, worktree_path,
             created_at, updated_at,
             message_count,
             plan_version_count as plan_count,
             final_plan IS NOT NULL as has_final_plan,
             code_review_count as review_count,
             (SELECT COUNT(*) FROM task_dependencies dependency_edge
               WHERE dependency_edge.task_id = tasks.id) as dependency_count,
             (SELECT COUNT(*)
                FROM task_dependencies dependency_edge
                INNER JOIN tasks upstream_task
                  ON upstream_task.id = dependency_edge.depends_on_task_id
               WHERE dependency_edge.task_id = tasks.id
                 AND upstream_task.status <> 'completed') as blocked_dependency_count
             , EXISTS(SELECT 1 FROM task_runs tr WHERE tr.task_id = tasks.id AND tr.status = 'running') as active_run_count
      FROM tasks ${whereClause}
      ORDER BY ${orderClause}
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
      workspaceMode: row.workspace_mode || 'strict_branch',
      sourceProjectPath: row.source_project_path ?? undefined,
      worktreePath: row.worktree_path ?? undefined,
      pathPolicy: { allow: [], deny: [] },
      verificationWaiver: null,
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
        dependencyCount: Number(row.dependency_count || 0),
        blockedDependencyCount: Number(row.blocked_dependency_count || 0),
        dependencyReady: Number(row.blocked_dependency_count || 0) === 0,
        dependencyBlockedReason:
          Number(row.blocked_dependency_count || 0) > 0
            ? 'dependency_not_completed'
            : null
      }
    }))

    return {
      tasks,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  }

  /**
   * 更新任务状态
   */
  async updateStatus(taskId: string, status: TaskStatus): Promise<void> {
    if (status === 'awaiting_acceptance' || status === 'completed') {
      throw new Error(`${status} requires its dedicated evidence boundary`)
    }
    await withTransaction(async client => {
      const row = await client.queryOne<{
        status: TaskStatus
        auto_execute: string | number | boolean
        final_plan: string | FinalPlan | null
      }>(
        'SELECT status, auto_execute, final_plan FROM tasks WHERE id = ? FOR UPDATE',
        [taskId]
      )
      if (!row) throw new Error(`Task ${taskId} not found`)
      assertLegalTaskTransitions([row.status], status)
      await this.assertTaskWriterBoundaryWithClient(client, taskId)
      if (status === 'executing') {
        await this.assertExecutionTransitionAuthorizedWithClient(client, taskId, row)
      }
      await client.execute(
        'UPDATE tasks SET status = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
        [status, taskId]
      )
      await appendTaskAuditEventWithClient(client, {
        taskId,
        eventType: 'task.status_changed',
        actorType: 'system',
        requestId: `state:${randomUUID()}`,
        payload: { from: row.status, to: status }
      })
    })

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
    if (status === 'awaiting_acceptance' || status === 'completed') {
      throw new Error(`${status} requires its dedicated evidence boundary`)
    }
    if (fromStatuses.length === 0) return false
    assertLegalTaskTransitions(fromStatuses, status)
    const placeholders = fromStatuses.map(() => '?').join(', ')
    const transition = await withTransaction(async client => {
      const current = await client.queryOne<{
        status: TaskStatus
        auto_execute: string | number | boolean
        final_plan: string | FinalPlan | null
      }>(
        'SELECT status, auto_execute, final_plan FROM tasks WHERE id = ? FOR UPDATE',
        [taskId]
      )
      if (!current || !fromStatuses.includes(current.status)) return false
      await this.assertTaskWriterBoundaryWithClient(client, taskId)
      if (status === 'executing') {
        await this.assertExecutionTransitionAuthorizedWithClient(client, taskId, current)
      }
      const result = await client.execute(
        `UPDATE tasks SET status = ?, updated_at = UTC_TIMESTAMP()
         WHERE id = ? AND status IN (${placeholders})`,
        [status, taskId, ...fromStatuses]
      )
      if (result.affectedRows === 0) return false
      await appendTaskAuditEventWithClient(client, {
        taskId,
        eventType: 'task.status_changed',
        actorType: 'system',
        requestId: `state:${randomUUID()}`,
        payload: { from: current.status, to: status }
      })
      return true
    })

    if (transition) {
      this.emit('status:changed', taskId, status)
      this.emit('task:updated', taskId)
      return true
    }
    return false
  }

  private async findCompatibleExecutionAuthorizationWithClient(
    client: DbClient,
    taskId: string,
    directExecution: boolean,
    expectedPlanSha256: string
  ): Promise<(ExecutionAuthorizationEvidence & { id: string | number }) | undefined> {
    const authorization = await client.queryOne<ExecutionAuthorizationEvidence & {
      id: string | number
    }>(
      `SELECT current_auth.id, current_auth.authorization_type,
              current_auth.risk_acknowledged, current_auth.plan_sha256,
              parent.authorization_type AS parent_authorization_type,
              parent.risk_acknowledged AS parent_risk_acknowledged,
              parent.plan_sha256 AS parent_plan_sha256
       FROM task_authorizations current_auth
       LEFT JOIN task_authorizations parent
         ON parent.id = current_auth.parent_authorization_id
       WHERE current_auth.task_id = ?
         AND current_auth.authorization_type IN
           ('plan_approval', 'direct_execution_plan_grant', 'continue_execution', 'retry_execution')
       ORDER BY current_auth.id DESC LIMIT 1 FOR UPDATE`,
      [taskId]
    )
    return isExecutionAuthorizationCompatible(
      directExecution,
      authorization || undefined,
      expectedPlanSha256
    )
      ? authorization || undefined
      : undefined
  }

  private async assertExecutionTransitionAuthorizedWithClient(
    client: DbClient,
    taskId: string,
    task: {
      auto_execute: string | number | boolean
      final_plan: string | FinalPlan | null
    }
  ): Promise<void> {
    const finalPlan = this.safeJsonParse<FinalPlan | null>(task.final_plan, null)
    if (!finalPlan?.content) throw new ExecutionApprovalRequiredError()
    const authorization = await this.findCompatibleExecutionAuthorizationWithClient(
      client,
      taskId,
      databaseBoolean(task.auto_execute),
      sha256(finalPlan.content)
    )
    if (!authorization) throw new ExecutionApprovalRequiredError()
  }

  private async assertTaskWriterBoundaryWithClient(
    client: DbClient,
    taskId: string
  ): Promise<void> {
    const localRunId = this.locallyOwnedRuns.get(taskId)
    if (localRunId && this.leaseLostRunIds.has(localRunId)) {
      throw new StaleRunWriterError(localRunId, 'heartbeat failed; local writer is quarantined')
    }
    const active = await client.queryOne<{ run_id: string | number }>(
      `SELECT lease.run_id
       FROM control_plane_leases lease
       INNER JOIN task_runs run ON run.id = lease.run_id
       WHERE lease.resource_type = 'task' AND run.task_id = ?
         AND lease.holder_id IS NOT NULL AND lease.expires_at > UTC_TIMESTAMP(3)
       LIMIT 1`,
      [taskId]
    )
    if (active) {
      const activeRunId = String(active.run_id)
      if (this.locallyOwnedRuns.get(taskId) === activeRunId) {
        return
      }
      throw new StaleRunWriterError(
        activeRunId,
        'task state cannot change outside its active run boundary'
      )
    }
    if (localRunId) {
      throw new StaleRunWriterError(localRunId, 'locally owned task lease expired or was taken over')
    }
  }

  private async withTaskMutationTransaction<T>(
    taskId: string,
    operation: (client: DbClient) => Promise<T>
  ): Promise<T> {
    return withTransaction(async client => {
      const task = await client.queryOne<{ id: string | number }>(
        'SELECT id FROM tasks WHERE id = ? FOR UPDATE',
        [taskId]
      )
      if (!task) throw new Error(`Task ${taskId} not found`)
      await this.assertTaskWriterBoundaryWithClient(client, taskId)
      return operation(client)
    })
  }

  private async usesNormalizedHistoryWithClient(
    client: DbClient,
    taskId: string
  ): Promise<boolean> {
    const row = await client.queryOne<{ history_storage_version: string | number }>(
      'SELECT history_storage_version FROM tasks WHERE id = ?',
      [taskId]
    )
    if (!row) throw new Error(`Task ${taskId} not found`)
    return Number(row.history_storage_version) === TASK_HISTORY_STORAGE_VERSION
  }

  private async hasAuditedVerificationWaiverWithClient(
    client: DbClient,
    task: TaskSession
  ): Promise<boolean> {
    const waiver = task.verificationWaiver
    const latest = task.executionVersions.at(-1)
    const waiverUsed = latest?.verificationResults?.some(result => result.waived === true) === true
    if (!waiverUsed) return true
    if (!waiver) return false
    const audit = await client.queryOne<{ id: string | number }>(
      `SELECT id FROM task_audit_events
       WHERE task_id = ? AND request_id = ? AND actor_type = 'human'
         AND (
           JSON_UNQUOTE(JSON_EXTRACT(payload, '$.verificationWaiver.id')) = ? OR
           JSON_UNQUOTE(JSON_EXTRACT(payload, '$.metadata.verificationWaiver.id')) = ?
         )
       ORDER BY id ASC LIMIT 1 FOR SHARE`,
      [task.id, waiver.auditRequestId, waiver.id, waiver.id]
    )
    return Boolean(audit)
  }

  private async lockTaskForRunWithClient(client: DbClient, runId: string): Promise<string> {
    const run = await client.queryOne<{ task_id: string | number }>(
      'SELECT task_id FROM task_runs WHERE id = ?',
      [runId]
    )
    if (!run) throw new StaleRunWriterError(runId, 'run does not exist')
    const taskId = String(run.task_id)
    const task = await client.queryOne<{ id: string | number }>(
      'SELECT id FROM tasks WHERE id = ? FOR UPDATE',
      [taskId]
    )
    if (!task) throw new StaleRunWriterError(runId, 'task does not exist')
    return taskId
  }

  /**
   * 删除任务
   */
  async deleteTask(taskId: string): Promise<'deleted' | 'not_found' | 'active'> {
    const worktree = await getTaskWorktree(taskId)
    if (worktree && worktree.state !== 'removed') return 'active'
    const outcome = await withTransaction(async client => {
      const task = await client.queryOne<{ status: TaskStatus }>(
        'SELECT status FROM tasks WHERE id = ? FOR UPDATE',
        [taskId]
      )
      if (!task) return 'not_found' as const
      const activeRun = await client.queryOne<{ id: string | number }>(
        `SELECT id FROM task_runs
         WHERE task_id = ? AND status IN ('running', 'paused')
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [taskId]
      )
      const activeLease = await client.queryOne<{ resource_key_sha256: string }>(
        `SELECT lease.resource_key_sha256
         FROM control_plane_leases lease
         INNER JOIN task_runs run ON run.id = lease.run_id
         WHERE run.task_id = ? AND lease.holder_id IS NOT NULL
           AND lease.expires_at > UTC_TIMESTAMP(3)
         LIMIT 1 FOR UPDATE`,
        [taskId]
      )
      if (
        activeRun ||
        activeLease ||
        ['executing', 'reviewing'].includes(task.status) ||
        this.locallyOwnedRuns.has(taskId)
      ) {
        return 'active' as const
      }
      const result = await client.execute('DELETE FROM tasks WHERE id = ?', [taskId])
      return result.affectedRows === 1 ? ('deleted' as const) : ('not_found' as const)
    })
    if (outcome === 'deleted') this.emit('task:deleted', taskId)
    return outcome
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
      timestamp: new Date()
    }

    // 使用 JSON_ARRAY_APPEND 增量追加，避免全量读写
    const result = await this.withTaskMutationTransaction(taskId, async client => {
      if (await this.usesNormalizedHistoryWithClient(client, taskId)) {
        await appendTaskHistoryRecordWithClient(client, {
          taskId,
          kind: 'message',
          logicalId: message.id,
          payload: message
        })
        return { affectedRows: 1 }
      }
      return client.execute(
        `UPDATE tasks SET messages = JSON_ARRAY_APPEND(
          COALESCE(messages, '[]'),
          '$',
          CAST(? AS JSON)
        ), message_count = message_count + 1, updated_at = UTC_TIMESTAMP() WHERE id = ?`,
        [JSON.stringify(message), taskId]
      )
    })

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
    return this.withTaskMutationTransaction(taskId, async client => {
      const normalized = await this.usesNormalizedHistoryWithClient(client, taskId)
      const row = await client.queryOne<Record<string, unknown>>(
        normalized
          ? 'SELECT plan_version_count as count FROM tasks WHERE id = ?'
          : "SELECT JSON_LENGTH(COALESCE(plan_versions, '[]')) as count FROM tasks WHERE id = ?",
        [taskId]
      )
      if (!row) throw new Error('Task not found')
      const version: PlanVersion = {
        version: Number(row.count || 0) + 1,
        content,
        author: 'A',
        timestamp: new Date()
      }
      if (normalized) {
        await appendTaskHistoryRecordWithClient(client, {
          taskId,
          kind: 'plan_version',
          payload: version
        })
      } else {
        await client.execute(
          `UPDATE tasks SET plan_versions = JSON_ARRAY_APPEND(
            COALESCE(plan_versions, '[]'),
            '$',
            CAST(? AS JSON)
          ), plan_version_count = plan_version_count + 1, updated_at = UTC_TIMESTAMP() WHERE id = ?`,
          [JSON.stringify(version), taskId]
        )
      }
      return version
    })
  }

  /**
   * 保存最终方案
   */
  async saveFinalPlan(taskId: string, finalPlan: FinalPlan): Promise<void> {
    await this.withTaskLock(taskId, async () => {
      const session = await this.getTask(taskId)
      if (!session) throw new Error('Task not found')

      session.finalPlan = finalPlan
      await this.withTaskMutationTransaction(taskId, client =>
        client.execute(
          'UPDATE tasks SET final_plan = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
          [JSON.stringify(finalPlan), taskId]
        )
      )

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
  async saveHumanApproval(
    taskId: string,
    approval: HumanApproval,
    authorizationContext?: HumanAuthorizationContext
  ): Promise<boolean> {
    const nextStatus: TaskStatus = approval.approved ? 'approved' : 'planning'
    const clearRejectedPlan = approval.approved ? '' : ', final_plan = NULL'
    const downgradeUnattended = approval.approved && authorizationContext?.downgradeUnattended === true
    const restoreManualPolicy = downgradeUnattended ? ', auto_execute = 0' : ''
    const requestId = authorizationContext?.requestId || `internal:${randomUUID()}`
    const actorLabel = authorizationContext?.actorLabel || 'internal'
    const saved = await withTransaction(async client => {
      const result = await client.execute(
        `UPDATE tasks SET human_approval = ?, status = ?${clearRejectedPlan}${restoreManualPolicy}, updated_at = UTC_TIMESTAMP()
         WHERE id = ? AND status = 'plan_ready'`,
        [JSON.stringify(approval), nextStatus, taskId]
      )
      if (result.affectedRows === 0) return false

      if (approval.approved) {
        if (downgradeUnattended) {
          await appendTaskAuditEventWithClient(client, {
            taskId,
            eventType: 'execution_policy.downgraded_to_manual',
            actorType: 'human',
            requestId,
            payload: { actorLabel, reason: 'explicit_plan_approval' }
          })
        }
        await createTaskAuthorizationWithClient(client, {
          taskId,
          authorizationType: 'plan_approval',
          actorType: 'human',
          actorLabel,
          requestId,
          planContent: authorizationContext?.planContent,
          metadata: { feedbackSha256: approval.feedback ? sha256(approval.feedback) : null }
        })
      } else {
        await appendTaskAuditEventWithClient(client, {
          taskId,
          eventType: 'plan.rejected',
          actorType: 'human',
          requestId,
          payload: {
            actorLabel,
            feedbackSha256: approval.feedback ? sha256(approval.feedback) : null
          }
        })
      }
      return true
    })
    if (!saved) return false

    this.emit('status:changed', taskId, nextStatus)
    this.emit('task:updated', taskId)
    return true
  }

  /** Bind an unattended creation consent to the concrete final plan before any write run. */
  async recordDirectExecutionPlanGrant(
    taskId: string,
    planContent: string,
    requestId: string,
    actorType: 'human' | 'system',
    planRunId?: string
  ): Promise<string> {
    return withTransaction(async client => {
      const planSha256 = sha256(planContent)
      const existing = await client.queryOne<{ id: string | number }>(
        `SELECT id FROM task_authorizations
         WHERE task_id = ? AND authorization_type = 'direct_execution_plan_grant'
           AND plan_sha256 = ? ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [taskId, planSha256]
      )
      if (existing) return String(existing.id)

      await enforceDirectExecutionPolicyWithClient(client, taskId, requestId, planSha256)

      const parent = await client.queryOne<{
        id: string | number
        authorization_type: string
        risk_acknowledged: string | number | boolean
      }>(
        `SELECT id, authorization_type, risk_acknowledged FROM task_authorizations
         WHERE task_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [taskId]
      )
      if (
        !parent ||
        !databaseBoolean(parent.risk_acknowledged) ||
        !['direct_execution_consent', 'direct_execution_plan_grant'].includes(
          parent.authorization_type
        )
      ) {
        throw new DirectExecutionConsentRequiredError()
      }
      return createTaskAuthorizationWithClient(client, {
        taskId,
        authorizationType: 'direct_execution_plan_grant',
        actorType,
        actorLabel: actorType === 'human' ? 'local-user' : 'control-plane',
        requestId,
        riskAcknowledged: true,
        planContent,
        parentAuthorizationId: String(parent.id),
        metadata: { planRunId: planRunId || null }
      })
    })
  }

  async recordExecutionContinuationAuthorization(
    taskId: string,
    requestId: string,
    authorizationType: 'continue_execution' | 'retry_execution',
    metadata: Record<string, unknown> = {}
  ): Promise<string> {
    return withTransaction(async client => {
      const task = await client.queryOne<{
        final_plan: string | FinalPlan | null
        auto_execute: string | number | boolean
      }>(
        'SELECT final_plan, auto_execute FROM tasks WHERE id = ? FOR UPDATE',
        [taskId]
      )
      if (!task) throw new Error(`Task ${taskId} not found`)
      const finalPlan = this.safeJsonParse<FinalPlan | null>(task.final_plan, null)
      if (!finalPlan?.content) {
        throw new Error('Execution continuation cannot be authorized without a final plan')
      }
      const planSha256 = sha256(finalPlan.content)
      if (databaseBoolean(task.auto_execute)) {
        await enforceDirectExecutionPolicyWithClient(client, taskId, requestId, planSha256)
      }
      const baseAuthorization = await client.queryOne<{ id: string | number }>(
        `SELECT id FROM task_authorizations
         WHERE task_id = ? AND plan_sha256 = ? AND authorization_type ${
           databaseBoolean(task.auto_execute)
             ? "= 'direct_execution_plan_grant'"
             : "IN ('plan_approval', 'direct_execution_plan_grant')"
         }
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [taskId, planSha256]
      )
      const priorExecuteRun = await client.queryOne<{ id: string | number }>(
        "SELECT id FROM task_runs WHERE task_id = ? AND run_type = 'execute' ORDER BY id DESC LIMIT 1 FOR UPDATE",
        [taskId]
      )
      if (
        !baseAuthorization &&
        (databaseBoolean(task.auto_execute) || !priorExecuteRun)
      ) {
        throw new ExecutionApprovalRequiredError()
      }
      return createTaskAuthorizationWithClient(client, {
        taskId,
        authorizationType,
        actorType: 'human',
        actorLabel: 'local-user',
        requestId,
        planContent: finalPlan.content,
        parentAuthorizationId: baseAuthorization ? String(baseAuthorization.id) : undefined,
        metadata: {
          ...metadata,
          priorExecuteRunId: priorExecuteRun ? String(priorExecuteRun.id) : null
        }
      })
    })
  }

  async hasExecutionContinuationBasis(taskId: string): Promise<boolean> {
    const task = await queryOne<{ final_plan: string | FinalPlan | null }>(
      'SELECT final_plan FROM tasks WHERE id = ?',
      [taskId]
    )
    if (!task) return false
    const finalPlan = this.safeJsonParse<FinalPlan | null>(task.final_plan, null)
    if (!finalPlan?.content) return false
    const [authorization, priorRun] = await Promise.all([
      queryOne<{ id: string | number }>(
        `SELECT id FROM task_authorizations
         WHERE task_id = ? AND plan_sha256 = ?
           AND authorization_type IN ('plan_approval', 'direct_execution_plan_grant')
         ORDER BY id DESC LIMIT 1`,
        [taskId, sha256(finalPlan.content)]
      ),
      queryOne<{ id: string | number }>(
        "SELECT id FROM task_runs WHERE task_id = ? AND run_type = 'execute' ORDER BY id DESC LIMIT 1",
        [taskId]
      )
    ])
    return Boolean(authorization || priorRun)
  }

  /**
   * 添加执行版本（使用 JSON_ARRAY_APPEND 增量更新）
   */
  async addExecutionVersion(
    taskId: string,
    version: Omit<ExecutionVersion, 'version' | 'timestamp'>
  ): Promise<ExecutionVersion> {
    const fullVersion = await this.withTaskMutationTransaction(taskId, async client => {
      const normalized = await this.usesNormalizedHistoryWithClient(client, taskId)
      const row = await client.queryOne<Record<string, unknown>>(
        normalized
          ? 'SELECT execution_version_count as count FROM tasks WHERE id = ?'
          : "SELECT JSON_LENGTH(COALESCE(execution_versions, '[]')) as count FROM tasks WHERE id = ?",
        [taskId]
      )
      if (!row) throw new Error('Task not found')
      const next: ExecutionVersion = {
        ...version,
        version: Number(row.count || 0) + 1,
        timestamp: new Date()
      }
      if (normalized) {
        await appendTaskHistoryRecordWithClient(client, {
          taskId,
          kind: 'execution_version',
          payload: next
        })
      } else {
        await client.execute(
          `UPDATE tasks SET execution_versions = JSON_ARRAY_APPEND(
            COALESCE(execution_versions, '[]'),
            '$',
            CAST(? AS JSON)
          ), execution_version_count = execution_version_count + 1,
             updated_at = UTC_TIMESTAMP() WHERE id = ?`,
          [JSON.stringify(next), taskId]
        )
      }
      return next
    })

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
        fingerprint: issue.fingerprint || createIssueFingerprint(issue),
        status: issue.status || (issue.decision === 'rejected' ? 'waived' : 'open'),
        sources:
          issue.sources?.length
            ? issue.sources
            : [
                {
                  source: issue.source || 'review',
                  agent: review.agent,
                  runId: review.runId,
                  snapshotId: review.workspaceSnapshotId,
                  executionVersion: review.version,
                  observedAt: new Date()
                }
              ]
      })),
      id: randomUUID(),
      timestamp: new Date()
    }

    // 使用 JSON_ARRAY_APPEND 增量追加
    await this.withTaskMutationTransaction(taskId, async client => {
      if (await this.usesNormalizedHistoryWithClient(client, taskId)) {
        await appendTaskHistoryRecordWithClient(client, {
          taskId,
          kind: 'code_review',
          logicalId: fullReview.id,
          payload: fullReview
        })
        return
      }
      await client.execute(
        `UPDATE tasks SET code_reviews = JSON_ARRAY_APPEND(
          COALESCE(code_reviews, '[]'),
          '$',
          CAST(? AS JSON)
        ), code_review_count = code_review_count + 1,
           updated_at = UTC_TIMESTAMP() WHERE id = ?`,
        [JSON.stringify(fullReview), taskId]
      )
    })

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
      await this.withTaskMutationTransaction(taskId, async client => {
        const task = await client.queryOne<{
          status: TaskStatus
          code_reviews: string | CodeReview[]
          history_storage_version: string | number
        }>('SELECT status, code_reviews, history_storage_version FROM tasks WHERE id = ?', [taskId])
        if (!task) throw new Error('Task not found')
        if (task.status !== 'reviewing') {
          throw new Error('Review decisions are only accepted while the task is reviewing')
        }
        const reviews =
          Number(task.history_storage_version) === TASK_HISTORY_STORAGE_VERSION
            ? ((await loadTaskHistoryCollections(taskId, client)).codeReviews as CodeReview[])
            : this.safeJsonParse<CodeReview[]>(task.code_reviews, [])
        const review = reviews[reviewIndex]
        if (!review) throw new Error('Review not found')
        const issue = review.issues[issueIndex]
        if (!issue) throw new Error('Issue not found')
        const paused = await client.queryOne<{ id: string | number }>(
          "SELECT id FROM task_runs WHERE id = ? AND task_id = ? AND status = 'paused' FOR UPDATE",
          [review.runId || null, taskId]
        )
        if (!paused) throw new Error('Review issue does not belong to the current paused run')
        applyIssueDecision(issue, review, decision, comment)
        if (Number(task.history_storage_version) === TASK_HISTORY_STORAGE_VERSION) {
          await replaceTaskHistoryKindWithClient(client, taskId, 'code_review', reviews)
        } else {
          await client.execute(
            'UPDATE tasks SET code_reviews = ?, code_review_count = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
            [JSON.stringify(reviews), reviews.length, taskId]
          )
        }
      })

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
      await this.withTaskMutationTransaction(taskId, async client => {
        const task = await client.queryOne<{
          status: TaskStatus
          code_reviews: string | CodeReview[]
          history_storage_version: string | number
        }>('SELECT status, code_reviews, history_storage_version FROM tasks WHERE id = ?', [taskId])
        if (!task) throw new Error('Task not found')
        if (task.status !== 'reviewing') {
          throw new Error('Review decisions are only accepted while the task is reviewing')
        }
        const reviews =
          Number(task.history_storage_version) === TASK_HISTORY_STORAGE_VERSION
            ? ((await loadTaskHistoryCollections(taskId, client)).codeReviews as CodeReview[])
            : this.safeJsonParse<CodeReview[]>(task.code_reviews, [])
        const review = reviews.find(item => item.id === reviewId)
        if (!review) throw new Error('Review not found')
        const issue = review.issues.find(item => item.id === issueId)
        if (!issue) throw new Error('Issue not found')
        const paused = await client.queryOne<{ id: string | number }>(
          "SELECT id FROM task_runs WHERE id = ? AND task_id = ? AND status = 'paused' FOR UPDATE",
          [review.runId || null, taskId]
        )
        if (!paused) throw new Error('Review issue does not belong to the current paused run')
        applyIssueDecision(issue, review, decision, comment)
        if (Number(task.history_storage_version) === TASK_HISTORY_STORAGE_VERSION) {
          await replaceTaskHistoryKindWithClient(client, taskId, 'code_review', reviews)
        } else {
          await client.execute(
            'UPDATE tasks SET code_reviews = ?, code_review_count = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
            [JSON.stringify(reviews), reviews.length, taskId]
          )
        }
      })
      this.emit('task:updated', taskId)
    })
  }

  /**
   * 在任务锁内原子更新完整审查证据。生命周期协调器用它同时完成历史状态变更、
   * B/C 根因合并和新审查追加，避免并发 JSON_ARRAY_APPEND 产生重复 canonical issue。
   */
  async reconcileCodeReviews(
    taskId: string,
    reconcile: (reviews: CodeReview[]) => CodeReview[]
  ): Promise<CodeReview[]> {
    return this.withTaskLock(taskId, async () => {
      const session = await this.getTask(taskId)
      if (!session) throw new Error('Task not found')
      const nextReviews = reconcile(session.codeReviews)
      await this.withTaskMutationTransaction(taskId, async client => {
        if (await this.usesNormalizedHistoryWithClient(client, taskId)) {
          await replaceTaskHistoryKindWithClient(client, taskId, 'code_review', nextReviews)
          return
        }
        await client.execute(
          'UPDATE tasks SET code_reviews = ?, code_review_count = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
          [JSON.stringify(nextReviews), nextReviews.length, taskId]
        )
      })
      this.emit('task:updated', taskId)
      return nextReviews
    })
  }

  /**
   * Atomically records the human acceptance evidence and completes the task. Persisted evidence
   * is re-evaluated under the task row lock so a concurrent guidance/review mutation cannot be
   * accepted by a stale request.
   */
  async acceptTask(taskId: string, context: HumanAcceptanceContext): Promise<boolean> {
    const accepted = await withTransaction(async client => {
      const row = await client.queryOne<TaskRow>(
        'SELECT * FROM tasks WHERE id = ? FOR UPDATE',
        [taskId]
      )
      if (!row || row.status !== 'awaiting_acceptance') return false
      await this.assertTaskWriterBoundaryWithClient(client, taskId)
      const normalizedHistory =
        Number(row.history_storage_version || 0) === TASK_HISTORY_STORAGE_VERSION
          ? await loadTaskHistoryCollections(taskId, client)
          : undefined
      const task = this.rowToSession(row, normalizedHistory)
      const verificationProfileProjectPath = getVerificationProfileProjectPath(task)
      if (!verificationProfileProjectPath) return false
      const currentVerificationProfile = await resolveVerificationProfileWithClient(
        client,
        verificationProfileProjectPath,
        task.projectPath || verificationProfileProjectPath
      )
      const gate = evaluateAcceptanceEvidence(task, {
        verificationProfile: currentVerificationProfile
      })
      if (
        !gate.allowed ||
        !gate.expectedRunId ||
        !gate.expectedSnapshotId ||
        !(await this.hasAuditedVerificationWaiverWithClient(client, task))
      ) return false

      const evidenceRootSha256 = sha256(
        JSON.stringify({
          runId: gate.expectedRunId,
          executionVersion: gate.expectedExecutionVersion,
          workspaceSnapshotId: gate.expectedSnapshotId,
          guidanceId: gate.expectedGuidanceId || null,
          reviewers: gate.successfulReviewers,
          verificationProfile: {
            profileSha256: currentVerificationProfile.profileSha256,
            version: currentVerificationProfile.version
          },
          verification: task.executionVersions.at(-1)?.verificationResults || []
        })
      )
      const message: ChatMessage = {
        id: randomUUID(),
        role: 'human',
        type: 'decision',
        content: '✅ 人工验收通过，任务完成。',
        metadata: { action: 'human-acceptance', provenance: 'local-control' },
        timestamp: new Date()
      }
      if (normalizedHistory) {
        await appendTaskHistoryRecordWithClient(client, {
          taskId,
          kind: 'message',
          logicalId: message.id,
          payload: message
        })
      }
      const updated = await client.execute(
        normalizedHistory
          ? `UPDATE tasks SET status = 'completed', updated_at = UTC_TIMESTAMP(3)
             WHERE id = ? AND status = 'awaiting_acceptance'`
          : `UPDATE tasks
             SET status = 'completed',
                 messages = JSON_ARRAY_APPEND(COALESCE(messages, '[]'), '$', CAST(? AS JSON)),
                 message_count = message_count + 1,
                 updated_at = UTC_TIMESTAMP(3)
             WHERE id = ? AND status = 'awaiting_acceptance'`,
        normalizedHistory ? [taskId] : [JSON.stringify(message), taskId]
      )
      if (updated.affectedRows !== 1) return false
      await appendTaskAuditEventWithClient(client, {
        taskId,
        runId: gate.expectedRunId,
        eventType: 'task.human_accepted',
        actorType: 'human',
        requestId: context.requestId,
        payload: {
          actorLabel: context.actorLabel,
          evidenceRootSha256,
          executionVersion: gate.expectedExecutionVersion,
          workspaceSnapshotId: gate.expectedSnapshotId,
          guidanceId: gate.expectedGuidanceId || null,
          reviewers: gate.successfulReviewers,
          verificationProfileSha256: currentVerificationProfile.profileSha256,
          verificationProfileVersion: currentVerificationProfile.version
        }
      })
      await appendTaskAuditEventWithClient(client, {
        taskId,
        runId: gate.expectedRunId,
        eventType: 'task.status_changed',
        actorType: 'human',
        requestId: context.requestId,
        payload: {
          actorLabel: context.actorLabel,
          from: 'awaiting_acceptance',
          to: 'completed',
          evidenceRootSha256,
          atomicHumanAcceptance: true
        }
      })
      return message
    })
    if (!accepted) return false
    this.emit('message:added', taskId, accepted)
    this.emit('status:changed', taskId, 'completed')
    this.emit('task:updated', taskId)
    return true
  }

  /**
   * 设置任务的基准 commit（严格分支模式）
   */
  async setBaseCommit(taskId: string, baseCommit: string): Promise<void> {
    await this.withTaskMutationTransaction(taskId, client =>
      client.execute(
        'UPDATE tasks SET base_commit = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
        [baseCommit, taskId]
      )
    )
  }

  /**
   * 更新任务级别的 Agent 配置覆盖
   */
  async updateAgentConfig(taskId: string, configs: TaskAgentConfigUpdate[]): Promise<void> {
    await this.withTaskLock(taskId, async () => {
      const session = await this.getTask(taskId)
      if (!session) throw new Error('Task not found')

      // 合并到现有配置：保留未提及的角色
      const merged = mergeTaskAgentConfigs(session.agentConfig || [], configs)

      await this.withTaskMutationTransaction(taskId, client =>
        client.execute(
          'UPDATE tasks SET agent_config = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
          [JSON.stringify(merged), taskId]
        )
      )

      session.agentConfig = merged
      this.emit('task:updated', taskId)
    })
  }

  /**
   * Persist a global Agent snapshot only when no durable run can still consume the old adapter
   * set. Locking the settings row composes with admission's FOR SHARE read, closing the
   * cross-instance check/update race.
   */
  async updateGlobalAgentConfigIfIdle(config: unknown): Promise<boolean> {
    const parsed = parseGlobalAgentConfig(config)
    return withTransaction(async client => {
      await client.queryOne<{ key: string }>(
        "SELECT `key` FROM settings WHERE `key` = 'agent_config' FOR UPDATE"
      )
      const liveRun = await client.queryOne<{ id: string | number }>(
        `SELECT run.id
         FROM task_runs run
         LEFT JOIN control_plane_leases lease ON lease.run_id = run.id
         WHERE run.status IN ('running', 'paused')
           AND (lease.holder_id IS NULL OR lease.expires_at > UTC_TIMESTAMP(3))
         ORDER BY run.id DESC LIMIT 1 FOR UPDATE`
      )
      if (liveRun) return false
      const serialized = JSON.stringify(parsed)
      await client.execute(
        `INSERT INTO settings (\`key\`, value) VALUES ('agent_config', ?)
         ON DUPLICATE KEY UPDATE value = ?`,
        [serialized, serialized]
      )
      return true
    })
  }

  /** Serialize commit/rollback with execute admission across every control-plane instance. */
  async withProjectOperationBoundary<T>(
    taskId: string,
    context: ProjectOperationContext,
    operation: (task: TaskSession) => Promise<T>
  ): Promise<T> {
    const initial = await queryOne<{ project_path: string | null }>(
      'SELECT project_path FROM tasks WHERE id = ?',
      [taskId]
    )
    if (!initial) throw new Error('Task not found')
    if (!initial.project_path) throw new Error('Task has no project path')
    const canonicalProject = canonicalizeProjectLeasePath(initial.project_path)
    const lockName = sha256(`project-operation:${canonicalProject}`)
    return withNamedDatabaseLock(lockName, 0, async () => {
      const task = await withTransaction(async client => {
        const row = await client.queryOne<TaskRow>(
          'SELECT * FROM tasks WHERE id = ? FOR UPDATE',
          [taskId]
        )
        if (!row) throw new Error('Task not found')
        const lockedTask = this.rowToSession(row)
        if (
          !lockedTask.projectPath ||
          canonicalizeProjectLeasePath(lockedTask.projectPath) !== canonicalProject
        ) {
          throw new ProjectOperationConflictError('Task project changed before the operation lock')
        }
        const liveProjectLease = await client.queryOne<{ run_id: string | number }>(
          `SELECT run_id FROM control_plane_leases
           WHERE resource_type = 'project' AND canonical_resource = ?
             AND holder_id IS NOT NULL AND expires_at > UTC_TIMESTAMP(3)
           LIMIT 1 FOR UPDATE`,
          [`project:${canonicalProject}`]
        )
        const activeTaskRun = await client.queryOne<{ id: string | number }>(
          `SELECT id FROM task_runs WHERE task_id = ? AND status IN ('running', 'paused')
           ORDER BY id DESC LIMIT 1 FOR UPDATE`,
          [taskId]
        )
        if (
          liveProjectLease ||
          activeTaskRun ||
          ['executing', 'reviewing'].includes(lockedTask.status) ||
          this.locallyOwnedRuns.has(taskId)
        ) {
          throw new ProjectOperationConflictError()
        }
        await appendTaskAuditEventWithClient(client, {
          taskId,
          eventType: `project_operation.${context.operation}.started`,
          actorType: 'human',
          requestId: context.requestId,
          payload: {
            actorLabel: context.actorLabel,
            canonicalProjectSha256: sha256(canonicalProject)
          }
        })
        return lockedTask
      })
      try {
        const result = await operation(task)
        await appendTaskAuditEvent({
          taskId,
          eventType: `project_operation.${context.operation}.completed`,
          actorType: 'human',
          requestId: context.requestId,
          payload: {
            actorLabel: context.actorLabel,
            canonicalProjectSha256: sha256(canonicalProject)
          }
        })
        return result
      } catch (error) {
        await appendTaskAuditEvent({
          taskId,
          eventType: `project_operation.${context.operation}.failed`,
          actorType: 'human',
          requestId: context.requestId,
          payload: {
            actorLabel: context.actorLabel,
            canonicalProjectSha256: sha256(canonicalProject),
            errorSha256: sha256(error instanceof Error ? error.message : String(error))
          }
        }).catch(() => undefined)
        throw error
      }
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
      await this.withTaskMutationTransaction(taskId, async client => {
        const row = await client.queryOne<{ token_usage: string | TaskSession['tokenUsage'] | null }>(
          'SELECT token_usage FROM tasks WHERE id = ?',
          [taskId]
        )
        const tokenUsage = this.safeJsonParse<TaskSession['tokenUsage']>(row?.token_usage, [])
        const existing = tokenUsage.find(t => t.agent === agent)
        if (existing) {
          existing.inputTokens += inputTokens
          existing.outputTokens += outputTokens
          existing.totalTokens += inputTokens + outputTokens
          existing.estimatedCost += estimatedCost
        } else {
          tokenUsage.push({
            agent,
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
            estimatedCost
          })
        }
        await client.execute(
          'UPDATE tasks SET token_usage = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
          [JSON.stringify(tokenUsage), taskId]
        )
      })

      // 发射事件通知前端
      this.emit('task:updated', taskId)
    })
  }

  // ----------------------------------------------------------
  // 内部方法
  // ----------------------------------------------------------

  private async saveMessages(taskId: string, messages: ChatMessage[]): Promise<void> {
    await execute('UPDATE tasks SET messages = ?, message_count = ? WHERE id = ?', [
      JSON.stringify(messages),
      messages.length,
      taskId
    ])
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
  private rowToSession(row: TaskRow, normalized?: TaskHistoryCollections): TaskSession {
    const messages: ChatMessage[] = normalized
      ? (normalized.messages as ChatMessage[])
      : this.safeJsonParse(row.messages, [])
    const planVersions: PlanVersion[] = normalized
      ? (normalized.planVersions as PlanVersion[])
      : this.safeJsonParse(row.plan_versions, [])
    const finalPlan = this.safeJsonParse(row.final_plan, null)
    const executionVersions = (normalized
      ? (normalized.executionVersions as ExecutionVersion[])
      : this.safeJsonParse<ExecutionVersion[]>(row.execution_versions, [])
    ).map(version => ({
      ...version,
      runId: version.runId === undefined ? undefined : String(version.runId)
    }))
    const codeReviews = (normalized
      ? (normalized.codeReviews as CodeReview[])
      : this.safeJsonParse<CodeReview[]>(row.code_reviews, [])
    ).map(review => ({
      ...review,
      runId: review.runId === undefined ? undefined : String(review.runId)
    }))
    const pathPolicy = this.safeJsonParse<TaskPathPolicy>(row.path_policy, { allow: [], deny: [] })
    const rawWaiver = this.safeJsonParse<VerificationWaiver | null>(row.verification_waiver, null)
    const verificationWaiver =
      rawWaiver?.id &&
      rawWaiver.scope?.kind === 'verification-coverage' &&
      /^[a-f0-9]{64}$/.test(rawWaiver.scope.profileSha256) &&
      rawWaiver.auditRequestId &&
      rawWaiver.approvedBy === 'human' &&
      rawWaiver.actor?.type === 'human' &&
      rawWaiver.expiresAt
        ? {
            ...rawWaiver,
            approvedAt: new Date(rawWaiver.approvedAt),
            expiresAt: new Date(rawWaiver.expiresAt)
          }
        : null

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
        const explicitRole = content.match(/(?:^|\s)([ABC])(?:\s|\(|\/)/)?.[1]
        if (explicitRole) currentAgent = explicitRole
        else if (content.includes('Claude')) currentAgent = 'A'
        else if (content.includes('Codex')) currentAgent = 'B'
        else if (content.includes('CodeWhale')) currentAgent = 'C'
      } else if (lastMessage.role === 'A' || lastMessage.role === 'B' || lastMessage.role === 'C') {
        currentAgent = lastMessage.role
      }
    }

    // 默认 Agent 配置
    const defaultAgentConfig = createDefaultTaskAgentConfig()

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
      workspaceMode: row.workspace_mode || 'strict_branch',
      sourceProjectPath: row.source_project_path ?? undefined,
      worktreePath: row.worktree_path ?? undefined,
      pathPolicy,
      verificationWaiver,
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
      codeReviews
    }
  }

  // ============================================================
  // Task Runs（运行实例）
  // ============================================================

  /**
   * Revalidate the immutable admission boundary before an execute loop can touch Git or spawn an
   * Agent. Future internal/Harness call sites must not treat an arbitrary run ID as authorization.
   */
  async assertAdmittedExecutionRun(taskId: string, runId: string): Promise<void> {
    if (!isCanonicalPositiveBigIntId(taskId) || !isCanonicalPositiveBigIntId(runId)) {
      throw new StaleRunWriterError(runId, 'task/run ID is not a canonical positive BIGINT string')
    }
    const localRunId = this.locallyOwnedRuns.get(taskId)
    if (localRunId !== runId) {
      throw new StaleRunWriterError(runId, 'run is not owned by this SessionManager')
    }
    if (this.leaseLostRunIds.has(runId)) {
      throw new StaleRunWriterError(runId, 'heartbeat failed; local writer is quarantined')
    }

    await withTransaction(async client => {
      const lockedTaskId = await this.lockTaskForRunWithClient(client, runId)
      if (lockedTaskId !== taskId) {
        throw new StaleRunWriterError(runId, `run does not belong to task ${taskId}`)
      }
      const fence = await this.runLeaseService.assertRunWriterWithClient(client, runId, true)
      const row = await client.queryOne<{
        authorization_id: string | number | null
        config_snapshot: unknown
      }>('SELECT authorization_id, config_snapshot FROM task_runs WHERE id = ? FOR UPDATE', [runId])
      if (!row) throw new StaleRunWriterError(runId, 'run disappeared before execution')

      const evidence: AdmittedExecutionRunEvidence = {
        taskId: fence.taskId,
        runType: fence.runType,
        status: fence.status,
        authorizationId: row.authorization_id === null ? null : String(row.authorization_id),
        configSnapshot: this.safeJsonParse(row.config_snapshot, null)
      }
      const evidenceError = getAdmittedExecutionRunEvidenceError(taskId, evidence)
      if (evidenceError) throw new StaleRunWriterError(runId, evidenceError)

      const task = await client.queryOne<{
        status: TaskStatus
        auto_execute: string | number | boolean
        final_plan: string | FinalPlan | null
      }>(
        'SELECT status, auto_execute, final_plan FROM tasks WHERE id = ? FOR SHARE',
        [taskId]
      )
      if (task?.status !== 'executing') {
        throw new StaleRunWriterError(runId, 'task is not in executing state')
      }
      const authorization = await client.queryOne<ExecutionAuthorizationEvidence & {
        id: string | number
      }>(
        `SELECT current_auth.id, current_auth.authorization_type,
                current_auth.risk_acknowledged, current_auth.plan_sha256,
                parent.authorization_type AS parent_authorization_type,
                parent.risk_acknowledged AS parent_risk_acknowledged,
                parent.plan_sha256 AS parent_plan_sha256
           FROM task_authorizations current_auth
           LEFT JOIN task_authorizations parent
             ON parent.id = current_auth.parent_authorization_id
          WHERE current_auth.id = ? AND current_auth.task_id = ?
          FOR SHARE`,
        [evidence.authorizationId, taskId]
      )
      if (!authorization) {
        throw new StaleRunWriterError(runId, 'persisted execution authorization is missing')
      }
      const finalPlan = this.safeJsonParse<FinalPlan | null>(task.final_plan, null)
      if (
        !finalPlan?.content ||
        !isExecutionAuthorizationCompatible(
          databaseBoolean(task.auto_execute),
          authorization,
          sha256(finalPlan.content)
        )
      ) {
        throw new StaleRunWriterError(
          runId,
          'persisted execution authorization no longer matches the current plan and policy'
        )
      }
      await assertTaskDependenciesCompletedWithClient(client, taskId)
      const currentDependencyGate = getTaskDependencyAdmissionProjection(
        await getTaskDependencyState(taskId, client)
      )
      const admittedDependencyGate = (
        evidence.configSnapshot as { dependencyGate: unknown }
      ).dependencyGate
      if (canonicalJson(currentDependencyGate) !== canonicalJson(admittedDependencyGate)) {
        throw new StaleRunWriterError(
          runId,
          'task dependencies changed or drifted after atomic run admission'
        )
      }
      const currentEvidenceReferences = getTaskEvidenceReferenceAdmissionProjection(
        await assertTaskEvidenceReferencesValidWithClient(client, taskId)
      )
      const admittedEvidenceReferences = (
        evidence.configSnapshot as { evidenceReferenceGate: unknown }
      ).evidenceReferenceGate
      if (
        canonicalJson(currentEvidenceReferences) !== canonicalJson(admittedEvidenceReferences)
      ) {
        throw new StaleRunWriterError(
          runId,
          'evidence references changed or drifted after atomic run admission'
        )
      }
    })
  }

  /**
   * 创建运行实例
   */
  async createTaskRun(
    taskId: string,
    runType: 'plan' | 'execute',
    agentRole: 'A' | 'B' | 'C' = 'A'
  ): Promise<string> {
    return this.admitTaskRun(taskId, runType, agentRole)
  }

  /**
   * Atomic run admission. For execute runs, transitionFrom moves the task to executing in the
   * same transaction as authorization validation, task/project lease acquisition, fencing token
   * allocation, immutable config snapshot capture, run creation, and audit append.
   */
  async admitTaskRun(
    taskId: string,
    runType: 'plan' | 'execute',
    agentRole: 'A' | 'B' | 'C' = 'A',
    options: TaskRunAdmissionOptions = {}
  ): Promise<string> {
    if (!isCanonicalPositiveBigIntId(taskId)) {
      throw new Error('Task ID must be a canonical positive BIGINT string')
    }
    if (options.pausedRunId && !isCanonicalPositiveBigIntId(options.pausedRunId)) {
      throw new Error('Paused run ID must be a canonical positive BIGINT string')
    }
    if (runType === 'plan' && options.transitionFrom) {
      throw new Error('Plan run admission cannot transition a task into executing')
    }
    if (options.pausedRunId && runType !== 'execute') {
      throw new Error('Only execute run admission can close a paused review checkpoint')
    }
    if (options.transitionFrom?.length === 0) {
      throw new Error('transitionFrom must contain at least one source status')
    }
    if (options.transitionFrom) assertLegalTaskTransitions(options.transitionFrom, 'executing')
    const projectRow =
      runType === 'execute'
        ? await queryOne<{ project_path: string | null }>(
            'SELECT project_path FROM tasks WHERE id = ?',
            [taskId]
          )
        : null
    if (runType === 'execute' && !projectRow) throw new Error(`Task ${taskId} not found`)
    const projectOperationLock = projectRow?.project_path
      ? sha256(`project-operation:${canonicalizeProjectLeasePath(projectRow.project_path)}`)
      : undefined
    const holderId = this.runLeaseService.createHolderId()
    const admitWithinProjectBoundary = () => withTransaction(async client => {
      const task = await client.queryOne<Record<string, unknown>>(
        `SELECT status, auto_execute, project_path, branch, base_commit, workspace_mode,
                source_project_path, worktree_path, path_policy,
                verification_waiver, agent_config, final_plan
         FROM tasks WHERE id = ? FOR UPDATE`,
        [taskId]
      )
      if (!task) throw new Error(`Task ${taskId} not found`)
      if (runType === 'execute' && task.workspace_mode === 'worktree') {
        const worktree = await assertTaskWorktreeReadyWithClient(client, taskId)
        if (
          String(task.project_path) !== worktree.worktreePath ||
          String(task.source_project_path) !== worktree.sourceProjectPath ||
          String(task.worktree_path) !== worktree.worktreePath
        ) {
          throw new Error('Task/worktree path binding is inconsistent')
        }
      }
      const currentStatus = task.status as TaskStatus
      if (runType === 'execute') {
        if (options.transitionFrom) {
          if (!options.transitionFrom.includes(currentStatus)) {
            throw new Error(`Task ${taskId} changed status before atomic run admission`)
          }
        } else if (currentStatus !== 'executing') {
          throw new Error('Execute run admission requires an atomic transition or executing status')
        }
        if (currentStatus === 'reviewing' && !options.pausedRunId) {
          throw new Error('Review resume requires the exact paused run to close atomically')
        }
        if (options.pausedRunId && currentStatus !== 'reviewing') {
          throw new Error('A paused review checkpoint can only be closed from reviewing state')
        }
      }

      // Dependencies are an admission invariant, not a scheduler hint. Keep upstream task rows
      // share-locked until the run, authorization and durable leases commit in this transaction.
      await assertTaskDependenciesCompletedWithClient(client, taskId)
      const dependencyState = await getTaskDependencyState(taskId, client)
      // Reusable evidence is contextual input only. Revalidate the local human-acceptance audit,
      // execution ledger, workspace manifest and every CAS object under the same admission lock;
      // a drifted pointer fails closed before authorization/leases/run creation can commit.
      const evidenceReferenceState = await assertTaskEvidenceReferencesValidWithClient(
        client,
        taskId
      )

      let pausedRun:
        | {
            id: string
            writerVersion: string
            authorizationId?: string
          }
        | undefined
      if (options.pausedRunId) {
        const row = await client.queryOne<{
          id: string | number
          task_id: string | number
          run_type: string
          status: TaskRunStatus
          writer_version: string | number
          authorization_id: string | number | null
        }>(
          `SELECT id, task_id, run_type, status, writer_version, authorization_id
           FROM task_runs WHERE id = ? FOR UPDATE`,
          [options.pausedRunId]
        )
        if (
          !row ||
          String(row.task_id) !== taskId ||
          row.run_type !== 'execute' ||
          row.status !== 'paused'
        ) {
          throw new Error('Review pause was already resumed, cancelled, or belongs to another task')
        }
        pausedRun = {
          id: String(row.id),
          writerVersion: String(row.writer_version),
          ...(row.authorization_id !== null
            ? { authorizationId: String(row.authorization_id) }
            : {})
        }
      }
      const globalSetting = await client.queryOne<{
        value: unknown
        updated_at: string | Date
      }>("SELECT value, updated_at FROM settings WHERE `key` = 'agent_config' FOR SHARE")
      if (!globalSetting) throw new Error('Global Agent configuration is not persisted')
      const globalAgentConfig = parseGlobalAgentConfig(globalSetting.value)
      const taskAgentConfig = this.safeJsonParse<TaskAgentConfig[]>(
        task.agent_config,
        createDefaultTaskAgentConfig()
      )
      const effectiveAgentConfig = resolveEffectiveAgentConfig(
        globalAgentConfig,
        taskAgentConfig,
        runType
      )
      const admittedRole = effectiveAgentConfig.find(entry => entry.role === agentRole)
      if (!admittedRole?.enabled) {
        throw new Error(`Agent role ${agentRole} is disabled in the effective run configuration`)
      }
      const directExecution = databaseBoolean(task.auto_execute)
      let authorization: (ExecutionAuthorizationEvidence & { id: string | number }) | undefined
      if (runType === 'execute') {
        if (!task.project_path) throw new Error('Execute run cannot start without a project path')
        const finalPlan = this.safeJsonParse<FinalPlan | null>(task.final_plan, null)
        if (!finalPlan?.content) throw new Error('Execute run cannot start without a final plan')
        const expectedPlanSha256 = sha256(finalPlan.content)
        if (directExecution) {
          await enforceDirectExecutionPolicyWithClient(
            client,
            taskId,
            options.requestId || `task:${taskId}:run-admission`,
            expectedPlanSha256
          )
        }
        authorization = await this.findCompatibleExecutionAuthorizationWithClient(
          client,
          taskId,
          directExecution,
          expectedPlanSha256
        )
        if (!authorization) {
          throw new Error('Execute run authorization does not match the current final plan and policy')
        }
      }
      const admission = await this.runLeaseService.acquireWithClient(client, {
        taskId,
        ...(runType === 'execute' && task.project_path
          ? { projectPath: String(task.project_path) }
          : {}),
        holderId
      })
      const configSnapshot = {
        capturedAt: new Date().toISOString(),
        approvalPolicy: directExecution ? 'direct_execution' : 'required',
        projectPath: task.project_path || null,
        branch: task.branch || null,
        baseCommit: task.base_commit || null,
        workspaceMode: task.workspace_mode || 'strict_branch',
        sourceProjectPath: task.source_project_path || null,
        worktreePath: task.worktree_path || null,
        pathPolicy: this.safeJsonParse(task.path_policy, { allow: [], deny: [] }),
        verificationWaiver: this.safeJsonParse(task.verification_waiver, null),
        taskAgentConfig,
        effectiveAgentConfig,
        globalSettingsUpdatedAt: new Date(globalSetting.updated_at).toISOString(),
        globalSettingsSha256: sha256(JSON.stringify(globalAgentConfig)),
        taskAgentConfigSha256: sha256(JSON.stringify(taskAgentConfig)),
        dependencyGate: getTaskDependencyAdmissionProjection(dependencyState),
        evidenceReferenceGate: getTaskEvidenceReferenceAdmissionProjection(evidenceReferenceState)
      }
      const runResult = await client.execute(
        `INSERT INTO task_runs
         (task_id, run_type, agent_role, authorization_id, config_snapshot,
          lease_holder_id, task_fencing_token, project_fencing_token)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          taskId,
          runType,
          agentRole,
          runType === 'execute' ? String(authorization?.id) : null,
          JSON.stringify(configSnapshot),
          admission.holderId,
          admission.taskFencingToken,
          admission.projectFencingToken || null
        ]
      )
      const runId = String(runResult.insertId)
      await this.runLeaseService.bindRunWithClient(client, runId, admission)

      if (pausedRun) {
        const closed = await client.execute(
          `UPDATE task_runs
           SET status = 'completed', completed_at = UTC_TIMESTAMP(3),
               writer_version = writer_version + 1
           WHERE id = ? AND status = 'paused' AND writer_version = ?`,
          [pausedRun.id, pausedRun.writerVersion]
        )
        if (closed.affectedRows !== 1) {
          throw new Error('Review pause changed during atomic replacement run admission')
        }
        await appendTaskAuditEventWithClient(client, {
          taskId,
          runId: pausedRun.id,
          authorizationId: pausedRun.authorizationId,
          eventType: 'run.review_checkpoint_closed',
          actorType: 'human',
          requestId: `${options.requestId || `run:${runId}:admission`}:close:${pausedRun.id}`,
          payload: {
            from: 'paused',
            to: 'completed',
            replacementRunId: runId,
            atomicReplacementAdmission: true,
            writerVersion: (BigInt(pausedRun.writerVersion) + 1n).toString()
          }
        })
      }
      if (admission.supersededRunIds.length > 0) {
        const placeholders = admission.supersededRunIds.map(() => '?').join(', ')
        await client.execute(
          `UPDATE task_runs
           SET status = 'cancelled', error_message = 'durable lease expired and was taken over',
               completed_at = UTC_TIMESTAMP(3), writer_version = writer_version + 1
           WHERE id IN (${placeholders}) AND status IN ('running', 'paused')`,
          admission.supersededRunIds
        )
      }
      await appendTaskAuditEventWithClient(client, {
        taskId,
        runId,
        authorizationId:
          runType === 'execute' && authorization ? String(authorization.id) : undefined,
        eventType: 'run.created',
        actorType: 'system',
        requestId: `run:${runId}:created`,
        payload: {
          runType,
          agentRole,
          configSnapshot,
          lease: {
            taskFencingToken: admission.taskFencingToken,
            projectFencingToken: admission.projectFencingToken || null,
            expiresAt: admission.expiresAt,
            supersededRunIds: admission.supersededRunIds
          }
        }
      })
      if (runType === 'execute' && options.transitionFrom) {
        const transitioned = await client.execute(
          `UPDATE tasks SET status = 'executing', updated_at = UTC_TIMESTAMP(3)
           WHERE id = ? AND status = ?`,
          [taskId, currentStatus]
        )
        if (transitioned.affectedRows !== 1) {
          throw new Error(`Task ${taskId} status changed during atomic run admission`)
        }
        await appendTaskAuditEventWithClient(client, {
          taskId,
          runId,
          authorizationId: authorization ? String(authorization.id) : undefined,
          eventType: 'task.status_changed',
          actorType: 'system',
          requestId: options.requestId || `run:${runId}:admission`,
          payload: {
            from: currentStatus,
            to: 'executing',
            atomicRunAdmission: true,
            taskFencingToken: admission.taskFencingToken,
            projectFencingToken: admission.projectFencingToken || null
          }
        })
      }
      return { ...runResult, transitioned: Boolean(options.transitionFrom) }
    })
    const result = projectOperationLock
      ? await withNamedDatabaseLock(projectOperationLock, 0, admitWithinProjectBoundary)
      : await admitWithinProjectBoundary()
    const runId = String(result.insertId)
    const previousLocalRunId = this.locallyOwnedRuns.get(taskId)
    if (previousLocalRunId && previousLocalRunId !== runId) {
      this.leaseLostRunIds.delete(previousLocalRunId)
    }
    this.locallyOwnedRuns.set(taskId, runId)
    this.leaseLostRunIds.delete(runId)
    this.runLeaseService.startHeartbeat(runId, error => {
      // Keep the locally-owned mapping as a quarantine marker. Without it, an expired lease with
      // no successor would make ordinary task mutations look lease-free and the stale loop could
      // continue writing while containment is still terminating its children.
      this.leaseLostRunIds.add(runId)
      this.emit('run:lease-lost', {
        taskId,
        runId,
        error: error.message
      })
    })
    this.emit('task:updated', taskId)
    if (result.transitioned) this.emit('status:changed', taskId, 'executing')
    return runId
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
    const outcome = await withTransaction(async client => {
      await this.lockTaskForRunWithClient(client, runId)
      const fence = await this.runLeaseService.assertRunWriterWithClient(client, runId, true)
      const row = await client.queryOne<{
        authorization_id: string | number | null
      }>('SELECT authorization_id FROM task_runs WHERE id = ? FOR UPDATE', [runId])
      if (!row) throw new StaleRunWriterError(runId, 'run disappeared during status update')
      const result = await client.execute(
        `UPDATE task_runs
         SET status = ?, error_message = ?, completed_at = ?, writer_version = writer_version + 1
         WHERE id = ? AND writer_version = ?${transitionGuard}`,
        [status, errorMessage || null, completedAt, runId, fence.writerVersion]
      )
      if (result.affectedRows > 0) {
        await appendTaskAuditEventWithClient(client, {
          taskId: fence.taskId,
          runId,
          authorizationId: row.authorization_id ? String(row.authorization_id) : undefined,
          eventType: 'run.status_changed',
          actorType: 'system',
          requestId: `run:${runId}:status:${randomUUID()}`,
          payload: {
            from: fence.status,
            to: status,
            errorSha256: errorMessage ? sha256(errorMessage) : null,
            writerVersion: (BigInt(fence.writerVersion) + 1n).toString(),
            taskFencingToken: fence.taskFencingToken,
            projectFencingToken: fence.projectFencingToken || null
          }
        })
        if (status !== 'running') {
          await this.runLeaseService.releaseWithClient(client, runId)
        }
      }
      return { taskId: fence.taskId, changed: result.affectedRows > 0 }
    })
    if (outcome.changed && status !== 'running') {
      this.runLeaseService.stopHeartbeat(runId)
      this.leaseLostRunIds.delete(runId)
      if (this.locallyOwnedRuns.get(outcome.taskId) === runId) {
        this.locallyOwnedRuns.delete(outcome.taskId)
      }
    }
    this.emit('task:updated', outcome.taskId)
  }

  /**
   * 更新运行实例结果
   */
  async updateTaskRunResult(runId: string, result: Record<string, unknown>): Promise<void> {
    const outcome = await withTransaction(async client => {
      await this.lockTaskForRunWithClient(client, runId)
      const fence = await this.runLeaseService.assertRunWriterWithClient(client, runId, true)
      const resultJson = JSON.stringify(result)
      const updated = await client.execute(
        `UPDATE task_runs SET result = ?, writer_version = writer_version + 1
         WHERE id = ? AND status = 'running' AND writer_version = ?`,
        [resultJson, runId, fence.writerVersion]
      )
      if (updated.affectedRows !== 1) {
        throw new StaleRunWriterError(runId, 'result optimistic version/status check failed')
      }
      await appendTaskAuditEventWithClient(client, {
        taskId: fence.taskId,
        runId,
        eventType: 'run.result_updated',
        actorType: 'system',
        requestId: `run:${runId}:result:${randomUUID()}`,
        payload: {
          resultSha256: sha256(resultJson),
          writerVersion: (BigInt(fence.writerVersion) + 1n).toString(),
          taskFencingToken: fence.taskFencingToken,
          projectFencingToken: fence.projectFencingToken || null
        }
      })
      return fence.taskId
    })
    this.emit('task:updated', outcome)
  }

  /**
   * Atomically closes an active write run boundary. No observer can see a released lease while
   * the task still claims executing, or a terminal task whose run/result/audit are incomplete.
   */
  async finalizeTaskRunBoundary(input: TaskRunBoundaryInput): Promise<boolean> {
    if (input.fromTaskStatuses.length === 0) return false
    if (input.taskStatus === 'awaiting_acceptance' || input.taskStatus === 'completed') {
      throw new Error(`${input.taskStatus} requires its dedicated evidence boundary`)
    }
    assertLegalTaskTransitions(input.fromTaskStatuses, input.taskStatus)
    const outcome = await withTransaction(async client => {
      const lockedTaskId = await this.lockTaskForRunWithClient(client, input.runId)
      if (lockedTaskId !== input.taskId) {
        throw new Error(`Run ${input.runId} does not belong to task ${input.taskId}`)
      }
      const task = await client.queryOne<{ status: TaskStatus }>(
        'SELECT status FROM tasks WHERE id = ? FOR UPDATE',
        [input.taskId]
      )
      if (!task || !input.fromTaskStatuses.includes(task.status)) return undefined
      const fence = await this.runLeaseService.assertRunWriterWithClient(client, input.runId, true)
      if (fence.status !== 'running') return undefined
      const resultJson = input.result === undefined ? undefined : JSON.stringify(input.result)
      const completedAt = input.runStatus === 'paused' ? null : new Date()
      const updatedRun = await client.execute(
        `UPDATE task_runs
         SET status = ?, result = COALESCE(?, result), error_message = ?, completed_at = ?,
             writer_version = writer_version + 1
         WHERE id = ? AND status = 'running' AND writer_version = ?`,
        [
          input.runStatus,
          resultJson ?? null,
          input.errorMessage || null,
          completedAt,
          input.runId,
          fence.writerVersion
        ]
      )
      if (updatedRun.affectedRows !== 1) {
        throw new StaleRunWriterError(input.runId, 'run boundary optimistic update failed')
      }
      const updatedTask = await client.execute(
        `UPDATE tasks SET status = ?,
           auto_execute = CASE WHEN ? = 1 THEN 0 ELSE auto_execute END,
           human_approval = CASE WHEN ? = 1 THEN NULL ELSE human_approval END,
           updated_at = UTC_TIMESTAMP(3)
         WHERE id = ? AND status = ?`,
        [
          input.taskStatus,
          input.downgradeDirectExecution ? 1 : 0,
          input.downgradeDirectExecution ? 1 : 0,
          input.taskId,
          task.status
        ]
      )
      if (updatedTask.affectedRows !== 1) {
        throw new StaleRunWriterError(input.runId, 'task boundary optimistic update failed')
      }
      const writerVersion = (BigInt(fence.writerVersion) + 1n).toString()
      const requestId = input.requestId || `run:${input.runId}:boundary:${randomUUID()}`
      await appendTaskAuditEventWithClient(client, {
        taskId: input.taskId,
        runId: input.runId,
        eventType: input.eventType || 'run.boundary_finalized',
        actorType: 'system',
        requestId,
        payload: {
          from: fence.status,
          to: input.runStatus,
          resultSha256: resultJson ? sha256(resultJson) : null,
          errorSha256: input.errorMessage ? sha256(input.errorMessage) : null,
          writerVersion,
          taskFencingToken: fence.taskFencingToken,
          projectFencingToken: fence.projectFencingToken || null,
          directExecutionDowngraded: input.downgradeDirectExecution === true
        }
      })
      await appendTaskAuditEventWithClient(client, {
        taskId: input.taskId,
        runId: input.runId,
        eventType: 'task.status_changed',
        actorType: 'system',
        requestId,
        payload: {
          from: task.status,
          to: input.taskStatus,
          atomicRunBoundary: true,
          writerVersion,
          taskFencingToken: fence.taskFencingToken,
          projectFencingToken: fence.projectFencingToken || null,
          directExecutionDowngraded: input.downgradeDirectExecution === true
        }
      })
      await this.runLeaseService.releaseWithClient(client, input.runId)
      return { fromTaskStatus: task.status }
    })
    if (!outcome) return false
    this.runLeaseService.stopHeartbeat(input.runId)
    this.leaseLostRunIds.delete(input.runId)
    if (this.locallyOwnedRuns.get(input.taskId) === input.runId) {
      this.locallyOwnedRuns.delete(input.taskId)
    }
    this.emit('status:changed', input.taskId, input.taskStatus)
    this.emit('task:updated', input.taskId)
    return true
  }

  async pauseTaskRunForReview(
    taskId: string,
    runId: string,
    result: Record<string, unknown>
  ): Promise<boolean> {
    return this.finalizeTaskRunBoundary({
      taskId,
      runId,
      fromTaskStatuses: ['executing'],
      taskStatus: 'reviewing',
      runStatus: 'paused',
      result,
      eventType: 'run.review_checkpoint_created'
    })
  }

  async completeTaskRunForAcceptance(
    input: AcceptanceCheckpointInput
  ): Promise<boolean> {
    const outcome = await withTransaction(async client => {
      const lockedTaskId = await this.lockTaskForRunWithClient(client, input.runId)
      if (lockedTaskId !== input.taskId) {
        throw new Error(`Run ${input.runId} does not belong to task ${input.taskId}`)
      }
      const row = await client.queryOne<TaskRow>(
        'SELECT * FROM tasks WHERE id = ? FOR UPDATE',
        [input.taskId]
      )
      if (!row || row.status !== 'executing') return false
      const normalizedHistory =
        Number(row.history_storage_version || 0) === TASK_HISTORY_STORAGE_VERSION
          ? await loadTaskHistoryCollections(input.taskId, client)
          : undefined
      const task = this.rowToSession({ ...row, active_run_count: 1 }, normalizedHistory)
      const verificationProfileProjectPath = getVerificationProfileProjectPath(task)
      if (!verificationProfileProjectPath) return false
      const currentVerificationProfile = await resolveVerificationProfileWithClient(
        client,
        verificationProfileProjectPath,
        task.projectPath || verificationProfileProjectPath
      )
      const gate = evaluateAcceptanceEvidence(task, {
        runId: input.runId,
        executionVersion: input.expectedExecutionVersion,
        snapshotId: input.expectedSnapshotId,
        guidanceId: input.expectedGuidanceId,
        verificationProfile: currentVerificationProfile
      })
      if (
        !gate.allowed ||
        gate.expectedSnapshotId !== input.expectedSnapshotId ||
        !(await this.hasAuditedVerificationWaiverWithClient(client, task))
      ) return false

      // This intentionally runs while the task row is locked. Control-plane guidance, reviews,
      // execution versions and run admission all take the same row lock and therefore cannot
      // cross the live workspace check/state-commit boundary.
      const liveSnapshotId = await input.captureLiveSnapshot(task)
      if (liveSnapshotId !== input.expectedSnapshotId) return false

      const fence = await this.runLeaseService.assertRunWriterWithClient(client, input.runId, true)
      if (fence.status !== 'running') return false
      const resultJson = JSON.stringify(input.result)
      const updatedRun = await client.execute(
        `UPDATE task_runs
         SET status = 'completed', result = ?, error_message = NULL,
             completed_at = UTC_TIMESTAMP(3), writer_version = writer_version + 1
         WHERE id = ? AND status = 'running' AND writer_version = ?`,
        [resultJson, input.runId, fence.writerVersion]
      )
      if (updatedRun.affectedRows !== 1) {
        throw new StaleRunWriterError(input.runId, 'acceptance run boundary changed')
      }
      const updatedTask = await client.execute(
        `UPDATE tasks SET status = 'awaiting_acceptance', updated_at = UTC_TIMESTAMP(3)
         WHERE id = ? AND status = 'executing'`,
        [input.taskId]
      )
      if (updatedTask.affectedRows !== 1) {
        throw new StaleRunWriterError(input.runId, 'acceptance task boundary changed')
      }
      const writerVersion = (BigInt(fence.writerVersion) + 1n).toString()
      const requestId = input.requestId || `run:${input.runId}:acceptance:${randomUUID()}`
      const evidenceRootSha256 = sha256(
        JSON.stringify({
          runId: input.runId,
          executionVersion: input.expectedExecutionVersion,
          workspaceSnapshotId: input.expectedSnapshotId,
          guidanceId: input.expectedGuidanceId || null,
          reviewers: gate.successfulReviewers,
          verificationProfile: {
            profileSha256: currentVerificationProfile.profileSha256,
            version: currentVerificationProfile.version
          }
        })
      )
      await appendTaskAuditEventWithClient(client, {
        taskId: input.taskId,
        runId: input.runId,
        eventType: 'run.acceptance_checkpoint_created',
        actorType: 'system',
        requestId,
        payload: {
          from: fence.status,
          to: 'completed',
          resultSha256: sha256(resultJson),
          evidenceRootSha256,
          workspaceSnapshotId: input.expectedSnapshotId,
          executionVersion: input.expectedExecutionVersion,
          guidanceId: input.expectedGuidanceId || null,
          verificationProfileSha256: currentVerificationProfile.profileSha256,
          verificationProfileVersion: currentVerificationProfile.version,
          writerVersion,
          taskFencingToken: fence.taskFencingToken,
          projectFencingToken: fence.projectFencingToken || null
        }
      })
      await appendTaskAuditEventWithClient(client, {
        taskId: input.taskId,
        runId: input.runId,
        eventType: 'task.status_changed',
        actorType: 'system',
        requestId,
        payload: {
          from: 'executing',
          to: 'awaiting_acceptance',
          atomicAcceptanceBoundary: true,
          evidenceRootSha256,
          writerVersion,
          taskFencingToken: fence.taskFencingToken,
          projectFencingToken: fence.projectFencingToken || null
        }
      })
      await this.runLeaseService.releaseWithClient(client, input.runId)
      return true
    })
    if (!outcome) return false
    this.runLeaseService.stopHeartbeat(input.runId)
    this.leaseLostRunIds.delete(input.runId)
    if (this.locallyOwnedRuns.get(input.taskId) === input.runId) {
      this.locallyOwnedRuns.delete(input.taskId)
    }
    this.emit('status:changed', input.taskId, 'awaiting_acceptance')
    this.emit('task:updated', input.taskId)
    return true
  }

  async failExecutingTaskRun(
    taskId: string,
    runId: string,
    errorMessage: string,
    result?: Record<string, unknown>
  ): Promise<boolean> {
    return this.finalizeTaskRunBoundary({
      taskId,
      runId,
      fromTaskStatuses: ['executing'],
      taskStatus: 'failed',
      runStatus: 'failed',
      ...(result ? { result } : {}),
      errorMessage,
      eventType: 'run.execution_failed'
    })
  }

  async blockDirectExecutionForPolicy(
    taskId: string,
    runId: string,
    errorMessage: string,
    result?: Record<string, unknown>
  ): Promise<boolean> {
    return this.finalizeTaskRunBoundary({
      taskId,
      runId,
      fromTaskStatuses: ['executing'],
      taskStatus: 'plan_ready',
      runStatus: 'failed',
      ...(result ? { result } : {}),
      errorMessage,
      eventType: 'run.direct_execution_policy_blocked',
      downgradeDirectExecution: true
    })
  }

  async completePlanTaskRun(
    taskId: string,
    runId: string,
    result: Record<string, unknown>
  ): Promise<boolean> {
    return this.finalizeTaskRunBoundary({
      taskId,
      runId,
      fromTaskStatuses: ['planning'],
      taskStatus: 'plan_ready',
      runStatus: 'completed',
      result,
      eventType: 'run.plan_completed'
    })
  }

  async failPlanTaskRun(taskId: string, runId: string, errorMessage: string): Promise<boolean> {
    return this.finalizeTaskRunBoundary({
      taskId,
      runId,
      fromTaskStatuses: ['planning'],
      taskStatus: 'failed',
      runStatus: 'failed',
      errorMessage,
      eventType: 'run.plan_failed'
    })
  }

  async cancelTaskRunBoundary(taskId: string, runId: string): Promise<boolean> {
    const row = await queryOne<{ status: TaskRunStatus }>(
      'SELECT status FROM task_runs WHERE id = ? AND task_id = ?',
      [runId, taskId]
    )
    if (!row || !['running', 'paused'].includes(row.status)) return false
    if (row.status === 'running') {
      return this.finalizeTaskRunBoundary({
        taskId,
        runId,
        fromTaskStatuses: ['planning', 'plan_ready', 'approved', 'executing', 'reviewing', 'failed'],
        taskStatus: 'cancelled',
        runStatus: 'cancelled',
        errorMessage: 'cancelled by user',
        eventType: 'run.cancelled'
      })
    }

    const changed = await withTransaction(async client => {
      const task = await client.queryOne<{ status: TaskStatus }>(
        'SELECT status FROM tasks WHERE id = ? FOR UPDATE',
        [taskId]
      )
      if (!task || !['reviewing', 'failed'].includes(task.status)) return false
      const paused = await client.queryOne<{
        status: TaskRunStatus
        writer_version: string | number
      }>('SELECT status, writer_version FROM task_runs WHERE id = ? AND task_id = ? FOR UPDATE', [
        runId,
        taskId
      ])
      if (!paused || paused.status !== 'paused') return false
      const runUpdate = await client.execute(
        `UPDATE task_runs
         SET status = 'cancelled', error_message = 'cancelled by user',
             completed_at = UTC_TIMESTAMP(3), writer_version = writer_version + 1
         WHERE id = ? AND status = 'paused' AND writer_version = ?`,
        [runId, String(paused.writer_version)]
      )
      if (runUpdate.affectedRows !== 1) return false
      const taskUpdate = await client.execute(
        "UPDATE tasks SET status = 'cancelled', updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = ?",
        [taskId, task.status]
      )
      if (taskUpdate.affectedRows !== 1) return false
      const requestId = `run:${runId}:cancel:${randomUUID()}`
      await appendTaskAuditEventWithClient(client, {
        taskId,
        runId,
        eventType: 'run.cancelled',
        actorType: 'human',
        requestId,
        payload: {
          from: 'paused',
          to: 'cancelled',
          writerVersion: (BigInt(String(paused.writer_version)) + 1n).toString()
        }
      })
      await appendTaskAuditEventWithClient(client, {
        taskId,
        runId,
        eventType: 'task.status_changed',
        actorType: 'human',
        requestId,
        payload: { from: task.status, to: 'cancelled', atomicRunBoundary: true }
      })
      return true
    })
    if (changed) {
      this.emit('status:changed', taskId, 'cancelled')
      this.emit('task:updated', taskId)
    }
    return changed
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
      authorizationId: string | null
      configSnapshot: Record<string, unknown> | null
      leaseHolderId: string | null
      taskFencingToken: string | null
      projectFencingToken: string | null
      writerVersion: string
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
      authorizationId: row.authorization_id ? String(row.authorization_id) : null,
      configSnapshot: this.safeJsonParse(row.config_snapshot, null),
      leaseHolderId: row.lease_holder_id ? String(row.lease_holder_id) : null,
      taskFencingToken:
        row.task_fencing_token === null || row.task_fencing_token === undefined
          ? null
          : String(row.task_fencing_token),
      projectFencingToken:
        row.project_fencing_token === null || row.project_fencing_token === undefined
          ? null
          : String(row.project_fencing_token),
      writerVersion: String(row.writer_version || 0),
      result: this.safeJsonParse(row.result, null),
      errorMessage: (row.error_message as string) || null,
      startedAt: new Date(row.started_at as string),
      completedAt: row.completed_at ? new Date(row.completed_at as string) : null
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
      agentRole: row.agent_role as string
    }))
  }
}

// 导出单例
function optionalPositiveIntegerEnvironment(name: string): number | undefined {
  const value = process.env[name]
  if (value === undefined || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
  return parsed
}

export const sessionManager = new SessionManager(
  new DurableRunLeaseService({
    leaseTtlMs: optionalPositiveIntegerEnvironment('AI_FACTORY_RUN_LEASE_TTL_MS'),
    heartbeatIntervalMs: optionalPositiveIntegerEnvironment(
      'AI_FACTORY_RUN_LEASE_HEARTBEAT_INTERVAL_MS'
    )
  })
)
