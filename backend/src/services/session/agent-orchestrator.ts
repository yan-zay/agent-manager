/**
 * Agent 编排器
 *
 * 负责：
 * - 调度 A/B/C Agent
 * - 控制方案循环和执行循环
 * - 将所有交互记录为消息
 */

import { EventEmitter } from 'events'
import { existsSync, readFileSync, realpathSync, statSync } from 'fs'
import { homedir } from 'os'
import { isAbsolute, join, relative, resolve } from 'path'
import {
  DirectExecutionConsentRequiredError,
  SessionManager,
  sessionManager
} from './session-manager.js'
import type { AgentAdapter, AgentExecuteOptions } from '../../types/agent.js'
import { getProviderDefaultExecutable } from '../agent/provider-registry.js'
import type {
  TaskSession,
  CodeReview,
  CodeIssue,
  VerificationFailureKind,
  VerificationResult
} from '../../types/session.js'
import { parseArgvCommand } from '../../utils/command-parser.js'
import { ProcessSupervisor, SupervisedProcessError } from '../process-supervisor.js'
import { getRuntimeResourceLimits } from '../resource-governor.js'
import { DEFAULT_ITERATION_CONFIG, type IterationConfig } from '../iteration-config-service.js'
import {
  canInvokeReviewersAfterPathGate,
  getPathPolicyViolations
} from '../execution-policy-service.js'
import {
  computeVerificationWaiverSha256,
  evaluateVerificationGate
} from '../verification-gate.js'
import {
  bindBaselineVerificationResults,
  buildVerificationProfileSnapshot,
  compareVerificationResults,
  computeVerificationBaselineSha256,
  getVerificationProfileProjectPath,
  loadVerificationBaseline,
  resolveVerificationProfile,
  saveVerificationBaseline,
  type VerificationProfileSnapshot
} from '../verification-baseline-service.js'
import { evaluateAcceptanceEvidence } from '../acceptance-gate.js'
import { estimateModelCostUsd } from '../agent-invocation-service.js'
import { recordTaskWorkspaceArtifactUsage } from '../task-resource-budget-service.js'
import {
  getUnresolvedAdoptedIssues,
  reconcileReviewerIssues,
  reconcileVerificationIssues,
  type ReviewerReviewDraft
} from '../issue-lifecycle.js'
import type { WorkspaceSnapshotManifest } from '../workspace-snapshot-service.js'
import { captureWorkspaceSnapshot } from '../workspace-capture-service.js'
import { evaluateObservedDirectExecutionRisk } from '../risk-policy-service.js'
import {
  logRuntimeError,
  logRuntimeWarning
} from '../observability/runtime-log.js'

// ============================================================
// 编排器配置
// ============================================================

export interface OrchestratorConfig extends IterationConfig {
  minPlanIterations: number
}

interface CodeReviewAttempt {
  role: 'B' | 'C'
  status: 'success' | 'failed' | 'skipped' | 'stale'
  hasIssues: boolean
  issueCount: number
}

interface StructuredReview {
  issues: CodeIssue[]
  suggestions: string[]
  overallAssessment: string
}

interface PlanReviewResult extends StructuredReview {
  role: 'B' | 'C'
}

interface WorkspaceEvidence {
  diff: string
  tests: string
  changedFiles: string
  changedPaths: string[]
  untrackedFiles: string[]
  testCommand: string
  failureLog: string
  headCommit?: string
  workspaceSnapshotId?: string
  workspaceSnapshotManifest?: WorkspaceSnapshotManifest
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function hydrateClaudePlanOutput(
  content: string,
  planRoot: string = join(homedir(), '.claude', 'plans')
): string {
  const planHeading = content.match(/^#{1,3}\s*完整开发方案\s*$/im)
  if (planHeading?.index !== undefined) {
    const embeddedPlan = content.slice(planHeading.index)
    const hasImplementationEvidence = /(?:逐文件|涉及文件|pom\.xml|src[\\/])/i.test(embeddedPlan)
    const hasVerificationEvidence = /(?:测试|验证命令|mvn\s+(?:clean\s+)?test)/i.test(embeddedPlan)
    if (embeddedPlan.length >= 1200 && hasImplementationEvidence && hasVerificationEvidence) {
      return content
    }
  }

  const references = Array.from(content.matchAll(/`([^`\r\n]+\.md)`/g), match => match[1]).filter(
    isAbsolute
  )
  const mentionsExternalPlan =
    references.length > 0 &&
    (/\.claude[\\/]plans[\\/]/i.test(content) ||
      /(?:完整方案|方案).{0,20}(?:写入|保存(?:在|到)?|见)\s*`/i.test(content))

  if (!mentionsExternalPlan) return content
  if (!existsSync(planRoot))
    throw new Error('Claude referenced an external plan, but its plan root is missing')

  const realRoot = realpathSync.native(planRoot)
  for (const reference of references) {
    if (!isAbsolute(reference) || !existsSync(reference)) continue

    const realFile = realpathSync.native(reference)
    const relativePath = relative(realRoot, realFile)
    if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) continue

    const stats = statSync(realFile)
    const ageMs = Date.now() - stats.mtimeMs
    if (
      !stats.isFile() ||
      stats.size < 100 ||
      stats.size > 100_000 ||
      ageMs < -60_000 ||
      ageMs > 30 * 60_000
    ) {
      continue
    }

    const plan = readFileSync(realFile, 'utf-8').trim()
    if (!plan) continue
    return `${content}\n\n## 完整开发方案（从 Claude plan mode 产物导入）\n\n${plan}`
  }

  throw new Error('Claude referenced an external plan that could not be safely imported')
}

export function getPlanCompletenessError(
  candidate: string,
  previousPlans: string[]
): string | null {
  if (candidate.trim().length < 1200) {
    return 'candidate plan is too short to be independently executable'
  }

  const longestPrevious = previousPlans.reduce(
    (longest, plan) => (plan.length > longest.length ? plan : longest),
    ''
  )
  if (longestPrevious.length >= 6000) {
    const minimumLength = Math.min(8000, Math.floor(longestPrevious.length * 0.45))
    if (candidate.length < minimumLength) {
      return `candidate plan lost implementation detail (${candidate.length} chars; expected at least ${minimumLength})`
    }
  }

  return null
}

/**
 * 无人值守任务是否应在方案阶段结束后直接进入开发。
 *
 * planConverged 被显式保留在签名中，用于强调产品约定：用户开启高风险开关后，
 * 达到方案轮次上限但尚未收敛也会使用最新候选方案继续；关闭时始终等待人工批准。
 */
export function shouldStartDevelopmentAfterPlan(
  autoExecute: boolean,
  _planConverged: boolean
): boolean {
  return autoExecute
}

const DEFAULT_CONFIG: OrchestratorConfig = {
  minPlanIterations: 2,
  ...DEFAULT_ITERATION_CONFIG
}

// ============================================================
// Agent 编排器
// ============================================================

export class AgentOrchestrator extends EventEmitter {
  private agents: Map<string, AgentAdapter> = new Map()
  private taskAgents = new Map<string, Map<string, { signature: string; agent: AgentAdapter }>>()
  private taskAbortControllers = new Map<string, AbortController>()
  private config: OrchestratorConfig
  private readonly sessionStore: SessionManager
  private stopTasks: Set<string> = new Set()
  private activeRuns = new Map<string, { type: 'plan' | 'execute'; projectKey?: string }>()
  private activeProjects = new Map<string, string>()
  private globalConfigurationUpdate = false
  private taskConfigurationUpdates = new Set<string>()
  private verificationAborters = new Map<string, () => void>()
  private readonly verificationSupervisor = new ProcessSupervisor('VerificationProcessSupervisor')
  private readonly leaseLostRuns = new Map<string, string>()
  private readonly leaseLossContainments = new Map<string, Promise<void>>()
  private readonly containedLeaseLostTasks = new Set<string>()
  private leaseLossEventsBound = false

  constructor(
    config: Partial<OrchestratorConfig> = {},
    sessionStore: SessionManager = sessionManager
  ) {
    super()
    this.config = { ...DEFAULT_CONFIG, ...config }
    this.sessionStore = sessionStore
  }

  /** Bind once in the live control plane (tests can opt in with an injected SessionManager). */
  bindLeaseLossEvents(): void {
    if (this.leaseLossEventsBound) return
    this.leaseLossEventsBound = true
    this.sessionStore.on(
      'run:lease-lost',
      (payload: { taskId: string; runId: string; error: string }) => {
        void this.containLeaseLoss(payload).catch(error => {
          logRuntimeError({
            eventType: 'orchestrator.lease_loss_containment_failed',
            taskId: payload.taskId,
            runId: payload.runId,
            phase: 'containment',
            error,
            attributes: { operation: 'contain_lease_loss' }
          })
        })
      }
    )
  }

  private isRunLeaseLost(taskId: string, runId?: string): boolean {
    const lostRunId = this.leaseLostRuns.get(taskId)
    return Boolean(lostRunId && (!runId || lostRunId === runId))
  }

  private assertRunLeaseActive(taskId: string, runId: string): void {
    if (this.isRunLeaseLost(taskId, runId)) {
      throw new Error(`Run ${runId} lost its durable lease and is being contained`)
    }
  }

  /** Waitable for shutdown/fault tests; containment resolves only after every supervisor stops. */
  async waitForLeaseLossContainment(taskId: string): Promise<void> {
    await this.leaseLossContainments.get(taskId)
  }

  private containLeaseLoss(payload: {
    taskId: string
    runId: string
    error: string
  }): Promise<void> {
    const existing = this.leaseLossContainments.get(payload.taskId)
    if (existing && this.leaseLostRuns.get(payload.taskId) === payload.runId) return existing

    this.leaseLostRuns.set(payload.taskId, payload.runId)
    this.taskAbortControllers
      .get(payload.taskId)
      ?.abort(new Error(`Durable run lease lost: ${payload.error}`))
    this.verificationAborters.get(payload.taskId)?.()

    const containment = (async () => {
      const agents = new Set<AgentAdapter>(this.agents.values())
      for (const cached of this.taskAgents.get(payload.taskId)?.values() || []) {
        agents.add(cached.agent)
      }
      const stops: Promise<unknown>[] = [
        this.verificationSupervisor.stopByTaskId(payload.taskId)
      ]
      for (const agent of agents) {
        if (typeof agent.stopByTaskId === 'function') {
          stops.push(Promise.resolve(agent.stopByTaskId(payload.taskId)))
        }
      }
      const results = await Promise.allSettled(stops)
      const failures = results.filter(result => result.status === 'rejected')
      if (failures.length > 0) {
        throw new Error(`${failures.length} process supervisor(s) failed to contain lease loss`)
      }
      if (this.verificationSupervisor.activeCount(payload.taskId) !== 0) {
        throw new Error('Verification process supervisor still has an active task process')
      }

      // No task/run persistence occurs here. This writer is fenced; only a successor admission or
      // the periodic expired-lease recovery sweep may close durable state.
      this.verificationAborters.delete(payload.taskId)
      this.containedLeaseLostTasks.add(payload.taskId)
      this.emit('run:lease-contained', payload)
    })()
    this.leaseLossContainments.set(payload.taskId, containment)
    return containment
  }

  /** Apply a persisted global snapshot for subsequently started plan/execution loops. */
  setIterationConfig(config: IterationConfig): void {
    this.config = { ...this.config, ...config }
  }

  getIterationConfig(): IterationConfig {
    return {
      maxPlanIterations: this.config.maxPlanIterations,
      maxExecutionIterations: this.config.maxExecutionIterations
    }
  }

  private getPlanIterationLimit(session: Pick<TaskSession, 'ultracode' | 'workflow'>): number {
    return session.ultracode || session.workflow
      ? this.config.maxPlanIterations + 3
      : this.config.maxPlanIterations
  }

  private getExecutionIterationLimit(session: Pick<TaskSession, 'ultracode' | 'workflow'>): number {
    let maxIterations = this.config.maxExecutionIterations
    if (session.ultracode) maxIterations += 2
    if (session.workflow) maxIterations += 1
    return maxIterations
  }

  // ----------------------------------------------------------
  // Agent 管理
  // ----------------------------------------------------------

  registerAgent(agent: AgentAdapter): void {
    this.agents.set(agent.role, agent)
  }

  getAgent(role: string): AgentAdapter | undefined {
    return this.agents.get(role)
  }

  /**
   * 获取任务专属的 Agent 适配器（考虑任务级配置覆盖）
   *
   * 优先级：任务级 agentConfig > 全局注册的 adapter
   * 如果任务级配置 enabled=false，返回 undefined（跳过该角色）
   */
  async getAgentForTask(role: 'A' | 'B' | 'C', taskId: string): Promise<AgentAdapter | undefined> {
    const session = await this.sessionStore.getTask(taskId)
    if (!session) return this.agents.get(role)

    const globalAgent = this.agents.get(role)

    // 检查任务级配置
    const taskCfg = (session.agentConfig || []).find(c => c.role === role)
    if (taskCfg) {
      if (!taskCfg.enabled) {
        console.log(`[Orchestrator] Role ${role} disabled by task config for task ${taskId}`)
        return undefined // 任务级配置禁用了该角色
      }
      // 显式开启继承时，任务中的 provider/name/旧覆盖字段都只是历史快照；
      // 即使全局 Provider 后来变化，也必须直接使用当前全局 Adapter。
      if (taskCfg.inheritGlobal === true) return globalAgent

      // 兼容 inheritGlobal 字段出现前的任务：没有任何运行时覆盖时仍继承全局；
      // 旧任务若已有显式字段，则继续按原行为创建任务 Adapter。
      const inheritsGlobal =
        taskCfg.inheritGlobal !== false &&
        !taskCfg.cliPath &&
        !taskCfg.model &&
        !taskCfg.reasoningEffort &&
        !taskCfg.serviceTier &&
        (!globalAgent || taskCfg.provider === globalAgent.provider)
      if (inheritsGlobal) return globalAgent

      // 任务级配置了不同 provider、CLI 或 model，创建并缓存任务专属适配器。
      // CLI 优先级：任务配置 > provider 默认值（而非旧的全局 CLI，避免 provider 切换后路径错配）
      const providerDefaultCli = taskCfg.provider
        ? getProviderDefaultExecutable(taskCfg.provider)
        : undefined
      const cliPath =
        taskCfg.cliPath ||
        providerDefaultCli ||
        globalAgent?.cliPath ||
        ''
      if (!cliPath) throw new Error(`Provider ${taskCfg.provider} has no default executable`)
      const { createAdapter } = await import('../agent/provider-registry.js')
      const signature = JSON.stringify({
        provider: taskCfg.provider,
        cliPath,
        model: taskCfg.model || '',
        reasoningEffort: taskCfg.reasoningEffort || '',
        serviceTier: taskCfg.serviceTier || ''
      })
      let roleCache = this.taskAgents.get(taskId)
      if (!roleCache) {
        roleCache = new Map()
        this.taskAgents.set(taskId, roleCache)
      }
      const cached = roleCache.get(role)
      if (cached?.signature === signature) return cached.agent

      if (cached?.agent.stop) await cached.agent.stop()
      const agent = createAdapter(taskCfg.provider, role, cliPath, taskCfg.model, {
        reasoningEffort: taskCfg.reasoningEffort,
        serviceTier: taskCfg.serviceTier
      })
      if (!agent) throw new Error(`Provider is not registered: ${taskCfg.provider}`)
      roleCache.set(role, { signature, agent })
      return agent
    }

    // 无任务级配置，使用全局 adapter
    return globalAgent
  }

  private normalizeProjectPath(projectPath?: string): string | undefined {
    if (!projectPath) return undefined
    const resolvedPath = resolve(projectPath)
    let canonicalPath = resolvedPath
    try {
      canonicalPath = realpathSync.native(resolvedPath)
    } catch {
      // Execution validation will reject missing paths; keep a deterministic lease key here.
    }
    const normalized = canonicalPath.replace(/[\\/]+$/, '')
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
  }

  private claimActiveRun(taskId: string, type: 'plan' | 'execute', projectPath?: string): void {
    if (this.globalConfigurationUpdate || this.taskConfigurationUpdates.has(taskId)) {
      throw new Error(`Task ${taskId} cannot start while configuration is being updated`)
    }
    if (this.activeRuns.has(taskId)) {
      throw new Error(`Task ${taskId} already has an active run`)
    }

    const projectKey = type === 'execute' ? this.normalizeProjectPath(projectPath) : undefined
    if (projectKey) {
      const owner = this.activeProjects.get(projectKey)
      if (owner && owner !== taskId) {
        throw new Error(`Project already has an active task: ${owner}`)
      }
      this.activeProjects.set(projectKey, taskId)
    }
    this.activeRuns.set(taskId, { type, projectKey })
  }

  private transitionActiveRun(taskId: string, projectPath?: string): void {
    const active = this.activeRuns.get(taskId)
    if (!active) {
      this.claimActiveRun(taskId, 'execute', projectPath)
      return
    }
    if (active.type === 'execute') return

    const projectKey = this.normalizeProjectPath(projectPath)
    if (projectKey) {
      const owner = this.activeProjects.get(projectKey)
      if (owner && owner !== taskId) {
        throw new Error(`Project already has an active task: ${owner}`)
      }
      this.activeProjects.set(projectKey, taskId)
    }
    this.activeRuns.set(taskId, { type: 'execute', projectKey })
  }

  private releaseActiveRun(taskId: string): void {
    const active = this.activeRuns.get(taskId)
    if (active?.projectKey && this.activeProjects.get(active.projectKey) === taskId) {
      this.activeProjects.delete(active.projectKey)
    }
    this.activeRuns.delete(taskId)
  }

  isTaskActive(taskId: string): boolean {
    return this.activeRuns.has(taskId)
  }

  /**
   * Acquire a process-local lease for a global settings mutation. The synchronous
   * claim closes the check-then-await race with run admission and other settings PUTs.
   */
  tryAcquireGlobalConfigurationUpdate(): (() => void) | undefined {
    if (
      this.globalConfigurationUpdate ||
      this.taskConfigurationUpdates.size > 0 ||
      this.activeRuns.size > 0
    ) {
      return undefined
    }
    this.globalConfigurationUpdate = true
    let released = false
    return () => {
      if (released) return
      released = true
      this.globalConfigurationUpdate = false
    }
  }

  /** Acquire a lease that prevents this task from starting while its overrides are saved. */
  tryAcquireTaskConfigurationUpdate(taskId: string): (() => void) | undefined {
    if (
      this.globalConfigurationUpdate ||
      this.taskConfigurationUpdates.has(taskId) ||
      this.activeRuns.has(taskId)
    ) {
      return undefined
    }
    this.taskConfigurationUpdates.add(taskId)
    let released = false
    return () => {
      if (released) return
      released = true
      this.taskConfigurationUpdates.delete(taskId)
    }
  }

  startPlanLoop(taskId: string): Promise<void> {
    this.prepareTaskCancellation(taskId)
    this.claimActiveRun(taskId, 'plan')
    return this.executePlanLoop(taskId).finally(() => {
      this.cleanupTask(taskId)
      this.releaseActiveRun(taskId)
    })
  }

  reserveDevelopmentRun(taskId: string, projectPath?: string): void {
    this.prepareTaskCancellation(taskId)
    this.claimActiveRun(taskId, 'execute', projectPath)
  }

  releaseRunReservation(taskId: string): void {
    this.releaseActiveRun(taskId)
  }

  runReservedDevelopmentLoop(
    taskId: string,
    retryMode: string | undefined,
    admittedRunId: string
  ): Promise<void> {
    if (this.activeRuns.get(taskId)?.type !== 'execute') {
      throw new Error(`Task ${taskId} has no reserved development run`)
    }
    return this.executeDevelopmentLoop(taskId, retryMode, admittedRunId).finally(() => {
      this.cleanupTask(taskId)
      this.releaseActiveRun(taskId)
    })
  }

  /**
   * 检查某角色在某任务中是否被禁用（任务级 agentConfig enabled=false）
   */
  async isRoleEnabledForTask(role: string, taskId: string): Promise<boolean> {
    const session = await this.sessionStore.getTask(taskId)
    if (!session) return true
    const taskCfg = (session.agentConfig || []).find(c => c.role === role)
    return !taskCfg || taskCfg.enabled !== false
  }

  /**
   * 注销 Agent
   */
  async unregisterAgent(role: string): Promise<void> {
    const agent = this.agents.get(role)
    if (agent) {
      if (agent.stop) await agent.stop()
      // 清理会话
      if ('clearAllSessions' in agent && typeof agent.clearAllSessions === 'function') {
        agent.clearAllSessions()
      }
      this.agents.delete(role)
      console.log(`[Orchestrator] Unregistered agent ${role}`)
    }
  }

  /**
   * 获取已注册的 Agent 列表
   */
  getRegisteredAgents(): string[] {
    return Array.from(this.agents.keys())
  }

  /** Stops global/task-specific agents and any verification process during server shutdown. */
  async stop(): Promise<void> {
    for (const controller of this.taskAbortControllers.values()) controller.abort()
    for (const abort of this.verificationAborters.values()) abort()
    await this.verificationSupervisor.stopAll()
    this.verificationAborters.clear()

    const agents = new Set<AgentAdapter>(this.agents.values())
    for (const roleAgents of this.taskAgents.values()) {
      for (const cached of roleAgents.values()) agents.add(cached.agent)
    }
    await Promise.all(Array.from(agents, agent => agent.stop?.()))
  }

  hasActiveRuns(): boolean {
    return this.activeRuns.size > 0
  }

  /**
   * 停止任务（设置标志并终止该任务的活跃进程）
   */
  async stopTask(taskId: string): Promise<void> {
    this.stopTasks.add(taskId)
    this.taskAbortControllers.get(taskId)?.abort()
    console.log(`[Orchestrator] Stop requested for task ${taskId}`)

    const abortVerification = this.verificationAborters.get(taskId)
    if (abortVerification) abortVerification()
    await this.verificationSupervisor.stopByTaskId(taskId)

    // 仅终止该任务关联的进程，不影响其他并行任务
    const agents = new Map<string, AgentAdapter>()
    for (const [role, agent] of this.agents) agents.set(`global:${role}`, agent)
    for (const [role, cached] of this.taskAgents.get(taskId) || []) {
      agents.set(`task:${role}`, cached.agent)
    }

    for (const [role, agent] of agents) {
      if (typeof agent.stopByTaskId === 'function') {
        try {
          await agent.stopByTaskId(taskId)
          console.log(`[Orchestrator] Stopped agent ${role} processes for task ${taskId}`)
        } catch (err) {
          logRuntimeWarning({
            eventType: 'orchestrator.agent_stop_failed',
            taskId,
            phase: 'stop',
            error: err,
            attributes: { operation: 'stop_agent', role }
          })
        }
      }
    }

    // 标记活跃的 run 为取消
    let cancelledWithRunBoundary = false
    try {
      const activeRuns = await this.sessionStore.getActiveTaskRuns(taskId)
      for (const run of activeRuns) {
        const cancelled = await this.sessionStore.cancelTaskRunBoundary(taskId, run.id)
        cancelledWithRunBoundary = cancelledWithRunBoundary || cancelled
      }
    } catch (err) {
      logRuntimeWarning({
        eventType: 'orchestrator.active_run_cancel_failed',
        taskId,
        phase: 'stop',
        error: err,
        attributes: { operation: 'cancel_active_runs' }
      })
    }

    if (!cancelledWithRunBoundary) {
      await this.sessionStore.transitionStatus(
        taskId,
        ['planning', 'approved', 'executing', 'reviewing', 'failed'],
        'cancelled'
      )
    }
  }

  /**
   * 检查任务是否被停止
   */
  private isTaskStopped(taskId: string): boolean {
    return this.stopTasks.has(taskId)
  }

  private async finishIfStopped(
    taskId: string,
    event: 'plan:stopped' | 'execution:stopped'
  ): Promise<boolean> {
    // Lease loss is not a user cancellation. The fenced writer must become silent: no message,
    // status, result or audit mutation may be attempted after containment begins.
    if (this.isRunLeaseLost(taskId)) return true
    if (!this.isTaskStopped(taskId)) return false
    await this.sessionStore.addMessage(taskId, 'system', 'action', '任务已被用户停止')
    this.clearStop(taskId)
    this.emit(event, taskId)
    return true
  }

  /**
   * 清除停止标志
   */
  clearStop(taskId: string): void {
    this.stopTasks.delete(taskId)
  }

  private prepareTaskCancellation(taskId: string): void {
    this.stopTasks.delete(taskId)
    if (this.leaseLostRuns.has(taskId)) {
      if (this.activeRuns.has(taskId) || !this.containedLeaseLostTasks.has(taskId)) {
        throw new Error(`Task ${taskId} is still unwinding lease-loss containment`)
      }
      this.leaseLostRuns.delete(taskId)
      this.leaseLossContainments.delete(taskId)
      this.containedLeaseLostTasks.delete(taskId)
    }
    this.taskAbortControllers.set(taskId, new AbortController())
  }

  private getTaskSignal(taskId: string): AbortSignal {
    let controller = this.taskAbortControllers.get(taskId)
    if (!controller) {
      controller = new AbortController()
      this.taskAbortControllers.set(taskId, controller)
    }
    return controller.signal
  }

  // ----------------------------------------------------------
  // Code Review 解析
  // ----------------------------------------------------------

  /**
   * 解析 Agent 的审查输出为结构化 CodeReview
   *
   * Reviewer 输出必须是结构化 JSON。文本关键词兜底会把“没有安全漏洞”
   * 误判为 critical，也可能把不可解析的输出误当成零问题并错误收敛。
   */
  private parseCodeReview(agent: 'B' | 'C', content: string): Omit<CodeReview, 'id' | 'timestamp'> {
    const jsonResult = this.tryParseJsonReview(content)
    if (jsonResult) {
      return { agent, version: 1, ...jsonResult }
    }
    throw new Error('Reviewer output is not a valid structured code review')
  }

  /**
   * 尝试从 JSON 块解析审查结果
   */
  private tryParseJsonReview(content: string): StructuredReview | null {
    try {
      // 尝试提取 JSON 块
      const jsonMatch = content.match(/```json\s*([\s\S]*?)\s*```/i)
      const jsonStr = jsonMatch ? jsonMatch[1] : content

      const parsed: unknown = JSON.parse(jsonStr)
      if (!isRecord(parsed) || !Array.isArray(parsed.issues)) return null
      if (!Array.isArray(parsed.suggestions)) return null
      if (!parsed.suggestions.every(item => typeof item === 'string')) return null
      if (typeof parsed.overallAssessment !== 'string' || !parsed.overallAssessment.trim()) {
        return null
      }

      const issues: CodeIssue[] = []
      for (const issue of parsed.issues) {
        if (!isRecord(issue)) return null
        if (!['critical', 'major', 'minor', 'info'].includes(String(issue.severity))) return null
        if (typeof issue.description !== 'string' || !issue.description.trim()) {
          return null
        }
        if (issue.file !== undefined && typeof issue.file !== 'string') return null
        if (
          issue.line !== undefined &&
          (typeof issue.line !== 'number' ||
            !Number.isInteger(issue.line) ||
            issue.line < 1 ||
            issue.line > 2_147_483_647)
        ) {
          return null
        }
        if (issue.suggestion !== undefined && typeof issue.suggestion !== 'string') return null
        if (issue.rootCause !== undefined && typeof issue.rootCause !== 'string') return null

        issues.push({
          severity: issue.severity as CodeIssue['severity'],
          file: issue.file,
          line: issue.line,
          description: issue.description.trim(),
          suggestion: issue.suggestion,
          rootCause:
            typeof issue.rootCause === 'string' && issue.rootCause.trim()
              ? issue.rootCause.trim()
              : undefined
        })
      }

      return {
        issues,
        suggestions: parsed.suggestions.map(item => item.trim()).filter(Boolean),
        overallAssessment: parsed.overallAssessment.trim()
      }
    } catch {
      // JSON 解析失败
    }
    return null
  }

  /**
   * 从执行结果中提取证据（diff、测试输出等）
   *
   * 优先使用 git diff 命令获取实际变更，其次从文本中提取
   */
  private async extractEvidence(
    content: string,
    workingDirectory?: string,
    baseCommit?: string,
    runId?: string
  ): Promise<WorkspaceEvidence> {
    let diff = ''
    let tests = ''
    let changedFiles = ''
    let testCommand = ''
    let failureLog = ''
    let headCommit: string | undefined
    let workspaceSnapshotId: string | undefined
    let workspaceSnapshotManifest: WorkspaceSnapshotManifest | undefined
    let untrackedFiles: string[] = []
    let changedPaths: string[] = []

    // 检测可用的测试命令
    const testCommands = this.detectTestCommands(workingDirectory || '')
    if (testCommands.length > 0) testCommand = testCommands[0]

    // 以任务基准 commit 为边界，覆盖未提交和任务分支上已提交的变更。
    if (workingDirectory) {
      try {
        const captured = await captureWorkspaceSnapshot({
          workingDirectory,
          baseCommit,
          runId,
          maxArtifactBytes: getRuntimeResourceLimits().taskMaxArtifactBytes
        })
        workspaceSnapshotManifest = captured.manifest
        workspaceSnapshotId = captured.snapshotId
        headCommit = captured.manifest.headCommit
        changedFiles = captured.changedFiles
        changedPaths = captured.changedPaths
        untrackedFiles = captured.untrackedFiles
        if (!workspaceSnapshotId) {
          failureLog += `${failureLog ? '\n' : ''}[Workspace snapshot] ${captured.manifest.errors.join('; ') || 'manifest validation failed'}`
        }

        if (untrackedFiles.length > 0) {
          const additions = untrackedFiles.map(file => `A\t${file}`).join('\n')
          changedFiles = [changedFiles, additions].filter(Boolean).join('\n')
        }
        if (captured.diffExcerpt || captured.untrackedEvidence.length > 0) {
          diff = changedFiles
            ? `## Changed Files\n${changedFiles}\n\n## Tracked Diff\n${captured.diffExcerpt || '(none)'}${captured.untrackedEvidence.length ? `\n\n${captured.untrackedEvidence.join('\n\n')}` : ''}`
            : captured.diffExcerpt
        }
      } catch (e: unknown) {
        failureLog = `${failureLog ? failureLog + '\n' : ''}[Git diff] ${e instanceof Error ? e.message : String(e)}`
      }
    }

    // 从文本中提取 diff（如果 git diff 没有结果）
    if (!diff && !workspaceSnapshotManifest) {
      const diffPatterns = [
        /```diff\n([\s\S]*?)```/i,
        /```patch\n([\s\S]*?)```/i,
        /git diff[:\s]*\n([\s\S]*?)(?:\n\n|\n#|$)/i,
        /变更文件[:\s]*\n([\s\S]*?)(?:\n\n|\n#|$)/i,
        /changed files[:\s]*\n([\s\S]*?)(?:\n\n|\n#|$)/i
      ]

      for (const pattern of diffPatterns) {
        const match = content.match(pattern)
        if (match && match[1]) {
          diff = match[1].trim()
          break
        }
      }
    }

    // 提取测试输出
    const testPatterns = [
      /```(?:test|output|result)\n([\s\S]*?)```/i,
      /测试[结果输出][:\s]*\n([\s\S]*?)(?:\n\n|\n#|$)/i,
      /test[resultsoutput][:\s]*\n([\s\S]*?)(?:\n\n|\n#|$)/i,
      /(?:pass|fail|ok|✓|✗|PASS|FAIL).*\n([\s\S]*?)(?:\n\n|\n#|$)/i
    ]

    for (const pattern of testPatterns) {
      const match = content.match(pattern)
      if (match && match[1]) {
        tests = match[1].trim()
        break
      }
    }

    // 如果没有明确的 diff，尝试提取文件变更列表
    if (!diff && !workspaceSnapshotManifest) {
      const fileChangePatterns = [
        /(?:修改|创建|删除|更新)了?以下文件[:\s]*\n([\s\S]*?)(?:\n\n|\n#|$)/i,
        /(?:modified|created|deleted|updated) files[:\s]*\n([\s\S]*?)(?:\n\n|\n#|$)/i,
        /文件变更[:\s]*\n([\s\S]*?)(?:\n\n|\n#|$)/i
      ]

      for (const pattern of fileChangePatterns) {
        const match = content.match(pattern)
        if (match && match[1]) {
          diff = match[1].trim()
          break
        }
      }
    }

    return {
      diff,
      tests,
      changedFiles,
      changedPaths,
      untrackedFiles,
      testCommand,
      failureLog,
      headCommit,
      workspaceSnapshotId,
      workspaceSnapshotManifest
    }
  }

  /**
   * 检测项目中的测试命令
   */
  private detectTestCommands(workingDirectory: string): string[] {
    const commands: string[] = []

    // Node.js 项目
    if (existsSync(join(workingDirectory, 'package.json'))) {
      try {
        const pkg = JSON.parse(readFileSync(join(workingDirectory, 'package.json'), 'utf-8'))
        if (pkg.scripts?.test) {
          commands.push('npm test')
        }
      } catch {
        // ignore
      }
    }

    // Python 项目
    if (
      existsSync(join(workingDirectory, 'pytest.ini')) ||
      existsSync(join(workingDirectory, 'setup.py')) ||
      existsSync(join(workingDirectory, 'pyproject.toml'))
    ) {
      commands.push('pytest --tb=short -q')
    }

    // Go 项目
    if (existsSync(join(workingDirectory, 'go.mod'))) {
      commands.push('go test ./...')
    }

    // Rust 项目
    if (existsSync(join(workingDirectory, 'Cargo.toml'))) {
      commands.push('cargo test')
    }

    return commands
  }

  // ----------------------------------------------------------
  // 方案循环
  // ----------------------------------------------------------

  /**
   * 执行方案循环
   *
   * 流程（循环直到收敛）：
   * 1. A 生成方案（思考过程 + 方案作为消息）
   * 2. B/C 审查方案（审查意见作为消息）
   * 3. A 决策（采纳/拒绝建议，输出更新后的方案）
   * 4. 检查收敛条件：
   *    - B/C 没有新的建议
   *    - 或 A 认为不需要再调整
   *    - 或达到最大循环次数
   */
  async executePlanLoop(taskId: string): Promise<void> {
    const session = await this.sessionStore.getTask(taskId)
    if (!session) throw new Error('Task not found')

    // 如果已有最终方案，直接跳到执行阶段
    if (session.finalPlan) {
      console.log(`[Orchestrator] Task ${taskId} already has final plan, skipping to execution...`)
      if (session.autoExecute) {
        if (session.status !== 'approved') {
          try {
            await this.sessionStore.recordDirectExecutionPlanGrant(
              taskId,
              session.finalPlan.content,
              `task:${taskId}:existing-plan`,
              'system'
            )
          } catch (error: unknown) {
            if (!(error instanceof DirectExecutionConsentRequiredError)) throw error
            await this.sessionStore.transitionStatus(taskId, ['planning'], 'plan_ready')
            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              '该无人值守任务缺少新版风险确认记录，已安全暂停在方案待确认；请改为人工批准后继续。'
            )
            return
          }
        }
        await this.sessionStore.addMessage(
          taskId,
          'system',
          'action',
          '已有方案，无人值守执行已开启：跳过方案人工批准，开始执行开发...'
        )
        const executeRunId = await this.sessionStore.admitTaskRun(
          taskId,
          'execute',
          'A',
          {
            transitionFrom: ['planning', 'plan_ready', 'approved'],
            requestId: `task:${taskId}:existing-plan-admission`
          }
        )
        try {
          this.transitionActiveRun(taskId, session.projectPath)
          await this.executeDevelopmentLoop(taskId, undefined, executeRunId)
        } catch (err: unknown) {
          logRuntimeError({
            eventType: 'orchestrator.unattended_execution_failed',
            taskId,
            runId: executeRunId,
            phase: 'execute',
            error: err,
            attributes: { operation: 'unattended_execution' }
          })
          await this.sessionStore
            .failExecutingTaskRun(taskId, executeRunId, err instanceof Error ? err.message : String(err))
            .catch(() => false)
        }
      } else {
        await this.sessionStore.addMessage(taskId, 'system', 'action', '已有方案，等待人工确认...')
        await this.sessionStore.transitionStatus(taskId, ['planning'], 'plan_ready')
      }
      return
    }

    const agentA = await this.getAgentForTask('A', taskId)
    if (!agentA) throw new Error('Agent A not registered or disabled for this task')

    console.log(`[Orchestrator] Starting plan loop for task ${taskId}`)

    // 创建 plan run
    const planRunId = await this.sessionStore.createTaskRun(taskId, 'plan', 'A')

    let iteration = 0
    let converged = false
    const planMaxIterations = this.getPlanIterationLimit(session)

    while (iteration < planMaxIterations && !converged) {
      // 检查是否被停止
      if (await this.finishIfStopped(taskId, 'plan:stopped')) return

      iteration++
      console.log(`[Orchestrator] Plan loop iteration ${iteration} for task ${taskId}`)

      try {
        // 每轮开始前从 DB 刷新 session，确保 A 看到最新的 B/C 审查消息
        const currentPlanSession = await this.sessionStore.getTask(taskId)
        if (!currentPlanSession) throw new Error('Task not found')

        // 步骤 1：A 生成方案
        if (iteration === 1) {
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            'A 开始分析需求并生成方案...'
          )
        } else {
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            `A 开始第 ${iteration} 轮方案优化...`
          )
        }

        const planResult = await this.generatePlan(currentPlanSession, agentA, iteration, planRunId)

        // 记录 A 的思考过程
        if (planResult.analysis) {
          await this.sessionStore.addMessage(taskId, 'A', 'thinking', planResult.analysis)
        }

        // 记录 A 的方案
        await this.sessionStore.addMessage(taskId, 'A', 'plan', planResult.plan, {
          planVersion: currentPlanSession.planVersions.length + 1
        })

        // 保存方案版本
        await this.sessionStore.addPlanVersion(taskId, planResult.plan)

        // 刷新 session 对象
        let refreshedSession = await this.sessionStore.getTask(taskId)
        if (!refreshedSession) throw new Error('Task not found after refresh')

        // 步骤 2：B/C 审查
        await this.sessionStore.addMessage(taskId, 'system', 'action', 'B/C 开始审查方案...')
        const currentReviewContents = await this.requestPlanReview(
          refreshedSession,
          planRunId,
          iteration
        )

        // 刷新 session
        refreshedSession = await this.sessionStore.getTask(taskId)
        if (!refreshedSession) throw new Error('Task not found after refresh')

        // 步骤 3：A 决策
        await this.sessionStore.addMessage(
          taskId,
          'system',
          'action',
          'A 正在根据审查意见做出决策...'
        )
        const decision = await this.makeDecision(
          refreshedSession,
          currentReviewContents,
          planRunId,
          iteration
        )

        // 步骤 4：检查收敛条件（必须达到最小迭代次数）
        if (iteration >= this.config.minPlanIterations) {
          converged =
            this.checkConvergence(decision) && this.canPlanReviewConverge(currentReviewContents)
        } else {
          converged = false
        }

        if (decision.converged && !this.canPlanReviewConverge(currentReviewContents)) {
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            '方案审查仍包含 critical/major 问题，收敛门禁拒绝通过'
          )
        }

        if (!converged && iteration < planMaxIterations) {
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            `第 ${iteration} 轮审查完成，A 将根据建议优化方案...`
          )
        }
      } catch (error: unknown) {
        if (await this.finishIfStopped(taskId, 'plan:stopped')) return
        logRuntimeError({
          eventType: 'orchestrator.plan_iteration_failed',
          taskId,
          runId: planRunId,
          phase: 'plan',
          error,
          attributes: { operation: 'plan_iteration', iteration }
        })
        const errorMessage = error instanceof Error ? error.message : String(error)
        await this.sessionStore.addMessage(
          taskId,
          'system',
          'action',
          `方案生成失败: ${errorMessage}`
        )
        await this.sessionStore.failPlanTaskRun(taskId, planRunId, errorMessage)
        throw error
      }
    }

    if (converged && session.autoExecute) {
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        '方案循环已收敛，无人值守执行将跳过人工方案批准并继续开发...'
      )
    } else if (converged) {
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        '方案循环收敛，等待人工确认...'
      )
    } else if (session.autoExecute) {
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        `已达到最大循环次数 (${planMaxIterations})，方案尚未收敛；按无人值守开关使用最新候选方案继续开发...`
      )
    } else {
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        `已达到最大循环次数 (${planMaxIterations})，保存最新候选方案并等待人工确认...`
      )
    }

    const finalPlanSession = await this.sessionStore.getTask(taskId)
    const latestPlan = finalPlanSession?.planVersions[finalPlanSession.planVersions.length - 1]
    if (!latestPlan) throw new Error('方案循环结束时没有可供确认的方案版本')
    await this.sessionStore.saveFinalPlan(taskId, {
      content: latestPlan.content,
      adoptedSuggestions: [],
      rejectedSuggestions: []
    })

    const planReady = await this.sessionStore.completePlanTaskRun(taskId, planRunId, {
      iterations: iteration,
      converged
    })
    if (!planReady) return
    this.emit('plan:completed', taskId)

    // 获取最新的 session 状态（避免使用陈旧数据）
    const freshSession = await this.sessionStore.getTask(taskId)
    if (!freshSession) return

    // 无人值守任务无论方案是否在轮次上限内收敛，都跳过人工方案批准并继续开发。
    if (shouldStartDevelopmentAfterPlan(freshSession.autoExecute, converged)) {
      try {
        await this.sessionStore.recordDirectExecutionPlanGrant(
          taskId,
          latestPlan.content,
          `task:${taskId}:plan-run:${planRunId}`,
          'system',
          planRunId
        )
      } catch (error: unknown) {
        if (!(error instanceof DirectExecutionConsentRequiredError)) throw error
        await this.sessionStore.addMessage(
          taskId,
          'system',
          'action',
          '该无人值守任务缺少新版风险确认记录，已安全暂停在方案待确认；请改为人工批准后继续。'
        )
        return
      }
      console.log(
        `[Orchestrator] Unattended execution enabled for task ${taskId}, starting development...`
      )
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        converged
          ? '无人值守执行已开启：跳过方案人工批准，开始执行开发...'
          : '⚠️ 方案在最大轮次内未收敛；根据已确认的无人值守设置，跳过方案人工批准并使用最新候选方案继续开发...'
      )
      const executeRunId = await this.sessionStore.admitTaskRun(taskId, 'execute', 'A', {
        transitionFrom: ['plan_ready'],
        requestId: `task:${taskId}:plan-run:${planRunId}:admission`
      })
      try {
        this.transitionActiveRun(taskId, freshSession.projectPath)
        await this.executeDevelopmentLoop(taskId, undefined, executeRunId)
      } catch (err: unknown) {
        logRuntimeError({
          eventType: 'orchestrator.unattended_execution_failed',
          taskId,
          runId: executeRunId,
          phase: 'execute',
          error: err,
          attributes: { operation: 'unattended_execution' }
        })
        await this.sessionStore
          .failExecutingTaskRun(taskId, executeRunId, err instanceof Error ? err.message : String(err))
          .catch(() => false)
      }
    }
  }

  /**
   * 执行开发循环
   *
   * 流程：
   * 1. A 执行开发
   * 2. B/C 进行代码审查和测试
   * 3. 如果 B/C 有问题，A 参考建议修改
   * 4. 循环直到收敛（B/C 都没问题，或 A 和其中一个没问题）
   * 5. A 输出最终总结
   */
  private async pauseForHumanReview(
    taskId: string,
    executeRunId: string,
    iteration: number,
    issueCount: number
  ): Promise<boolean> {
    const paused = await this.sessionStore.pauseTaskRunForReview(taskId, executeRunId, {
      iterations: iteration,
      converged: false,
      paused: true,
      reason: 'human_review'
    })
    if (!paused) return false
    await this.sessionStore.addMessage(
      taskId,
      'system',
      'action',
      `第 ${iteration} 轮审查发现 ${issueCount} 个问题。任务已暂停；请逐项采纳或拒绝（“稍后”仍视为未决），完成后点击继续执行。`
    )
    this.emit('execution:paused', taskId)
    return true
  }

  private async executeDevelopmentLoop(
    taskId: string,
    retryMode: string | undefined,
    admittedRunId: string
  ): Promise<void> {
    // A run ID is evidence only after the control plane revalidates its authorization, dependency
    // snapshot, durable leases and fencing tokens. Keep this before every Git/Agent operation.
    await this.sessionStore.assertAdmittedExecutionRun(taskId, admittedRunId)
    const session = await this.sessionStore.getTask(taskId)
    if (!session) throw new Error('Task not found')

    const agentA = await this.getAgentForTask('A', taskId)
    if (!agentA) throw new Error('Agent A not registered or disabled for this task')

    console.log(`[Orchestrator] Starting development loop for task ${taskId}`)

    // 创建 execute run
    const executeRunId = admittedRunId

    if (!session.projectPath) {
      const message = '严格分支模式要求任务绑定项目路径'
      await this.sessionStore.failExecutingTaskRun(taskId, executeRunId, message)
      await this.sessionStore.addMessage(taskId, 'system', 'action', `❌ ${message}，执行已阻止。`)
      return
    }

    let iteration = 0
    const maxIterations = this.getExecutionIterationLimit(session)
    let converged = false
    let consecutiveAFailures = 0
    let verificationBlocked = false
    let verificationFailedNames: string[] = []
    const continuingExistingWork = this.isContinuingExistingWork(
      retryMode,
      session.executionVersions.length,
      Boolean(session.baseCommit)
    )

    while (iteration < maxIterations && !converged) {
      // 检查是否被停止
      if (await this.finishIfStopped(taskId, 'execution:stopped')) return

      iteration++
      console.log(`[Orchestrator] Development iteration ${iteration} for task ${taskId}`)

      try {
        // 刷新 session
        const currentSession = await this.sessionStore.getTask(taskId)
        if (!currentSession) throw new Error('Task not found')
        const verificationProfileProjectPath = getVerificationProfileProjectPath(currentSession)

        // 步骤 0：严格分支模式 — 仅在首轮迭代执行
        if (iteration === 1 && currentSession.projectPath) {
          const projectPath = currentSession.projectPath
          const {
            getGitStatus,
            checkoutTaskBranch,
            checkoutBranch,
            getCurrentCommit,
            verifyTaskBranch
          } = await import('../git-service.js')

          // 0.1 同项目并发由 startDevelopmentLoop 的进程内租约保证。
          // 0.2 验证 Git 仓库
          const gitStatus = getGitStatus(currentSession.projectPath)
          if (!gitStatus.isRepo) {
            await this.sessionStore.failExecutingTaskRun(
              taskId,
              executeRunId,
              '目标项目不是 Git 仓库'
            )
            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              '❌ 严格分支模式：目标项目不是 Git 仓库，执行已阻止。请先初始化 Git 并创建基准提交。'
            )
            this.cleanupTask(taskId)
            return
          } else if (continuingExistingWork) {
            // current 重试：校验当前分支是 ai-task/{taskId}，但跳过脏检查和切换
            const branchCheck = verifyTaskBranch(
              currentSession.projectPath,
              taskId,
              currentSession.baseCommit
            )
            if (!branchCheck.ok) {
              await this.sessionStore.blockDirectExecutionForPolicy(
                taskId,
                executeRunId,
                branchCheck.error || '任务分支校验失败'
              )
              await this.sessionStore.addMessage(
                taskId,
                'system',
                'action',
                `❌ 严格分支模式：${branchCheck.error}。当前分支与任务分支不一致，无法继续修复。`
              )
              this.cleanupTask(taskId)
              return
            }
            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              `🔄 继续修复模式：保留任务分支 \`${branchCheck.currentBranch}\` 现场，跳过环境初始化`
            )
          } else {
            // 0.3 切到用户选择的 base branch 并记录 baseCommit
            const baseBranch = currentSession.branch || 'main'
            let baseCommit = currentSession.baseCommit

            if (!baseCommit) {
              // 先尝试切到用户选择的分支
              const checkoutResult = checkoutBranch(currentSession.projectPath, baseBranch)
              if (!checkoutResult.success) {
                await this.sessionStore.failExecutingTaskRun(
                  taskId,
                  executeRunId,
                  `无法切换到分支 ${baseBranch}`
                )
                await this.sessionStore.addMessage(
                  taskId,
                  'system',
                  'action',
                  `❌ 严格分支模式：无法切换到用户选择的分支 \`${baseBranch}\`，请确认分支存在。`
                )
                this.cleanupTask(taskId)
                return
              }
              await this.sessionStore.addMessage(
                taskId,
                'system',
                'action',
                `🔀 已切换到基础分支 \`${baseBranch}\``
              )

              baseCommit = getCurrentCommit(projectPath) ?? undefined
              if (!baseCommit) {
                await this.sessionStore.failExecutingTaskRun(
                  taskId,
                  executeRunId,
                  '无法获取基准 commit'
                )
                await this.sessionStore.addMessage(
                  taskId,
                  'system',
                  'action',
                  '❌ 严格分支模式：无法获取 Git 基准 commit，执行中止。'
                )
                this.cleanupTask(taskId)
                return
              }
              await this.sessionStore.setBaseCommit(taskId, baseCommit)
            }

            // 0.4 检查工作区脏状态（未提交变更 → 阻止执行）
            const freshStatus = getGitStatus(currentSession.projectPath)
            if (freshStatus.isDirty) {
              await this.sessionStore.failExecutingTaskRun(
                taskId,
                executeRunId,
                '工作区存在未提交的变更'
              )
              await this.sessionStore.addMessage(
                taskId,
                'system',
                'action',
                `❌ 严格分支模式：分支 \`${baseBranch}\` 存在未提交的变更，执行已阻止。\n请先提交或暂存以下文件：\n\`\`\`\n${freshStatus.dirtyFiles.substring(0, 1000)}\n\`\`\`\n提交后可通过"开始执行"按钮重新启动。`
              )
              this.cleanupTask(taskId)
              return
            }

            // 0.5 从 base branch 创建/切换到任务分支 ai-task/{taskId}
            const branchResult = checkoutTaskBranch(currentSession.projectPath, taskId, baseCommit)
            if (!branchResult.success) {
              await this.sessionStore.failExecutingTaskRun(
                taskId,
                executeRunId,
                branchResult.error || '任务分支创建失败'
              )
              await this.sessionStore.addMessage(
                taskId,
                'system',
                'action',
                `❌ 严格分支模式：${branchResult.error}`
              )
              this.cleanupTask(taskId)
              return
            }

            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              `🔀 严格分支模式：基于 \`${baseBranch}\`（commit: \`${baseCommit}\`）创建任务分支 \`${branchResult.currentBranch}\`，当前 HEAD: \`${branchResult.headCommit}\``
            )

            const baselineReady = await this.captureVerificationBaseline(
              currentSession.projectPath,
              verificationProfileProjectPath,
              taskId,
              executeRunId,
              baseCommit
            )
            if (!baselineReady) {
              if (await this.finishIfStopped(taskId, 'execution:stopped')) return
              await this.sessionStore.failExecutingTaskRun(
                taskId,
                executeRunId,
                'Verification baseline changed the workspace or could not be captured'
              )
              this.cleanupTask(taskId)
              return
            }
          }
        }

        // 步骤 1：A 执行开发
        if (this.isInitialDevelopmentIteration(iteration, continuingExistingWork)) {
          await this.sessionStore.addMessage(taskId, 'system', 'action', 'A 开始执行开发...')
        } else {
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            `A 开始第 ${iteration} 轮修改...`
          )
        }

        const plan =
          currentSession.finalPlan?.content ||
          currentSession.planVersions[currentSession.planVersions.length - 1]?.content ||
          '无方案'
        const recentReviews = currentSession.codeReviews
          .filter(review => !review.invalidatedAt)
          .map(review =>
            `${review.agent}: ${JSON.stringify({ issues: review.issues, suggestions: review.suggestions, overallAssessment: review.overallAssessment })}`
          )
          .join('\n\n')
        const approvalFeedback = currentSession.humanApproval?.feedback?.trim()
        const approvalSection = approvalFeedback
          ? `\n## 人工批准约束（优先于方案示例）\n${approvalFeedback}\n`
          : ''
        const executionGuidance = this.getExecutionGuidance(currentSession).content
        const guidanceSection = executionGuidance
          ? `\n## 最新人工执行指导（优先级最高）\n${executionGuidance}\n`
          : ''

        let devPrompt: string
        if (this.isInitialDevelopmentIteration(iteration, continuingExistingWork)) {
          devPrompt = `请在当前任务分支执行开发。实际代码、需求和人工批准约束优先于方案中的示例代码。

## 需求
${currentSession.requirement}
${approvalSection}
${guidanceSection}
## 已批准方案
${plan}

## 执行环境
项目路径：${currentSession.projectPath || '当前目录'}
当前任务分支：ai-task/${taskId}
基础分支：${currentSession.branch || 'main'}

执行规则：
1. 开始前检查 git status、当前分支和实际相关代码；系统已创建并验证任务分支，不要 checkout/创建/删除分支，不要 commit、reset、clean 或回滚现有变更。
2. 只修改本需求需要的代码、测试和文档；方案与实际代码冲突时以实际代码为准，并在报告中说明偏差。
3. 新文件必须保留在工作区，不能遗漏未跟踪文件。不要删除、禁用、跳过或弱化 required 测试。
4. 实现后只运行与改动直接相关的聚焦测试，每个相同命令最多运行一次。系统随后会独立运行完整 Verification Profile，不要在本调用中抢跑或重复 required 验证命令。
5. 测试命令必须前台直接执行；不要使用后台任务、管道、重定向、tail、grep 或 tee。命令停滞或出现历史失败时记录事实并继续生成报告，不要反复换写法重跑。
6. 可以用明确列出本需求测试类的命令做聚焦诊断，但不得用排除模式、skipTests 或其他绕过方式声称完整测试通过。

最终只输出执行报告，包含：变更文件与目的、实际运行的命令及结果、相对方案的偏差、尚存风险。未运行的测试必须明确写“未运行”。`
        } else {
          // 收集已采纳的 review issues
          const latestReviewRunId = currentSession.codeReviews
            .map(review => review.runId)
            .filter((runId): runId is string => Boolean(runId))
            .at(-1)
          const adoptedIssues = currentSession.codeReviews
            .filter(review => review.runId === latestReviewRunId)
            .flatMap(review => review.issues)
            .filter(i => i.decision === 'adopted')
          const rejectedIssues = currentSession.codeReviews
            .filter(review => review.runId === latestReviewRunId)
            .flatMap(review => review.issues)
            .filter(i => i.decision === 'rejected')

          const adoptedSection =
            adoptedIssues.length > 0
              ? `\n## 必须修复的已采纳问题\n人工裁决备注优先于审查者原始建议；两者冲突时必须执行人工裁决。\n${adoptedIssues.map(i => this.formatAdoptedIssueForPrompt(i)).join('\n')}\n`
              : ''
          const rejectedSection =
            rejectedIssues.length > 0
              ? `\n## 人工已拒绝的问题\n${rejectedIssues.map(i => `- [${i.severity}] ${i.description}${i.comment ? `（理由：${i.comment}）` : ''}`).join('\n')}\n不要仅因这些已拒绝意见修改代码；如实际代码证据表明仍需修改，请在报告中说明新证据。\n`
              : ''

          devPrompt = `在当前任务分支继续或修复现有工作。先检查现有 diff 和实际代码，保留上一轮正确变更。若上次调用在执行版本持久化前中断且尚无审查意见，完成原需求中未收尾事项并如实报告已有验证失败。

## 原始需求
${currentSession.requirement}
${approvalSection}
${guidanceSection}
## 已批准方案
${plan}

${adoptedSection}
${rejectedSection}
## 审查意见
${recentReviews}

项目路径：${currentSession.projectPath || '当前目录'}
当前任务分支：ai-task/${taskId}
基础分支：${currentSession.branch || 'main'}

不要 checkout/创建/删除分支，不要 commit、reset、clean 或回滚已有正确变更。只修复已采纳问题、最新人工指导和 required 验证失败；已拒绝问题不得悄悄实现。修复轮不要运行构建或测试，完整 Verification Profile 将由系统在本调用结束后独立执行；不要使用后台任务、管道、重定向、tail、grep、tee、排除测试或 skipTests。

最终只输出修复报告，包含：逐项修复证据、变更文件、实际命令与结果、未解决风险。未运行的测试必须明确写“未运行”。`
        }

        let skipReviewerForPathPolicy = false
        const devResult = await agentA.execute(devPrompt, {
          sessionId: currentSession.id,
          taskId,
          workingDirectory: currentSession.projectPath,
          timeout: 1_200_000,
          retrySafe: false,
          signal: this.getTaskSignal(taskId),
          invocation: {
            phase: 'execution',
            iteration,
            runId: executeRunId,
            sourceRoles: iteration === 1 ? ['human'] : ['B', 'C', 'human']
          }
        })

        if (await this.finishIfStopped(taskId, 'execution:stopped')) return

        // 保存 token 使用情况
        if (devResult.usage) {
          await this.sessionStore.updateTokenUsage(
            taskId,
            'A',
            devResult.usage.inputTokens,
            devResult.usage.outputTokens,
            estimateModelCostUsd(
              agentA.model,
              devResult.usage.inputTokens,
              devResult.usage.outputTokens
            )
          )
        }

        if (devResult.success && devResult.content) {
          const evidenceSession = await this.sessionStore.getTask(taskId)
          // 从任务基准 commit 提取真实 Git 证据，包含已提交和未跟踪文件。
          const initialEvidence = await this.extractEvidence(
            devResult.content,
            currentSession.projectPath,
            evidenceSession?.baseCommit,
            executeRunId
          )

          await this.sessionStore.addMessage(taskId, 'A', 'action', devResult.content)

          // 运行项目验证命令（每轮都跑）
          let evidence = initialEvidence
          let verificationResults: VerificationResult[]
          let verificationProfile: VerificationProfileSnapshot
          if (currentSession.projectPath) {
            const stableVerification = await this.verifyStableWorkspace(
              devResult.content,
              currentSession.projectPath,
              verificationProfileProjectPath,
              taskId,
              executeRunId,
              evidenceSession?.baseCommit,
              initialEvidence,
              evidenceSession?.verificationWaiver || null
            )
            evidence = stableVerification.evidence
            verificationResults = stableVerification.verificationResults
            verificationProfile = stableVerification.profile
          } else {
            verificationProfile = buildVerificationProfileSnapshot(
              'auto-detected',
              'Missing project',
              'error-v1',
              []
            )
            verificationResults = [
              {
                name: 'workspace snapshot',
                command: 'capture workspace snapshot',
                passed: false,
                output: '任务没有项目路径，无法生成验证证据。',
                duration: 0,
                required: true,
                failureKind: 'profile_error'
              }
            ]
          }

          const pathViolations = getPathPolicyViolations(
            evidence.changedPaths,
            evidenceSession?.pathPolicy || { allow: [], deny: [] }
          )
          const formattedPathViolations = pathViolations.map(violation =>
            violation.reason === 'denied'
              ? `${violation.path}（命中 deny: ${violation.pattern}）`
              : `${violation.path}（未命中任何 allow 规则）`
          )
          skipReviewerForPathPolicy = !canInvokeReviewersAfterPathGate(pathViolations)
          if (evidenceSession?.autoExecute) {
            const observedRisk = await evaluateObservedDirectExecutionRisk({
              taskId,
              requestId: `task:${taskId}:run:${executeRunId}:iteration:${iteration}:observed-risk`,
              changedPaths: evidence.changedPaths,
              changedBytes: evidence.workspaceSnapshotManifest
                ? evidence.workspaceSnapshotManifest.tracked.binaryDiffArtifact.sizeBytes +
                  evidence.workspaceSnapshotManifest.untracked.reduce(
                    (sum, entry) => sum + (entry.artifact?.sizeBytes || 0),
                    0
                  )
                : 0,
              verificationCommandCount: verificationProfile.commands.filter(
                command => command.required !== false
              ).length,
              hasVerificationWaiver: Boolean(evidenceSession.verificationWaiver)
            })
            if (!observedRisk?.directExecutionAllowed) {
              const reason = observedRisk?.reasons.join('；') || '实际变更无法通过风险策略复算'
              await this.sessionStore.blockDirectExecutionForPolicy(
                taskId,
                executeRunId,
                `实际变更超出直接执行策略：${reason}`
              )
              await this.sessionStore.addMessage(
                taskId,
                'system',
                'action',
                `🚫 实际变更超出直接执行策略，已在 B/C 调用前停止并转人工重试：${reason}`
              )
              this.cleanupTask(taskId)
              return
            }
          }
          if (formattedPathViolations.length > 0) {
            verificationResults.push({
              name: 'workspace path policy',
              command: 'enforce task path policy',
              passed: false,
              output: `检测到越界变更：\n${formattedPathViolations.map(item => `- ${item}`).join('\n')}`,
              duration: 0,
              required: true,
              failureKind: 'coverage_missing',
              workspaceSnapshotId: evidence.workspaceSnapshotId
            })
          }

          const verificationBaseCommit =
            evidence.workspaceSnapshotManifest?.baseCommit || evidenceSession?.baseCommit || 'missing'
          const baseline =
            verificationBaseCommit === 'missing'
              ? undefined
              : await loadVerificationBaseline(taskId, verificationBaseCommit)
          verificationResults = compareVerificationResults(
            verificationResults,
            verificationProfile,
            baseline,
            {
              baseCommit: verificationBaseCommit,
              workspaceSnapshotId: evidence.workspaceSnapshotId || 'missing',
              executionVersion: (evidenceSession?.executionVersions.length || 0) + 1
            }
          )

          let verificationGate = evaluateVerificationGate(
            verificationResults,
            evidence.workspaceSnapshotId,
            evidenceSession?.verificationWaiver
          )
          if (!verificationGate.allowed && verificationGate.failedRequiredNames.length === 0) {
            verificationResults.push({
              name: 'verification evidence gate',
              command: 'validate verification coverage and workspace snapshot binding',
              passed: false,
              output: verificationGate.reason || '验证证据不满足进入待验收的最低门禁。',
              duration: 0,
              required: true,
              failureKind: 'coverage_missing',
              workspaceSnapshotId: evidence.workspaceSnapshotId
            })
            verificationResults = compareVerificationResults(
              verificationResults,
              verificationProfile,
              baseline,
              {
                baseCommit: verificationBaseCommit,
                workspaceSnapshotId: evidence.workspaceSnapshotId || 'missing',
                executionVersion: (evidenceSession?.executionVersions.length || 0) + 1
              }
            )
            verificationGate = evaluateVerificationGate(
              verificationResults,
              evidence.workspaceSnapshotId,
              evidenceSession?.verificationWaiver
            )
          }

          if (evidence.workspaceSnapshotManifest) {
            await recordTaskWorkspaceArtifactUsage(
              taskId,
              evidence.workspaceSnapshotManifest
            )
          }
          const persistedExecutionVersion = await this.sessionStore.addExecutionVersion(taskId, {
            runId: executeRunId,
            diff: evidence.diff,
            tests:
              verificationResults
                ?.map(
                  result =>
                    `## ${result.name}\nCommand: ${result.command || '(unknown)'}\nPassed: ${result.passed}\nDuration: ${result.duration}ms\n${result.output}`
                )
                .join('\n\n') || evidence.tests,
            changedFiles: evidence.changedFiles,
            untrackedFiles: evidence.untrackedFiles,
            baseCommit:
              evidence.workspaceSnapshotManifest?.baseCommit || evidenceSession?.baseCommit,
            headCommit: evidence.headCommit,
            workspaceSnapshotId: evidence.workspaceSnapshotId,
            workspaceSnapshotManifest: evidence.workspaceSnapshotManifest,
            verificationResults,
            pathPolicyViolations: formattedPathViolations,
            testCommand: evidence.testCommand,
            failureLog: evidence.failureLog,
            report: devResult.content,
            author: 'A'
          })

          if (await this.finishIfStopped(taskId, 'execution:stopped')) return

          // 记录验证结果 + 门禁化：required 失败生成 blocking issue
          if (verificationResults.length > 0) {
            const failed = verificationResults.filter(r => !r.passed)
            const summary =
              verificationResults
                .map(
                  r => `${r.passed ? '✅' : r.required ? '🚫' : '⚠️'} ${r.name} (${r.duration}ms)`
                )
                .join('\n') +
              (failed.length > 0
                ? `\n\n${failed.length}/${verificationResults.length} 验证失败`
                : '\n\n✅ 全部验证通过')

            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              `🔍 项目验证结果：\n${summary}`
            )

            // 必选验证失败 → 生成 blocking issue + 强制标记不收敛；通过的后续
            // 验证会在同一生命周期中为此前 verification issue 生成解决证据。
            await this.sessionStore.reconcileCodeReviews(taskId, existingReviews =>
              reconcileVerificationIssues(existingReviews, verificationResults, {
                runId: executeRunId,
                snapshotId: evidence.workspaceSnapshotId,
                executionVersion: persistedExecutionVersion.version
              }).reviews
            )

            verificationBlocked = !verificationGate.allowed
            verificationFailedNames = verificationBlocked
              ? verificationGate.failedRequiredNames.length > 0
                ? verificationGate.failedRequiredNames
                : ['verification evidence gate']
              : []
          }
        } else {
          // A 执行失败 → 跳过本轮的 B/C 审查，进入下一轮或中止
          const failureMsg = devResult.error || 'A 执行返回空内容'
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            `❌ A 执行失败（第 ${iteration} 轮）: ${failureMsg}`
          )

          // 跟踪连续失败次数，超过阈值则中止
          consecutiveAFailures++
          if (consecutiveAFailures >= 2) {
            await this.sessionStore.failExecutingTaskRun(
              taskId,
              executeRunId,
              `A 连续 ${consecutiveAFailures} 次执行失败`
            )
            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              `❌ A 连续 ${consecutiveAFailures} 次执行失败，任务中止。请检查方案或 Agent 配置后重试。`
            )
            this.cleanupTask(taskId)
            return
          }

          // 继续下一轮迭代让 A 重试
          continue
        }

        // 重置连续失败计数（本轮成功了）
        consecutiveAFailures = 0

        // 再次检查是否被停止
        if (await this.finishIfStopped(taskId, 'execution:stopped')) return

        if (skipReviewerForPathPolicy) {
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            '🚫 路径 allow/deny 门禁在 reviewer 调用前失败；本轮不会消耗 B/C 调用，A 将先修复越界变更。'
          )
          continue
        }

        // 步骤 2：B/C 进行代码审查
        await this.sessionStore.addMessage(taskId, 'system', 'action', 'B/C 开始代码审查...')

        // 同一轮 reviewer 必须基于同一份人工指导快照。审查期间新增的指导会让
        // 本轮结果失效，避免旧 prompt 的“无问题”覆盖更晚的人类决定。
        const reviewSession = await this.sessionStore.getTask(taskId)
        if (!reviewSession) throw new Error('Task not found')
        const reviewGuidance = this.getExecutionGuidance(reviewSession)
        const reviewExecutionVersion = reviewSession.executionVersions.at(-1)
        const reviewSnapshotId = reviewExecutionVersion?.workspaceSnapshotId

        let rawResults: CodeReviewAttempt[] = await Promise.all(
          (['B', 'C'] as const).map(async role => {
            // 使用任务级配置获取 agent（含启用检查和 provider/model 覆盖）
            const agent = await this.getAgentForTask(role, taskId)
            if (!agent) {
              await this.sessionStore.addMessage(
                taskId,
                'system',
                'action',
                `${role} 已被任务级配置禁用，跳过审查`
              )
              return {
                role,
                status: 'skipped' as const,
                hasIssues: false,
                issueCount: 0
              }
            }
            try {
              await this.sessionStore.addMessage(
                taskId,
                'system',
                'action',
                `${role} (${agent.name}) 开始审查...`
              )

              // 获取最新的执行版本作为证据
              const freshSession = await this.sessionStore.getTask(taskId)
              const latestVersion =
                freshSession?.executionVersions[freshSession.executionVersions.length - 1]

              const reviewPrompt = `请以只读方式审查本次任务从 base commit 到当前工作区的真实变更。不要信任执行报告中的自我评价；必要时读取工作目录中的相关文件核对。只报告本次 diff 引入或明确加重的、会影响正确性、安全性、兼容性、性能、可验证性或验收结果的问题。

## 原始需求
${currentSession.requirement}

## 人工批准约束
${approvalFeedback || '无'}

## 最新人工执行指导
${reviewGuidance.content || '无'}

## 控制面独立验证结果（权威证据）
${this.formatVerificationEvidence(latestVersion?.verificationResults)}

这里记录的是执行者返回后由控制面独立运行的 Verification Profile，不是执行者的自我陈述。执行报告中“未运行测试”仅表示 A 没有自行运行；reviewer 自己未重跑也不代表结果未经验证。
标记为 historical_failure 的失败已由 command/profile/version/base commit 和基线快照精确复算，不是本任务新增回归；不得仅凭该历史失败阻断本轮。new_failure、interactive_blocked 或 environment_blocked 仍必须阻断。

## Workspace Snapshot ID
${latestVersion?.workspaceSnapshotId || '缺失（必须作为验证证据问题报告）'}

本轮 diff、Verification Results 和审查结论必须引用上述同一快照。不要把其他轮次或后续工作区状态混入结论。

## 执行报告
${devResult.content || '无报告'}

## 变更文件列表
${latestVersion?.changedFiles || '未提取到变更文件列表'}

## 未跟踪文件
${latestVersion?.untrackedFiles || '无'}

## Base Commit
${latestVersion?.baseCommit || currentSession.baseCommit || '未知'}

## 代码变更 (Diff)
${latestVersion?.diff || '未提取到 diff，请从报告中分析变更内容'}

## 测试输出
${latestVersion?.tests || '未提取到测试输出，请从报告中分析测试结果'}

## 项目路径
${currentSession.projectPath || '当前目录'}

## 审查要求
1. 逐项核对需求和人工批准约束是否满足。
2. 检查真实 diff、未跟踪文件、调用链、错误处理、安全边界和测试断言，不要只复述报告。
3. 不要把纯风格偏好、可选增强或未由本次变更引入的历史问题放入 issues；它们只能放 suggestions。
4. 每个 issue 必须给出准确文件和尽可能准确的行号；合并重复根因，但必须完整保留所有互不重复的实质问题，不得因数量删减。
   rootCause 必须是稳定的短标识，格式建议为“文件#符号或配置项#被破坏的不变量”；B/C 对同一根因应使用相同标识，不要包含严重度、行号或修复措辞。
5. severity：critical 仅用于确定的安全漏洞、数据损坏、无法编译/启动或核心验收不可达；major 用于阻止验收或高概率回归；minor 用于非阻塞局部缺陷；info 仅用于低风险事实。
6. required 验证失败必须作为 issue，不得建议禁用、跳过或改成人工验证。
7. 不要运行构建、测试、应用、包管理器或其他可能长时间执行的命令。验证结果已由控制面提供；只允许读取文件以及执行只读的 Git/搜索查询来核对 diff。
8. 控制面独立验证结果是本轮测试状态的权威证据。若其明确为 PASS，不得仅因 A 声称自己未运行测试、reviewer 没有重跑或输出被截断，就把“未经验证”列为 issue；只有证据缺失、FAIL 或与代码事实明确矛盾时才报告验证问题。

## 输出格式
只输出一个合法 JSON 对象，不要 Markdown、代码围栏或额外文字：
${this.getStructuredReviewJsonSafetyRules()}
{
  "issues": [
    {
      "severity": "critical|major|minor|info",
      "rootCause": "文件#符号或配置项#被破坏的不变量",
      "file": "文件路径",
      "line": 行号,
      "description": "问题描述",
      "suggestion": "修改建议"
    }
  ],
  "suggestions": ["总体建议1", "总体建议2"],
  "overallAssessment": "整体评估结论"
}
如果没有实质问题，issues 为空数组。`

              const reviewResult = await agent.execute(reviewPrompt, {
                taskId,
                workingDirectory: currentSession.projectPath,
                readOnly: true,
                timeout: 900_000,
                signal: this.getTaskSignal(taskId),
                invocation: {
                  phase: 'code_review',
                  iteration,
                  runId: executeRunId,
                  sourceRoles: ['A']
                }
              })
              this.assertRunLeaseActive(taskId, executeRunId)

              // 保存 token 使用情况
              if (reviewResult.usage) {
                await this.sessionStore.updateTokenUsage(
                  taskId,
                  role as 'B' | 'C',
                  reviewResult.usage.inputTokens,
                  reviewResult.usage.outputTokens,
                  estimateModelCostUsd(
                    agent.model,
                    reviewResult.usage.inputTokens,
                    reviewResult.usage.outputTokens
                  )
                )
              }

              if (reviewResult.success && reviewResult.content) {
                let reviewContent = reviewResult.content.trim()
                let codeReview: Omit<CodeReview, 'id' | 'timestamp'>
                try {
                  codeReview = this.parseCodeReview(role as 'B' | 'C', reviewContent)
                } catch {
                  await this.sessionStore.addMessage(
                    taskId,
                    role as 'B' | 'C',
                    'action',
                    `[代码审查格式无效，原始输出]\n${reviewContent}`
                  )
                  await this.sessionStore.addMessage(
                    taskId,
                    'system',
                    'action',
                    `${agent.name} 代码审查内容已返回，正在进行一次仅格式修复`
                  )
                  const repaired = await agent.execute(
                    `只修复下面代码审查的 JSON 格式和字段，不要重新审查，不要增加、删除或压缩实质问题，也绝不能提高严重度。原文 medium 映射为 minor，low 映射为 info；原文明示为“非阻塞、可选、仅建议”的内容应放入 suggestions 而不是 issues。只输出一个 JSON 对象；severity 只能是 critical、major、minor、info。\n${this.getStructuredReviewJsonSafetyRules()}\n\n目标结构：\n{"issues":[{"severity":"critical|major|minor|info","rootCause":"稳定根因标识","file":"文件路径","line":1,"description":"问题描述","suggestion":"建议"}],"suggestions":[],"overallAssessment":"整体评估"}\n\n原始输出：\n${reviewContent}`,
                    {
                      taskId,
                      workingDirectory: currentSession.projectPath,
                      readOnly: true,
                      maxTurns: 2,
                      timeout: 300_000,
                      signal: this.getTaskSignal(taskId),
                      invocation: {
                        phase: 'code_review_format_repair',
                        iteration,
                        runId: executeRunId,
                        sourceRoles: [role]
                      }
                    }
                  )
                  this.assertRunLeaseActive(taskId, executeRunId)
                  if (repaired.usage) {
                    await this.sessionStore.updateTokenUsage(
                      taskId,
                      role as 'B' | 'C',
                      repaired.usage.inputTokens,
                      repaired.usage.outputTokens,
                      estimateModelCostUsd(
                        agent.model,
                        repaired.usage.inputTokens,
                        repaired.usage.outputTokens
                      )
                    )
                  }
                  if (!repaired.success || !repaired.content?.trim()) {
                    throw new Error(
                      `Code review format repair failed: ${repaired.error || '未返回有效内容'}`
                    )
                  }
                  reviewContent = repaired.content.trim()
                  codeReview = this.parseCodeReview(role as 'B' | 'C', reviewContent)
                }

                await this.sessionStore.addMessage(
                  taskId,
                  role as 'B' | 'C',
                  'review',
                  reviewContent
                )
                await this.sessionStore.addCodeReview(taskId, {
                  ...codeReview,
                  runId: executeRunId,
                  workspaceSnapshotId: latestVersion?.workspaceSnapshotId,
                  guidanceSnapshotId: reviewGuidance.latestId,
                  version: latestVersion?.version || iteration
                })

                const hasIssues = codeReview.issues.length > 0
                return {
                  role,
                  status: 'success' as const,
                  hasIssues,
                  issueCount: codeReview.issues.length
                }
              }

              // review 执行失败（CLI 返回错误）
              await this.sessionStore.addMessage(
                taskId,
                'system',
                'action',
                `${agent.name} 审查执行失败: ${reviewResult.error || '无输出'}`
              )
              return {
                role,
                status: 'failed' as const,
                hasIssues: false,
                issueCount: 0
              }
            } catch (err: unknown) {
              if (this.isRunLeaseLost(taskId, executeRunId)) {
                return {
                  role,
                  status: 'failed' as const,
                  hasIssues: false,
                  issueCount: 0
                }
              }
              logRuntimeError({
                eventType: 'orchestrator.code_review_failed',
                taskId,
                runId: executeRunId,
                phase: 'code_review',
                error: err,
                attributes: { operation: 'code_review', role, iteration }
              })
              const errMessage = err instanceof Error ? err.message : String(err)
              await this.sessionStore.addMessage(
                taskId,
                'system',
                'action',
                `${agent.name} 审查异常: ${errMessage}`
              )
              // 已启用 reviewer 的异常会阻止本轮收敛。
              return {
                role,
                status: 'failed' as const,
                hasIssues: false,
                issueCount: 0
              }
            }
          })
        )

        if (await this.finishIfStopped(taskId, 'execution:stopped')) return

        // 传输或结构化格式失败只重试失败的 reviewer。成功 reviewer 的结果、A 的
        // 执行结果和 Verification Results 均原样复用，不开启新的执行迭代。
        const failedInitialReviewers = rawResults.filter(result => result.status === 'failed')
        if (failedInitialReviewers.length > 0) {
          const retried = await Promise.all(
            failedInitialReviewers.map(result =>
              this.retryFailedCodeReviewer(
                result.role,
                taskId,
                executeRunId,
                iteration,
                reviewSnapshotId,
                reviewGuidance.latestId,
                devResult.content
              )
            )
          )
          const retriedByRole = new Map(retried.map(result => [result.role, result]))
          rawResults = rawResults.map(result => retriedByRole.get(result.role) || result)
        }

        if (await this.finishIfStopped(taskId, 'execution:stopped')) return

        const postReviewSession = await this.sessionStore.getTask(taskId)
        if (!postReviewSession) throw new Error('Task not found')
        const postReviewGuidance = this.getExecutionGuidance(postReviewSession)
        const guidanceChangedDuringReview = postReviewGuidance.latestId !== reviewGuidance.latestId
        const reviewerContextCurrent = await this.isCodeReviewContextCurrent(
          taskId,
          reviewSnapshotId,
          reviewGuidance.latestId
        )
        const staleReviewers = rawResults.filter(result => result.status === 'stale')
        const reviewContextStale = !reviewerContextCurrent || staleReviewers.length > 0
        if (reviewContextStale) {
          const reason = guidanceChangedDuringReview
            ? '人工执行指导在审查期间发生变化'
            : 'workspace snapshot 在审查期间发生变化或无法复核'
          await this.invalidateReviewerSnapshot(taskId, executeRunId, reviewSnapshotId, reason)
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            `检测到 ${reason}：本轮 reviewer 结果已标记失效，禁止用于收敛或问题解决证据。`
          )
        }

        // 步骤 3：检查收敛条件
        // 收敛要求：至少有一个 reviewer 启用，且所有已启用 reviewer 都成功且无问题。
        const successResults = rawResults.filter(r => r.status === 'success')
        const failedReviewers = rawResults.filter(r => r.status === 'failed')
        let lifecycleBlockingIssues: CodeIssue[] = []

        if (
          !reviewContextStale &&
          failedReviewers.length === 0 &&
          successResults.length > 0 &&
          reviewExecutionVersion
        ) {
          lifecycleBlockingIssues = await this.reconcileReviewerRun(
            taskId,
            executeRunId,
            reviewSnapshotId,
            reviewExecutionVersion.version
          )
        }

        if (failedReviewers.length > 0) {
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            `❌ reviewer-only retry 后仍失败：${failedReviewers.map(r => r.role).join(', ')}。为避免 A 空跑和重复 Verification Profile，本 run 直接失败（成功 reviewer: ${successResults.map(r => r.role).join(', ') || '无'}）。`
          )
          await this.sessionStore.failExecutingTaskRun(
            taskId,
            executeRunId,
            `Reviewer retry exhausted: ${failedReviewers.map(result => result.role).join(', ')}`
          )
          this.cleanupTask(taskId)
          return
        }

        // 统一计算发现问题（用于后续消息）
        const issuesFound = lifecycleBlockingIssues
        const issueCount = lifecycleBlockingIssues.length

        // 保存验证阻断状态（重置前用于消息判断）
        const verificationBlockedBeforeReset = verificationBlocked
        const verificationFailedCount = verificationFailedNames.length

        // 验证阻断：required 验证失败 → 强制不收敛
        if (verificationBlocked) {
          converged = false
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            `🚫 第 ${iteration} 轮验证门禁失败：${verificationFailedCount} 个必选命令未通过（${verificationFailedNames.join(', ')}），任务无法收敛。A 将根据验证输出修复代码...`
          )
        } else if (reviewContextStale) {
          converged = false
        } else if (successResults.length === 0) {
          // 没有任何成功 reviewer（包括全部禁用/跳过）时禁止收敛。
          converged = false
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            `❌ 第 ${iteration} 轮审查：没有 reviewer 成功返回结果，任务不能收敛...`
          )
        } else {
          // 只基于合并后的 canonical root-cause 生命周期判断；已 waived 或本轮具备
          // reviewer 解决证据的问题不会再次阻断。
          converged =
            this.canCodeReviewConverge(
              rawResults.map(result =>
                result.status === 'success'
                  ? { ...result, hasIssues: lifecycleBlockingIssues.length > 0 }
                  : result
              ),
              false
            ) && lifecycleBlockingIssues.length === 0
        }

        if (converged) {
          const lifecycleSession = await this.sessionStore.getTask(taskId)
          const unresolvedAdopted = lifecycleSession
            ? getUnresolvedAdoptedIssues(lifecycleSession.codeReviews)
            : []
          if (unresolvedAdopted.length > 0) {
            converged = false
            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              `🚫 ${unresolvedAdopted.length} 个已采纳问题尚无后续执行版本上的验证或 reviewer 复核证据，禁止进入待验收。`
            )
          }
        }

        // 重置验证阻断标记（下轮重新判断）
        verificationBlocked = false
        verificationFailedNames = []

        // 人工模式将 reviewer 问题持久化为暂停点。请求结束、服务重启都不会
        // 丢失等待状态；用户完成本轮决策后再显式继续执行。
        if (
          !converged &&
          !currentSession.autoExecute &&
          !verificationBlockedBeforeReset &&
          issuesFound.length > 0
        ) {
          await this.pauseForHumanReview(taskId, executeRunId, iteration, issueCount)
          return
        }

        if (!converged && iteration < maxIterations) {
          if (verificationBlockedBeforeReset) {
            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              `第 ${iteration} 轮完成：验证门禁失败（${verificationFailedCount} 个命令），A 将继续修改...`
            )
          } else if (reviewContextStale) {
            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              `第 ${iteration} 轮审查快照已过期，A 将执行最新人工指导...`
            )
          } else {
            await this.sessionStore.addMessage(
              taskId,
              'system',
              'action',
              `第 ${iteration} 轮审查完成，发现 ${issueCount} 个问题，A 将继续修改...`
            )
          }
        }
      } catch (error: unknown) {
        if (this.isRunLeaseLost(taskId, executeRunId)) return
        logRuntimeError({
          eventType: 'orchestrator.development_iteration_failed',
          taskId,
          runId: executeRunId,
          phase: 'execute',
          error,
          attributes: { operation: 'development_iteration', iteration }
        })
        const errorMsg = error instanceof Error ? error.message : String(error)
        await this.sessionStore.addMessage(taskId, 'system', 'action', `执行失败: ${errorMsg}`)
        await this.sessionStore.failExecutingTaskRun(taskId, executeRunId, errorMsg)
        throw error
      }
    }

    // 步骤 4：A 输出最终总结
    if (await this.finishIfStopped(taskId, 'execution:stopped')) return
    await this.sessionStore.addMessage(taskId, 'system', 'action', 'A 正在生成最终总结...')

    try {
      const finalSession = await this.sessionStore.getTask(taskId)
      if (!finalSession) throw new Error('Task not found')

      const executionContext = finalSession.executionVersions
        .map(version => `执行报告：\n${version.report}\n\n验证结果：\n${version.tests}`)
        .join('\n\n---\n\n')
      const reviewContext = finalSession.codeReviews
        .map(
          review =>
            `${review.agent}: ${review.overallAssessment}\n${review.issues
              .map(
                issue =>
                  `- [${issue.severity}] ${issue.description} (${issue.decision || '未决'}${issue.comment ? `；人工备注：${issue.comment}` : ''})`
              )
              .join('\n')}`
        )
        .join('\n\n')
      const finalGuidance = this.getExecutionGuidance(finalSession).content

      const summaryPrompt = `请仅根据下面的持久化证据输出简洁、可核验的最终执行总结，不要重新读取仓库，不要复述完整方案，也不要声称任务已由人工验收。

## 原始需求
${finalSession.requirement}

## 人工批准约束
${finalSession.humanApproval?.feedback || '无'}

## 最新人工执行指导
${finalGuidance || '无'}

## 最近执行与验证
${executionContext || '无'}

## 最近审查
${reviewContext || '无'}

输出四部分：实际变更、验证命令与结果、审查问题及处理、剩余风险。未运行或无法从证据确认的事项必须明确说明。`

      const summaryResult = await agentA.execute(summaryPrompt, {
        sessionId: finalSession.id,
        taskId,
        workingDirectory: finalSession.projectPath,
        readOnly: true,
        maxTurns: 2,
        timeout: 180_000,
        signal: this.getTaskSignal(taskId),
        invocation: {
          phase: 'final_summary',
          iteration,
          runId: executeRunId,
          sourceRoles: ['A', 'B', 'C', 'human']
        }
      })
      this.assertRunLeaseActive(taskId, executeRunId)

      // 保存 token 使用情况
      if (summaryResult.usage) {
        await this.sessionStore.updateTokenUsage(
          taskId,
          'A',
          summaryResult.usage.inputTokens,
          summaryResult.usage.outputTokens,
          estimateModelCostUsd(
            agentA.model,
            summaryResult.usage.inputTokens,
            summaryResult.usage.outputTokens
          )
        )
      }

      if (summaryResult.success && summaryResult.content) {
        await this.sessionStore.addMessage(taskId, 'A', 'action', summaryResult.content)
      }
    } catch (error: unknown) {
      if (this.isRunLeaseLost(taskId, executeRunId)) return
      logRuntimeError({
        eventType: 'orchestrator.summary_generation_failed',
        taskId,
        runId: executeRunId,
        phase: 'summary',
        error,
        attributes: { operation: 'summary_generation' }
      })
    }

    if (await this.finishIfStopped(taskId, 'execution:stopped')) return

    // 最终总结也是一次外部进程调用；先做廉价的持久证据预检。真正的持久证据重读
    // 与实时 Git 快照复算在 completeTaskRunForAcceptance 的 task/run 锁定事务内执行。
    if (converged) {
      const acceptanceSession = await this.sessionStore.getTask(taskId)
      const acceptanceGate = acceptanceSession
        ? evaluateAcceptanceEvidence(acceptanceSession)
        : {
            allowed: false,
            expectedSnapshotId: undefined,
            reasons: ['task disappeared before acceptance evidence validation']
          }
      if (!acceptanceGate.allowed || !acceptanceGate.expectedSnapshotId) {
        converged = false
        await this.sessionStore.addMessage(
          taskId,
          'system',
          'action',
          `🚫 最终待验收证据复核失败，任务不会进入 awaiting_acceptance：${acceptanceGate.reasons.join('；')}`
        )
      }
    }

    // 标记 run 和 task 最终状态
    // 收敛 → awaiting_acceptance（等待人工验收）；未收敛（达到最大轮次）→ failed
    if (converged) {
      const checkpointSession = await this.sessionStore.getTask(taskId)
      const checkpointGate = checkpointSession
        ? evaluateAcceptanceEvidence(checkpointSession)
        : undefined
      const accepted = Boolean(
        checkpointSession?.projectPath &&
          checkpointGate?.allowed &&
          checkpointGate.expectedSnapshotId &&
          checkpointGate.expectedExecutionVersion !== undefined &&
          (await this.sessionStore.completeTaskRunForAcceptance({
            taskId,
            runId: executeRunId,
            result: { iterations: iteration, converged },
            expectedExecutionVersion: checkpointGate.expectedExecutionVersion,
            expectedSnapshotId: checkpointGate.expectedSnapshotId,
            expectedGuidanceId: checkpointGate.expectedGuidanceId,
            captureLiveSnapshot: async lockedTask => {
              if (!lockedTask.projectPath || !lockedTask.baseCommit) return undefined
              const liveEvidence = await this.extractEvidence(
                '',
                lockedTask.projectPath,
                lockedTask.baseCommit,
                executeRunId
              )
              return liveEvidence.workspaceSnapshotId
            }
          }))
      )
      if (!accepted) {
        await this.sessionStore.addMessage(
          taskId,
          'system',
          'action',
          '🚫 最终待验收原子门禁失败：证据、人工指导或实时工作区在提交前发生变化。'
        )
        await this.sessionStore.failExecutingTaskRun(
          taskId,
          executeRunId,
          'acceptance evidence changed before atomic commit',
          { iterations: iteration, converged: false }
        )
        return
      }
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        `✅ AI 开发完成（${iteration} 轮迭代后收敛）。请进行人工最终验收：查看变更、运行测试、确认无误后点击"验收完成"，或选择回滚/提交。`
      )
    } else {
      const failed = await this.sessionStore.failExecutingTaskRun(
        taskId,
        executeRunId,
        `达到最大迭代轮次 ${maxIterations}，仍有未解决问题`,
        { iterations: iteration, converged }
      )
      if (!failed) return
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        `任务执行未收敛：完成 ${iteration}/${maxIterations} 轮迭代，但审查、验证或 reviewer 可用性门禁仍未通过。请查看执行记录并决定是否重试。`
      )
    }
    this.cleanupTask(taskId)
    this.emit('execution:completed', taskId)
  }

  /**
   * 运行项目验证命令（build/lint/test/typecheck 等）。
   * 返回每项的结果列表；没有命令时必须由任务级显式 waiver 覆盖，否则 fail-closed。
   */
  private async captureVerificationBaseline(
    projectPath: string,
    verificationProfileProjectPath: string | undefined,
    taskId: string,
    runId: string,
    baseCommit: string
  ): Promise<boolean> {
    if (!verificationProfileProjectPath) {
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        '🚫 无法确定 Verification Profile 的源仓库身份，执行已阻止。'
      )
      return false
    }
    const existing = await loadVerificationBaseline(taskId, baseCommit)
    if (existing) {
      const valid =
        existing.projectPath === projectPath &&
        existing.evidenceSha256 === computeVerificationBaselineSha256(existing)
      if (!valid) {
        await this.sessionStore.addMessage(
          taskId,
          'system',
          'action',
          '🚫 持久化 Verification 基线哈希或项目绑定无效，禁止使用受污染基线。'
        )
      }
      return valid
    }

    const initialEvidence = await this.extractEvidence('', projectPath, baseCommit, runId)
    if (!initialEvidence.workspaceSnapshotId || !initialEvidence.workspaceSnapshotManifest) {
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        '🚫 无法在 Agent 写入前生成 Verification 基线快照，执行已阻止。'
      )
      return false
    }
    const baselineRun = await this.runVerificationWithProfile(
      projectPath,
      verificationProfileProjectPath,
      taskId,
      null
    )
    const postEvidence = await this.extractEvidence('', projectPath, baseCommit, runId)
    if (
      !postEvidence.workspaceSnapshotId ||
      postEvidence.workspaceSnapshotId !== initialEvidence.workspaceSnapshotId
    ) {
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        `🚫 Verification 基线命令改写了工作区（${initialEvidence.workspaceSnapshotId} → ${postEvidence.workspaceSnapshotId || 'unknown'}）。为防止基线污染，Agent A 尚未启动；请清理现场并修复验证命令。`
      )
      return false
    }
    const results = bindBaselineVerificationResults(
      baselineRun.results,
      baselineRun.profile,
      baseCommit,
      initialEvidence.workspaceSnapshotId
    )
    const baseline = await saveVerificationBaseline({
      taskId,
      runId,
      projectPath,
      baseCommit,
      workspaceSnapshotId: initialEvidence.workspaceSnapshotId,
      profile: baselineRun.profile,
      results
    })
    await recordTaskWorkspaceArtifactUsage(taskId, initialEvidence.workspaceSnapshotManifest)
    await this.sessionStore.addMessage(
      taskId,
      'system',
      'action',
      `📏 Verification 基线已固定：profile=${baseline.profile.profileSha256}，base=${baseCommit}，snapshot=${baseline.workspaceSnapshotId}，命令=${results.length}。`
    )
    return true
  }

  private async runVerificationWithProfile(
    projectPath: string,
    verificationProfileProjectPath: string,
    taskId: string,
    verificationWaiver: TaskSession['verificationWaiver']
  ): Promise<{ profile: VerificationProfileSnapshot; results: VerificationResult[] }> {
    try {
      const profile = await resolveVerificationProfile(
        verificationProfileProjectPath,
        projectPath
      )
      if (profile.commands.length === 0) {
        return {
          profile,
          results: this.createVerificationCoverageResult(
            verificationWaiver,
            profile.source === 'stored'
              ? 'Verification Profile 已配置但命令列表为空'
              : '自动检测未发现可运行命令',
            profile.profileSha256
          )
        }
      }

      const results: VerificationResult[] = []
      for (const cmd of profile.commands) {
        if (this.isTaskStopped(taskId)) break
        results.push(
          await this.executeVerificationCommand(
            projectPath,
            taskId,
            cmd.name || cmd.command,
            cmd.command,
            cmd.required !== false,
            cmd.timeout || 120000,
            cmd.envAllowlist ?? []
          )
        )
      }
      return { profile, results }
    } catch (error: unknown) {
      const profile = buildVerificationProfileSnapshot('auto-detected', 'Invalid profile', 'error-v1', [])
      return {
        profile,
        results: [
          {
            name: 'verification profile',
            command: 'load verification profile',
            passed: false,
            output: error instanceof Error ? error.message : String(error),
            duration: 0,
            required: true,
            failureKind: 'profile_error'
          }
        ]
      }
    }
  }

  private createVerificationCoverageResult(
    waiver: TaskSession['verificationWaiver'],
    reason: string,
    profileSha256: string = waiver?.scope.profileSha256 || '0'.repeat(64)
  ): VerificationResult[] {
    if (waiver) {
      const waiverSha256 = computeVerificationWaiverSha256(waiver)
      if (!waiverSha256) {
        return [
          {
            name: 'verification waiver',
            command: 'validate explicit human waiver',
            passed: false,
            output: `${reason}；持久化验证豁免缺少有效的本机人工授权绑定。`,
            duration: 0,
            required: true,
            failureKind: 'coverage_missing'
          }
        ]
      }
      return [
        {
          name: 'verification waiver',
          command: 'explicit human waiver',
          passed: true,
          output: `${reason}。人工显式豁免：${waiver.reason}`,
          duration: 0,
          required: false,
          waived: true,
          waiverId: waiver.id,
          waiverSha256,
          waiverAuditRequestId: waiver.auditRequestId,
          profileSha256
        }
      ]
    }
    return [
      {
        name: 'verification coverage',
        command: 'configure Verification Profile or explicit waiver',
        passed: false,
        output: `${reason}；任务未提供显式验证豁免，禁止收敛。`,
        duration: 0,
        required: true,
        failureKind: 'coverage_missing'
      }
    ]
  }

  private bindVerificationSnapshot(
    results: VerificationResult[],
    workspaceSnapshotId?: string
  ): VerificationResult[] {
    return results.map(result => ({ ...result, workspaceSnapshotId }))
  }

  /**
   * 验证必须针对一份稳定快照。若第一次验证改变了受 Git 跟踪的工作区，控制面会
   * 重新取证并仅重跑一次；第二次仍改变工作区则丢弃命令结果并强制阻断。
   */
  private async verifyStableWorkspace(
    content: string,
    projectPath: string,
    verificationProfileProjectPath: string | undefined,
    taskId: string,
    runId: string,
    baseCommit: string | undefined,
    initialEvidence: WorkspaceEvidence,
    verificationWaiver: TaskSession['verificationWaiver']
  ): Promise<{
    evidence: WorkspaceEvidence
    verificationResults: VerificationResult[]
    profile: VerificationProfileSnapshot
  }> {
    if (!verificationProfileProjectPath) {
      const invalidProfile = buildVerificationProfileSnapshot(
        'auto-detected',
        'Missing source repository profile identity',
        'error-v1',
        []
      )
      return {
        evidence: initialEvidence,
        profile: invalidProfile,
        verificationResults: [
          {
            name: 'verification profile identity',
            command: 'resolve source repository profile',
            passed: false,
            output: '无法确定 Verification Profile 的源仓库身份。',
            duration: 0,
            required: true,
            failureKind: 'profile_error',
            workspaceSnapshotId: initialEvidence.workspaceSnapshotId
          }
        ]
      }
    }
    const firstRun = await this.runVerificationWithProfile(
      projectPath,
      verificationProfileProjectPath,
      taskId,
      verificationWaiver
    )
    const firstResults = firstRun.results
    const postVerificationEvidence = await this.extractEvidence(
      content,
      projectPath,
      baseCommit,
      runId
    )
    const initialSnapshot = initialEvidence.workspaceSnapshotId
    const postSnapshot = postVerificationEvidence.workspaceSnapshotId

    if (!initialSnapshot || !postSnapshot) {
      return {
        evidence: postVerificationEvidence,
        profile: firstRun.profile,
        verificationResults: this.bindVerificationSnapshot(
          [
            {
              name: 'workspace snapshot',
              command: 'capture workspace snapshot',
              passed: false,
              output: '无法生成稳定 workspaceSnapshotId，验证证据不能用于收敛。',
              duration: 0,
              required: true
            }
          ],
          postSnapshot || initialSnapshot
        )
      }
    }

    if (initialSnapshot === postSnapshot) {
      return {
        evidence: postVerificationEvidence,
        profile: firstRun.profile,
        verificationResults: this.bindVerificationSnapshot(firstResults, postSnapshot)
      }
    }

    await this.sessionStore.addMessage(
      taskId,
      'system',
      'action',
      `⚠️ Verification Profile 修改了工作区（${initialSnapshot} → ${postSnapshot}），控制面已重新取证并重跑一次验证。`
    )
    const secondRun = await this.runVerificationWithProfile(
      projectPath,
      verificationProfileProjectPath,
      taskId,
      verificationWaiver
    )
    const secondResults = secondRun.results
    const finalEvidence = await this.extractEvidence(content, projectPath, baseCommit, runId)
    const finalSnapshot = finalEvidence.workspaceSnapshotId

    if (finalSnapshot && finalSnapshot === postSnapshot) {
      return {
        evidence: finalEvidence,
        profile: secondRun.profile,
        verificationResults: this.bindVerificationSnapshot(secondResults, finalSnapshot)
      }
    }

    return {
      evidence: finalEvidence,
      profile: secondRun.profile,
      verificationResults: this.bindVerificationSnapshot(
        [
          {
            name: 'verification workspace mutation',
            command: 'verify stable workspace snapshot',
            passed: false,
            output: `验证连续修改工作区，证据快照不稳定（${initialSnapshot} → ${postSnapshot} → ${finalSnapshot || 'unknown'}）。请修复验证命令或忽略其生成物。`,
            duration: 0,
            required: true,
            failureKind: 'workspace_mutation'
          }
        ],
        finalSnapshot
      )
    }
  }

  private async executeVerificationCommand(
    projectPath: string,
    taskId: string,
    name: string,
    command: string,
    required: boolean,
    timeout: number,
    envAllowlist: readonly string[] = []
  ): Promise<VerificationResult> {
    const start = Date.now()
    try {
      const { executable, args } = parseArgvCommand(command)
      const execution =
        process.platform === 'win32' && !/\.(?:exe|com)$/i.test(executable)
          ? {
              executable: 'powershell.exe',
              args: [
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy',
                'Bypass',
                '-Command',
                '$spec = ConvertFrom-Json -InputObject $env:AI_FACTORY_VERIFICATION_ARGV; $command = [string]$spec.executable; [string[]]$commandArgs = @($spec.arguments); & $command $commandArgs; exit $LASTEXITCODE'
              ],
              envOverlay: {
                AI_FACTORY_VERIFICATION_ARGV: JSON.stringify({
                  executable,
                  arguments: args
                })
              }
            }
          : { executable, args, envOverlay: {} }
      const controller = new AbortController()
      const taskSignal = this.getTaskSignal(taskId)
      const signal = AbortSignal.any([controller.signal, taskSignal])
      this.verificationAborters.set(taskId, () => controller.abort())
      try {
        const result = await this.verificationSupervisor.run(
          execution.executable,
          execution.args,
          {
            cwd: projectPath,
            taskId,
            signal,
            totalTimeoutMs: timeout,
            noProgressTimeoutMs: Math.min(
              getRuntimeResourceLimits().verificationNoProgressTimeoutMs,
              timeout
            ),
            maxOutputBytes: getRuntimeResourceLimits().agentOutputBytes,
            allowedEnvNames: envAllowlist,
            allowedSensitiveEnvNames: [],
            envOverlay: {
              CI: process.env.CI || '1',
              ...execution.envOverlay
            }
          }
        )
        return {
          name,
          command,
          passed: true,
          output: [result.stdout, result.stderr].filter(Boolean).join('\n').trim(),
          duration: result.duration,
          required
        }
      } catch (error: unknown) {
        const supervised = error instanceof SupervisedProcessError ? error : undefined
        let reason = error instanceof Error ? error.message : String(error)
        let failureKind: VerificationFailureKind = 'process_exit'
        if (supervised?.kind === 'aborted' || this.isTaskStopped(taskId)) {
          reason = 'Verification cancelled because the task was stopped'
          failureKind = 'aborted'
        } else if (supervised?.kind === 'total_timeout') {
          reason = `Verification total timeout after ${timeout}ms`
          failureKind = 'total_timeout'
        } else if (supervised?.kind === 'no_progress_timeout') {
          reason = `Verification no-progress timeout after ${Math.min(getRuntimeResourceLimits().verificationNoProgressTimeoutMs, timeout)}ms`
          failureKind = 'no_progress_timeout'
        } else if (supervised?.kind === 'output_limit') {
          reason = `Verification output exceeded ${getRuntimeResourceLimits().agentOutputBytes} bytes`
          failureKind = 'output_limit'
        } else if (
          supervised?.kind === 'process_count_limit' ||
          supervised?.kind === 'global_process_limit' ||
          supervised?.kind === 'global_rss_limit' ||
          supervised?.kind === 'rss_monitor_error'
        ) {
          reason = `Verification blocked by process resource containment: ${supervised.message}`
          failureKind = 'resource_blocked'
        }
        return {
          name,
          command,
          passed: false,
          output: [supervised?.stdout, supervised?.stderr, reason]
            .filter(Boolean)
            .join('\n')
            .trim(),
          duration: Date.now() - start,
          required,
          failureKind
        }
      } finally {
        if (this.verificationAborters.get(taskId)) this.verificationAborters.delete(taskId)
      }
    } catch (error: unknown) {
      return {
        name,
        command,
        passed: false,
        output: error instanceof Error ? error.message : String(error),
        duration: Date.now() - start,
        required,
        failureKind: 'invalid_command'
      }
    }
  }

  /**
   * 检查收敛条件
   */
  private checkConvergence(decision: { converged: boolean }): boolean {
    return decision.converged
  }

  private canCodeReviewConverge(
    results: CodeReviewAttempt[],
    verificationBlocked: boolean
  ): boolean {
    if (verificationBlocked) return false
    const enabledReviewers = results.filter(result => result.status !== 'skipped')
    return (
      enabledReviewers.length > 0 &&
      enabledReviewers.every(result => result.status === 'success' && !result.hasIssues)
    )
  }

  private canPlanReviewConverge(reviews: PlanReviewResult[]): boolean {
    return (
      reviews.length > 0 &&
      reviews.every(review =>
        review.issues.every(issue => issue.severity !== 'critical' && issue.severity !== 'major')
      )
    )
  }

  private compactStructuredReview(review: StructuredReview): StructuredReview {
    // Role-to-role handoffs are lossless. The target role's aggregate input limit is enforced
    // by BaseAgentAdapter; individual review fields are never silently shortened here.
    return {
      issues: review.issues.map(issue => ({ ...issue })),
      suggestions: [...review.suggestions],
      overallAssessment: review.overallAssessment
    }
  }

  private getExecutionGuidance(session: Pick<TaskSession, 'messages'>): {
    latestId?: string
    content: string
  } {
    const guidance = session.messages.filter(
      message =>
        message.role === 'human' &&
        message.metadata?.action === 'execution-guidance' &&
        message.metadata?.provenance === 'local-control'
    )
    return {
      latestId: guidance.at(-1)?.id,
      content: guidance.map(message => message.content).join('\n\n')
    }
  }

  private formatAdoptedIssueForPrompt(issue: CodeIssue): string {
    const reviewerSuggestion = issue.suggestion ? `\n  审查者原始建议：${issue.suggestion}` : ''
    const humanDecision = issue.comment ? `\n  人工裁决（优先执行）：${issue.comment.trim()}` : ''
    return `- [${issue.severity}] ${issue.description}${reviewerSuggestion}${humanDecision}`
  }

  private formatVerificationEvidence(results?: VerificationResult[]): string {
    if (!results?.length) return 'FAIL | required | 未记录控制面独立验证结果，禁止收敛。'
    return results
      .map(
        result =>
          `- ${result.waived ? 'WAIVED' : result.passed ? 'PASS' : 'FAIL'} | ${result.classification || 'unclassified'} | ${result.required ? 'required' : 'optional'} | ${result.name} | ${result.duration}ms | ${result.command || '(command unavailable)'} | profile=${result.profileSha256 || 'missing'} | version=${result.profileVersion || 'missing'} | base=${result.baseCommit || 'missing'} | snapshot=${result.workspaceSnapshotId || 'missing'}`
      )
      .join('\n')
  }

  private async isCodeReviewContextCurrent(
    taskId: string,
    expectedSnapshotId: string | undefined,
    expectedGuidanceId: string | undefined
  ): Promise<boolean> {
    if (!expectedSnapshotId) return false
    const session = await this.sessionStore.getTask(taskId)
    if (!session?.projectPath) return false
    const latestVersion = session.executionVersions.at(-1)
    if (latestVersion?.workspaceSnapshotId !== expectedSnapshotId) return false
    if (this.getExecutionGuidance(session).latestId !== expectedGuidanceId) return false
    const liveEvidence = await this.extractEvidence(
      '',
      session.projectPath,
      session.baseCommit,
      latestVersion.runId
    )
    return liveEvidence.workspaceSnapshotId === expectedSnapshotId
  }

  private buildCodeReviewRetryPrompt(
    session: TaskSession,
    latestVersion: TaskSession['executionVersions'][number],
    executionReport: string,
    guidance: string
  ): string {
    return `请以只读方式审查本次任务从 base commit 到当前不可变工作区快照的真实变更。这是失败 reviewer 的单独重试；不要引用其他快照，也不要要求重新运行测试。

## 原始需求
${session.requirement}

## 人工批准约束
${session.humanApproval?.feedback || '无'}

## 最新人工执行指导
${guidance || '无'}

## 控制面独立验证结果（权威证据）
${this.formatVerificationEvidence(latestVersion.verificationResults)}

## Workspace Snapshot ID
${latestVersion.workspaceSnapshotId || '缺失'}

## 执行报告
${executionReport || latestVersion.report || '无'}

## 变更文件
${latestVersion.changedFiles || '无'}

## Diff
${latestVersion.diff || '无'}

## 审查要求
只报告本次 diff 引入或明确加重的实质问题。控制面验证为权威测试证据；不要因 reviewer 未重跑而报告“未经验证”。合并重复根因，纯偏好放 suggestions。每个 issue 的 rootCause 使用稳定短标识“文件#符号或配置项#被破坏的不变量”，不要包含严重度、行号或修复措辞。

只输出一个合法 JSON 对象，不要 Markdown 或额外文字：
${this.getStructuredReviewJsonSafetyRules()}
{"issues":[{"severity":"critical|major|minor|info","rootCause":"稳定根因标识","file":"文件路径","line":1,"description":"问题描述","suggestion":"建议"}],"suggestions":[],"overallAssessment":"整体评估"}`
  }

  private async retryFailedCodeReviewer(
    role: 'B' | 'C',
    taskId: string,
    runId: string,
    iteration: number,
    expectedSnapshotId: string | undefined,
    expectedGuidanceId: string | undefined,
    executionReport: string
  ): Promise<CodeReviewAttempt> {
    if (this.isRunLeaseLost(taskId, runId)) {
      return { role, status: 'failed', hasIssues: false, issueCount: 0 }
    }
    if (!(await this.isCodeReviewContextCurrent(taskId, expectedSnapshotId, expectedGuidanceId))) {
      return { role, status: 'stale', hasIssues: false, issueCount: 0 }
    }
    const session = await this.sessionStore.getTask(taskId)
    const latestVersion = session?.executionVersions.at(-1)
    const agent = await this.getAgentForTask(role, taskId)
    if (!session || !latestVersion || !agent) {
      return { role, status: 'failed', hasIssues: false, issueCount: 0 }
    }

    await this.sessionStore.addMessage(
      taskId,
      'system',
      'action',
      `${role} (${agent.name}) 审查失败；保持 snapshot=${expectedSnapshotId} 和既有 Verification Results，仅重试该 reviewer（不调用 A、不重跑验证）。`
    )
    try {
      const result = await agent.execute(
        this.buildCodeReviewRetryPrompt(
          session,
          latestVersion,
          executionReport,
          this.getExecutionGuidance(session).content
        ),
        {
          taskId,
          workingDirectory: session.projectPath,
          readOnly: true,
          timeout: 900_000,
          signal: this.getTaskSignal(taskId),
          invocation: {
            phase: 'code_review_retry',
            iteration,
            runId,
            sourceRoles: ['A']
          }
        }
      )
      this.assertRunLeaseActive(taskId, runId)
      if (result.usage) {
        await this.sessionStore.updateTokenUsage(
          taskId,
          role,
          result.usage.inputTokens,
          result.usage.outputTokens,
          estimateModelCostUsd(agent.model, result.usage.inputTokens, result.usage.outputTokens)
        )
      }
      if (!result.success || !result.content?.trim()) {
        throw new Error(result.error || 'Reviewer retry returned no content')
      }
      const reviewContent = result.content.trim()
      const codeReview = this.parseCodeReview(role, reviewContent)
      if (!(await this.isCodeReviewContextCurrent(taskId, expectedSnapshotId, expectedGuidanceId))) {
        return { role, status: 'stale', hasIssues: false, issueCount: 0 }
      }
      await this.sessionStore.addMessage(taskId, role, 'review', reviewContent)
      await this.sessionStore.addCodeReview(taskId, {
        ...codeReview,
        runId,
        workspaceSnapshotId: expectedSnapshotId,
        guidanceSnapshotId: expectedGuidanceId,
        version: latestVersion.version
      })
      return {
        role,
        status: 'success',
        hasIssues: codeReview.issues.length > 0,
        issueCount: codeReview.issues.length
      }
    } catch (error: unknown) {
      if (this.isRunLeaseLost(taskId, runId)) {
        return { role, status: 'failed', hasIssues: false, issueCount: 0 }
      }
      const message = error instanceof Error ? error.message : String(error)
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        `${role} reviewer-only retry 失败: ${message}`
      )
      return { role, status: 'failed', hasIssues: false, issueCount: 0 }
    }
  }

  private async reconcileReviewerRun(
    taskId: string,
    runId: string,
    snapshotId: string | undefined,
    executionVersion: number
  ): Promise<CodeIssue[]> {
    let blockingIssues: CodeIssue[] = []
    await this.sessionStore.reconcileCodeReviews(taskId, reviews => {
      const currentReviews = reviews.filter(
        review =>
          review.runId === runId &&
          review.workspaceSnapshotId === snapshotId &&
          review.version === executionVersion &&
          (review.agent === 'B' || review.agent === 'C') &&
          !review.invalidatedAt
      )
      const previousReviews = reviews.filter(review => !currentReviews.includes(review))
      const drafts: ReviewerReviewDraft[] = currentReviews.map(review => ({
        role: review.agent as 'B' | 'C',
        issues: review.issues,
        suggestions: review.suggestions,
        overallAssessment: review.overallAssessment
      }))
      const lifecycle = reconcileReviewerIssues(previousReviews, drafts, {
        runId,
        snapshotId,
        executionVersion
      })
      blockingIssues = lifecycle.blockingIssues
      return lifecycle.reviews
    })
    return blockingIssues
  }

  private async invalidateReviewerSnapshot(
    taskId: string,
    runId: string,
    snapshotId: string | undefined,
    reason: string
  ): Promise<void> {
    await this.sessionStore.reconcileCodeReviews(taskId, reviews =>
      reviews.map(review =>
        review.runId === runId &&
        review.workspaceSnapshotId === snapshotId &&
        (review.agent === 'B' || review.agent === 'C') &&
        !review.invalidatedAt
          ? { ...review, invalidatedAt: new Date(), invalidatedReason: reason }
          : review
      )
    )
  }

  private getStructuredReviewJsonSafetyRules(): string {
    return 'JSON 字符串值中如需引用文本，使用中文引号“”或正确转义的双引号，不得输出未转义的 ASCII 双引号。输出前按 JSON.parse 语义自检；不得包含 Markdown 代码围栏、前后解释或思考过程。'
  }

  private isInitialDevelopmentIteration(
    iteration: number,
    continuingExistingWork: boolean
  ): boolean {
    return iteration === 1 && !continuingExistingWork
  }

  private isContinuingExistingWork(
    retryMode: string | undefined,
    executionVersionCount: number,
    hasBaseCommit: boolean
  ) {
    return retryMode === 'current' && (executionVersionCount > 0 || hasBaseCommit)
  }

  private compactPromptEvidence(value: string, _maxChars: number): string {
    return value
  }

  private buildPlanPrompt(session: TaskSession, iteration: number): string {
    const previousPlan = session.planVersions[session.planVersions.length - 1]
    if (iteration === 1 && !previousPlan) {
      return `请为以下需求生成开发方案。

需求：
${session.requirement}

先只读检查与需求直接相关的项目约束、构建配置、现有实现、异常处理、测试和文档。使用 Glob/Grep 定位后只读取必要文件；不要遍历无关目录，不要运行构建或测试，不要修改文件。

输出契约：完整方案必须直接包含在本次最终响应中。不要调用或依赖外部计划文件，不要只返回摘要、文件路径或“见计划文件”。即使 CLI 处于 plan 模式，也必须把可供 B/C 独立审查的全部内容写在最终响应里。

请输出：
## 分析摘要
列出已核实的代码事实、约束和关键设计决策，不输出隐式思维过程。

## 完整开发方案
逐文件说明修改、测试、文档、验证命令、风险与回滚点。

内容应具体、可执行且精简，不要重复需求原文。`
    }

    const taggedReviews = previousPlan
      ? session.messages.filter(
          message =>
            message.type === 'review' && message.metadata?.planVersion === previousPlan.version
        )
      : []
    const selectedReviews =
      taggedReviews.length > 0
        ? taggedReviews
        : session.messages.filter(message => message.type === 'review')
    const reviewMessages = selectedReviews
      .map(message => {
        const parsed = this.tryParseJsonReview(message.content)
        const content = parsed
          ? JSON.stringify(this.compactStructuredReview(parsed))
          : message.content
        return `${message.role}: ${content}`
      })
      .join('\n\n')
    const decisionHistory = session.messages
      .filter(message => message.type === 'decision' && message.role === 'A')
      .map(message => message.content)
      .join('\n\n')
    const humanFeedbackHistory = session.messages
      .filter(message => message.type === 'action' && message.role === 'human')
      .map(message => message.content)
      .join('\n\n')

    return `请基于当前方案和最新审查意见输出更新后的完整开发方案。不要假设存在之前的 CLI 会话上下文。

需求：
${session.requirement}

当前方案：
${previousPlan?.content || '尚无可复用方案'}

最新审查意见：
${reviewMessages || '没有可用审查意见，请重新核对实际代码并完善方案'}

历史 A 决策（如有）：
${decisionHistory || '无'}

全部人工反馈（如有）：
${humanFeedbackHistory || '无'}

只读复核审查意见涉及的文件；不要遍历无关目录，不要运行构建或测试，不要修改文件。

输出契约：更新后的完整方案必须直接包含在本次最终响应中。不要调用或依赖外部计划文件，不要只返回摘要、文件路径或“见计划文件”。方案必须自包含，确保未访问本机用户目录的 B/C 也能完整审查。
保留上一版仍然有效的实施细节；不得用“其余同上一版”、文件清单或变更摘要替代逐文件步骤。

请输出：
1. 采纳和拒绝了哪些建议，并说明理由
2. 以“## 完整开发方案”为标题输出更新后的完整方案（逐文件修改、测试、文档、验证命令、风险与回滚点）

内容应具体、可执行且精简，不要重复当前方案中未改变的背景说明。`
  }

  /**
   * A 生成方案
   */
  private async generatePlan(
    session: TaskSession,
    agentA: AgentAdapter,
    iteration: number,
    runId: string
  ): Promise<{ analysis: string; plan: string }> {
    const prompt = this.buildPlanPrompt(session, iteration)

    const options: AgentExecuteOptions = {
      sessionId: session.id,
      taskId: session.id,
      readOnly: true,
      maxTurns: 8,
      timeout: 900_000,
      signal: this.getTaskSignal(session.id),
      invocation: {
        phase: 'plan_generation',
        iteration,
        runId,
        sourceRoles: iteration === 1 ? ['human'] : ['B', 'C', 'human']
      }
    }
    if (session.projectPath) {
      options.workingDirectory = session.projectPath
    }

    const result = await agentA.execute(prompt, options)
    this.assertRunLeaseActive(session.id, runId)
    if (!result.success) {
      throw new Error(`Agent A (${agentA.name}) 生成方案失败: ${result.error || '未返回错误详情'}`)
    }

    // 保存 token 使用情况
    if (result.usage) {
      await this.sessionStore.updateTokenUsage(
        session.id,
        'A',
        result.usage.inputTokens,
        result.usage.outputTokens,
        estimateModelCostUsd(agentA.model, result.usage.inputTokens, result.usage.outputTokens)
      )
    }

    const rawContent = result.content.trim()
    if (!rawContent) {
      throw new Error(`Agent A (${agentA.name}) 生成方案失败: 未返回有效内容`)
    }
    let content: string
    try {
      content = hydrateClaudePlanOutput(rawContent)
    } catch (error: unknown) {
      throw new Error(
        `Agent A (${agentA.name}) 生成方案失败: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      )
    }

    const previousPlans = session.planVersions.map(version => version.content)
    let completenessError = getPlanCompletenessError(content, previousPlans)
    if (completenessError) {
      const referencePlan = previousPlans.reduce(
        (longest, candidate) => (candidate.length > longest.length ? candidate : longest),
        ''
      )
      const repairPrompt = `你刚才输出的候选方案未通过完整性门禁：${completenessError}。

请把“上一版最完整方案”和“本轮修订内容”合并为一个新的、独立可执行的完整方案。不要再次探索仓库，不要省略未变化步骤，不要只给摘要或文件清单。最终响应必须直接包含逐文件修改、测试、文档、验证命令、风险和回滚点。

上一版最完整方案：
${referencePlan}

本轮修订内容：
${content}`
      const repairResult = await agentA.execute(repairPrompt, {
        ...options,
        maxTurns: 4,
        timeout: 600_000,
        invocation: {
          phase: 'plan_completion_repair',
          iteration,
          runId,
          sourceRoles: ['A']
        }
      })
      this.assertRunLeaseActive(session.id, runId)
      if (repairResult.usage) {
        await this.sessionStore.updateTokenUsage(
          session.id,
          'A',
          repairResult.usage.inputTokens,
          repairResult.usage.outputTokens,
          estimateModelCostUsd(
            agentA.model,
            repairResult.usage.inputTokens,
            repairResult.usage.outputTokens
          )
        )
      }
      if (!repairResult.success || !repairResult.content.trim()) {
        throw new Error(
          `Agent A (${agentA.name}) 方案补全失败: ${repairResult.error || '未返回有效内容'}`
        )
      }
      try {
        content = hydrateClaudePlanOutput(repairResult.content.trim())
      } catch (error: unknown) {
        throw new Error(
          `Agent A (${agentA.name}) 方案补全失败: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error }
        )
      }
      completenessError = getPlanCompletenessError(content, previousPlans)
      if (completenessError) {
        throw new Error(`Agent A (${agentA.name}) 方案补全失败: ${completenessError}`)
      }
    }

    // 分离思考过程和方案
    let analysis = ''
    let plan = content

    // 尝试查找方案标题
    const planPatterns = [
      /#{1,3}\s*(?:完整开发方案|开发方案|方案|更新后的方案|优化后的方案)/i,
      /---\s*\n\s*#{1,3}\s*(?:完整开发方案|开发方案|方案)/i
    ]

    for (const pattern of planPatterns) {
      const match = content.match(pattern)
      if (match && match.index !== undefined) {
        analysis = content.substring(0, match.index).trim()
        plan = content.substring(match.index).trim()
        break
      }
    }

    // 如果没有找到明确的分隔，将前 30% 作为思考过程
    if (!analysis && content.length > 200) {
      const splitIndex = Math.floor(content.length * 0.3)
      const newlineIndex = content.lastIndexOf('\n\n', splitIndex)
      if (newlineIndex > 100) {
        analysis = content.substring(0, newlineIndex).trim()
        plan = content.substring(newlineIndex).trim()
      }
    }

    return {
      analysis: analysis || content,
      plan: plan || content
    }
  }

  /**
   * B/C 审查方案
   */
  private async requestPlanReview(
    session: TaskSession,
    runId: string,
    iteration: number
  ): Promise<PlanReviewResult[]> {
    const currentPlan = session.planVersions[session.planVersions.length - 1]
    if (!currentPlan) throw new Error('没有可供 reviewer 审查的方案版本')

    // 并行请求 B 和 C 审查（使用任务级配置）
    const reviewPromises: Promise<PlanReviewResult | null>[] = []

    for (const role of ['B', 'C'] as const) {
      // 检查任务级配置是否禁用
      if (!(await this.isRoleEnabledForTask(role, session.id))) {
        await this.sessionStore.addMessage(
          session.id,
          'system',
          'action',
          `${role} 已被任务级配置禁用，跳过方案审查`
        )
        continue
      }

      const agent = await this.getAgentForTask(role, session.id)
      if (agent) {
        reviewPromises.push(
          this.requestPlanReviewFromAgentWithRetry(
            session,
            agent,
            currentPlan.content,
            currentPlan.version,
            runId,
            iteration
          )
        )
      } else {
        await this.sessionStore.addMessage(
          session.id,
          'system',
          'action',
          `${role} 未注册，跳过方案审查`
        )
      }
    }

    const results = await Promise.all(reviewPromises)
    if (results.length === 0) {
      throw new Error('方案审查失败：没有启用且已注册的 reviewer')
    }
    const failedCount = results.filter(result => !result).length
    if (failedCount > 0) {
      throw new Error(`方案审查失败：${failedCount}/${results.length} 个 reviewer 未返回有效结果`)
    }
    return results.filter((result): result is PlanReviewResult => Boolean(result))
  }

  private async requestPlanReviewFromAgentWithRetry(
    session: TaskSession,
    agent: AgentAdapter,
    plan: string,
    planVersion: number,
    runId: string,
    iteration: number
  ): Promise<PlanReviewResult | null> {
    const first = await this.requestReviewFromAgent(
      session,
      agent,
      plan,
      planVersion,
      runId,
      iteration
    )
    if (first) return first
    if (this.isRunLeaseLost(session.id, runId)) return null

    const freshSession = await this.sessionStore.getTask(session.id)
    const latestPlan = freshSession?.planVersions.at(-1)
    if (!freshSession || latestPlan?.version !== planVersion || latestPlan.content !== plan) {
      await this.sessionStore.addMessage(
        session.id,
        'system',
        'action',
        `${agent.role} 方案 reviewer 重试已作废：候选方案版本发生变化。`
      )
      return null
    }

    await this.sessionStore.addMessage(
      session.id,
      'system',
      'action',
      `${agent.role} 方案审查失败；保持 planVersion=${planVersion}，仅重试该 reviewer，不调用 A 重新生成方案。`
    )
    return this.requestReviewFromAgent(
      freshSession,
      agent,
      plan,
      planVersion,
      runId,
      iteration
    )
  }

  /**
   * 请求单个 Agent 审查
   */
  private async requestReviewFromAgent(
    session: TaskSession,
    agent: AgentAdapter,
    plan: string,
    planVersion: number,
    runId: string,
    iteration: number
  ): Promise<PlanReviewResult | null> {
    const taskId = session.id
    try {
      // 构建清晰的 prompt，要求结构化输出
      const prompt = [
        '请以只读方式审查以下开发方案。只报告会影响正确性、安全性、兼容性、可验证性或验收结果的具体问题；不要复述方案。',
        '',
        '## 方案内容',
        plan,
        '',
        '## 任务与代码上下文',
        `需求：${session.requirement}`,
        `项目路径：${session.projectPath || '未设置'}`,
        '请结合工作目录中的实际代码审查，不要只复述方案文本。',
        '',
        '## 审查要求',
        '请从以下角度审查：',
        '1. 技术方案是否合理',
        '2. 是否有遗漏的场景',
        '3. 是否有更好的实现方式',
        '4. 潜在的风险和问题',
        '5. 核对项目实际语言版本、依赖和测试上下文，避免给出无法编译或无法启动的示例',
        '6. required 测试或验证失败时必须修复根因，不得建议 @Disabled、跳过测试或改用人工验证绕过门禁',
        '',
        '## 输出格式',
        '只输出一个合法 JSON 对象，不要输出 Markdown、代码围栏或 JSON 之外的文字。合并重复根因，但完整保留所有互不重复的问题；description 和 suggestion 必须完整且可执行。',
        'severity 规则：critical 仅用于确定会导致编译/启动失败、安全漏洞、数据损坏或核心验收完全不可达的问题；major 用于会阻止验收或高概率回归的问题；minor 用于非阻塞的局部缺陷；纯偏好放 suggestions。',
        '',
        '{',
        '  "issues": [',
        '    {',
        '      "severity": "critical|major|minor|info",',
        '      "rootCause": "文件#符号或配置项#被破坏的不变量",',
        '      "file": "相关文件（可选）",',
        '      "description": "问题描述",',
        '      "suggestion": "修改建议（可选）"',
        '    }',
        '  ],',
        '  "suggestions": ["建议1", "建议2"],',
        '  "overallAssessment": "整体评估"',
        '}',
        '',
        '每个 issue 的 rootCause 必须是稳定短标识，格式建议为“文件#符号或配置项#被破坏的不变量”；不要包含严重度、行号或修复措辞。B/C 对同一根因应使用相同标识。',
        '如果没有发现实质问题，issues 必须为空数组。纯偏好或可选增强只放 suggestions，不要放 issues。'
      ].join('\n')

      const result = await agent.execute(prompt, {
        taskId,
        workingDirectory: session.projectPath,
        readOnly: true,
        timeout: 600_000,
        signal: this.getTaskSignal(taskId),
        invocation: {
          phase: 'plan_review',
          iteration,
          runId,
          sourceRoles: ['A']
        }
      })
      this.assertRunLeaseActive(taskId, runId)
      if (!result.success) {
        throw new Error(result.error || 'Reviewer 未返回成功结果')
      }

      // 保存 token 使用情况
      if (result.usage) {
        await this.sessionStore.updateTokenUsage(
          taskId,
          agent.role as 'B' | 'C',
          result.usage.inputTokens,
          result.usage.outputTokens,
          estimateModelCostUsd(agent.model, result.usage.inputTokens, result.usage.outputTokens)
        )
      }

      // 记录审查意见；只有通过字段校验的结构化结果才能进入方案决策。
      if (result.content && result.content.trim().length > 10) {
        let reviewContent = result.content.trim()
        let parsed = this.tryParseJsonReview(reviewContent)
        if (!parsed) {
          await this.sessionStore.addMessage(
            taskId,
            agent.role as 'B' | 'C',
            'action',
            `[结构化审查格式无效，原始输出]\n${reviewContent}`,
            { planVersion }
          )
          await this.sessionStore.addMessage(
            taskId,
            'system',
            'action',
            `${agent.name} 审查内容已返回，正在进行一次仅格式修复`
          )

          const repairPrompt = `请只修复下面审查结果的 JSON 格式和字段，不要重新审查，不要增加或删除实质问题。

严格只输出一个 JSON 对象，不要 Markdown 或额外文字。severity 只能是 critical、major、minor、info；不得增加、删除或压缩原始实质问题；缺失的可选 file/suggestion 可以省略。

目标结构：
{"issues":[{"severity":"critical|major|minor|info","rootCause":"稳定根因标识","file":"可选","description":"问题描述","suggestion":"可选"}],"suggestions":["建议"],"overallAssessment":"整体评估"}

原始输出：
${reviewContent}`
          const repaired = await agent.execute(repairPrompt, {
            taskId,
            workingDirectory: session.projectPath,
            readOnly: true,
            maxTurns: 2,
            timeout: 300_000,
            signal: this.getTaskSignal(taskId),
            invocation: {
              phase: 'plan_review_format_repair',
              iteration,
              runId,
              sourceRoles: [agent.role]
            }
          })
          this.assertRunLeaseActive(taskId, runId)
          if (repaired.usage) {
            await this.sessionStore.updateTokenUsage(
              taskId,
              agent.role as 'B' | 'C',
              repaired.usage.inputTokens,
              repaired.usage.outputTokens,
              estimateModelCostUsd(
                agent.model,
                repaired.usage.inputTokens,
                repaired.usage.outputTokens
              )
            )
          }
          if (!repaired.success || !repaired.content?.trim()) {
            throw new Error(`Reviewer format repair failed: ${repaired.error || '未返回有效内容'}`)
          }
          reviewContent = repaired.content.trim()
          parsed = this.tryParseJsonReview(reviewContent)
          if (!parsed) {
            throw new Error(
              'Reviewer output is not a valid structured plan review after one repair'
            )
          }
        }
        await this.sessionStore.addMessage(
          taskId,
          agent.role as 'B' | 'C',
          'review',
          reviewContent,
          { planVersion }
        )
        return {
          role: agent.role as 'B' | 'C',
          ...this.compactStructuredReview(parsed)
        }
      } else {
        await this.sessionStore.addMessage(
          taskId,
          'system',
          'action',
          `${agent.name} 审查完成，但未返回有效内容`
        )
        return null
      }
    } catch (error: unknown) {
      if (this.isRunLeaseLost(taskId, runId)) return null
      logRuntimeError({
        eventType: 'orchestrator.plan_review_failed',
        taskId,
        runId,
        phase: 'plan_review',
        error,
        attributes: { operation: 'plan_review', role: agent.role }
      })
      const errorMsg = error instanceof Error ? error.message : String(error)
      await this.sessionStore.addMessage(
        taskId,
        'system',
        'action',
        `${agent.name} 审查失败: ${errorMsg}`
      )
      return null
    }
  }

  /**
   * A 决策
   *
   * 返回收敛标志：
   * - converged: true 表示不需要再调整
   * - converged: false 表示还需要继续优化
   */
  private async makeDecision(
    session: TaskSession,
    currentReviews: PlanReviewResult[],
    runId: string,
    iteration: number
  ): Promise<{ converged: boolean }> {
    const agentA = await this.getAgentForTask('A', session.id)
    if (!agentA) throw new Error('Agent A 未注册或已禁用，无法完成方案决策')

    const reviews = currentReviews
      .map(review => `${review.role}: ${JSON.stringify(this.compactStructuredReview(review))}`)
      .join('\n\n')

    if (!reviews) {
      throw new Error('没有有效审查意见，拒绝将方案标记为收敛')
    }

    try {
      const currentPlan = session.planVersions[session.planVersions.length - 1]?.content || '无'
      const prompt = `根据当前方案和本轮审查意见，判断是否已经收敛。你可以采纳或拒绝建议，但必须说明依据。

当前方案：
${currentPlan}

本轮审查意见：
${reviews}

请按以下格式输出：

1. 先输出你的决策分析（采纳/拒绝建议及理由）
2. 最后输出一个 JSON 块表示是否收敛：

\`\`\`json
{
  "converged": true/false,
  "reason": "收敛原因（如果 converged=true）或需要继续优化的原因（如果 converged=false）"
}
\`\`\`

收敛判断标准：
- 如果所有审查意见都已解决，设置 converged=true
- 如果还有重要问题未解决，设置 converged=false
- 如果只是小问题或风格建议，可以设置 converged=true`

      const result = await agentA.execute(prompt, {
        sessionId: session.id,
        taskId: session.id,
        workingDirectory: session.projectPath,
        readOnly: true,
        maxTurns: 4,
        timeout: 600_000,
        signal: this.getTaskSignal(session.id),
        invocation: {
          phase: 'plan_decision',
          iteration,
          runId,
          sourceRoles: currentReviews.map(review => review.role)
        }
      })
      this.assertRunLeaseActive(session.id, runId)

      // 保存 token 使用情况
      if (result.usage) {
        await this.sessionStore.updateTokenUsage(
          session.id,
          'A',
          result.usage.inputTokens,
          result.usage.outputTokens,
          estimateModelCostUsd(agentA.model, result.usage.inputTokens, result.usage.outputTokens)
        )
      }

      if (!result.success) {
        throw new Error(`Agent A (${agentA.name}) 决策失败: ${result.error || '未返回错误详情'}`)
      }

      const content = result.content.trim()
      if (!content) {
        throw new Error(`Agent A (${agentA.name}) 决策失败: 未返回有效内容`)
      }

      // 记录决策
      await this.sessionStore.addMessage(session.id, 'A', 'decision', content)

      // 检查是否需要继续优化
      const converged = this.shouldConverge(content)

      return { converged }
    } catch (error: unknown) {
      if (this.isRunLeaseLost(session.id, runId)) throw error
      logRuntimeError({
        eventType: 'orchestrator.plan_decision_failed',
        taskId: session.id,
        runId,
        phase: 'plan_decision',
        error,
        attributes: { operation: 'plan_decision', iteration }
      })
      const errorMsg = error instanceof Error ? error.message : String(error)
      await this.sessionStore.addMessage(session.id, 'system', 'action', `决策失败: ${errorMsg}`)
      throw error
    }
  }

  /**
   * 检查是否应该收敛
   *
   * 支持两种检测方式：
   * 1. 结构化 JSON 输出（推荐）
   * 2. 关键词匹配（兼容旧格式）
   */
  private shouldConverge(decisionContent: string): boolean {
    // 方式 1：尝试解析结构化 JSON 决策
    try {
      const jsonMatch = decisionContent.match(/```json\s*([\s\S]*?)\s*```/)
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[1])
        if (typeof parsed.converged === 'boolean') {
          return parsed.converged
        }
      }
      // 尝试直接解析整个内容为 JSON
      const parsed = JSON.parse(decisionContent)
      if (typeof parsed.converged === 'boolean') {
        return parsed.converged
      }
    } catch {
      // JSON 解析失败，使用关键词匹配
    }

    // 方式 2：关键词匹配（兼容模式）
    // 只检查最后 500 个字符，避免中间提到的"不需要继续优化"触发误收敛
    const tail = decisionContent.slice(-500)

    // 收敛标志（明确表示不需要继续优化）
    const convergePatterns = [
      /不需要继续优化/,
      /无需继续优化/,
      /不需要再调整/,
      /所有问题都已解决/,
      /方案已经完善/,
      /方案已完善/,
      /方案最终版/,
      /最终方案/,
      /converged/i,
      /no further optimization needed/i,
      /no more changes needed/i,
      /all issues resolved/i,
      /方案定稿/,
      /已定稿/
    ]

    for (const pattern of convergePatterns) {
      if (pattern.test(tail)) {
        return true
      }
    }

    // 继续优化标志（明确表示需要继续）
    const continuePatterns = [
      /需要继续优化/,
      /继续优化/,
      /还需要修改/,
      /仍有问题/,
      /存在.*问题/,
      /需要改进/,
      /建议继续/,
      /not yet converged/i,
      /needs further work/i,
      /still has issues/i
    ]

    for (const pattern of continuePatterns) {
      if (pattern.test(tail)) {
        return false
      }
    }

    // 默认继续循环（保守策略）
    return false
  }

  /**
   * 清理任务相关的资源
   */
  cleanupTask(taskId: string): void {
    this.verificationAborters.get(taskId)?.()
    this.verificationAborters.delete(taskId)

    // 清除停止标志
    this.stopTasks.delete(taskId)
    this.taskAbortControllers.delete(taskId)

    // 清理 Agent 适配器中的会话 ID
    for (const [, agent] of this.agents) {
      agent.clearSession?.(taskId)
      agent.clearTaskCancellation?.(taskId)
    }

    const cachedAgents = this.taskAgents.get(taskId)
    if (cachedAgents) {
      for (const [, cached] of cachedAgents) {
        cached.agent.clearSession?.(taskId)
        cached.agent.clearTaskCancellation?.(taskId)
      }
      this.taskAgents.delete(taskId)
    }
  }
}

// 导出单例
export const orchestrator = new AgentOrchestrator()
orchestrator.bindLeaseLossEvents()
