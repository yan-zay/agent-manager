import type { ConfigurableAgentRole } from './content-limit-service.js'
import { resolve } from 'node:path'
import {
  configureGlobalProcessResourceLimits,
  globalProcessResourceGovernor
} from './process-supervisor.js'
import { logRuntimeWarning } from './observability/runtime-log.js'

const KIB = 1024
const MIB = 1024 * KIB

export interface RuntimeResourceLimits {
  requestBodyBytes: number
  localWriteRequestsPerMinute: number
  agentOutputBytes: number
  agentNoProgressTimeoutMs: number
  verificationNoProgressTimeoutMs: number
  shutdownTimeoutMs: number
  promptFileMaxAgeMs: number
  globalAgentConcurrency: number
  roleAgentConcurrency: Record<ConfigurableAgentRole, number>
  agentQueueMaxLength: number
  agentQueueMaxWaitMs: number
  taskMaxTokens: number
  taskMaxEstimatedCostUsd: number
  taskMaxWallClockMs: number
  taskMaxArtifactBytes: number
  taskMaxOutputBytes: number
  taskMaxProcessRssBytes: number
  processRssPollIntervalMs: number
  globalMaxProcessTrees: number
  globalMaxProcessCount: number
  globalMaxAggregateRssBytes: number
  processTreeMaxProcessCount: number
}

function readBoundedInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  defaultValue: number,
  minimum: number,
  maximum: number
): number {
  const raw = env[name]
  if (raw === undefined || raw.trim() === '') return defaultValue
  const value = Number(raw)
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}`
    )
  }
  return value
}

function readBoundedNumber(
  env: NodeJS.ProcessEnv,
  name: string,
  defaultValue: number,
  minimum: number,
  maximum: number
): number {
  const raw = env[name]
  if (raw === undefined || raw.trim() === '') return defaultValue
  const value = Number(raw)
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(
      `${name} must be a number between ${minimum} and ${maximum}`
    )
  }
  return value
}

export function parseRuntimeResourceLimits(
  env: NodeJS.ProcessEnv = process.env
): RuntimeResourceLimits {
  const globalAgentConcurrency = readBoundedInteger(
    env,
    'AI_FACTORY_MAX_AGENT_CONCURRENCY',
    3,
    1,
    32
  )
  const roleAgentConcurrency = Object.fromEntries(
    (['A', 'B', 'C'] as const).map((role) => [
      role,
      Math.min(
        globalAgentConcurrency,
        readBoundedInteger(
          env,
          `AI_FACTORY_MAX_AGENT_CONCURRENCY_${role}`,
          1,
          1,
          16
        )
      )
    ])
  ) as Record<ConfigurableAgentRole, number>

  return {
    // The default admits two 500k-character task fields with UTF-8/JSON overhead while avoiding
    // the previous 320 MiB process-wide parser allocation ceiling.
    requestBodyBytes: readBoundedInteger(
      env,
      'AI_FACTORY_MAX_REQUEST_BODY_BYTES',
      8 * MIB,
      64 * KIB,
      64 * MIB
    ),
    localWriteRequestsPerMinute: readBoundedInteger(
      env,
      'AI_FACTORY_MAX_WRITE_REQUESTS_PER_MINUTE',
      120,
      10,
      10_000
    ),
    agentOutputBytes: readBoundedInteger(
      env,
      'AI_FACTORY_MAX_AGENT_OUTPUT_BYTES',
      8 * MIB,
      64 * KIB,
      64 * MIB
    ),
    agentNoProgressTimeoutMs: readBoundedInteger(
      env,
      'AI_FACTORY_AGENT_NO_PROGRESS_TIMEOUT_MS',
      180_000,
      1_000,
      1_800_000
    ),
    verificationNoProgressTimeoutMs: readBoundedInteger(
      env,
      'AI_FACTORY_VERIFICATION_NO_PROGRESS_TIMEOUT_MS',
      300_000,
      1_000,
      1_800_000
    ),
    shutdownTimeoutMs: readBoundedInteger(
      env,
      'AI_FACTORY_SHUTDOWN_TIMEOUT_MS',
      15_000,
      1_000,
      60_000
    ),
    promptFileMaxAgeMs: readBoundedInteger(
      env,
      'AI_FACTORY_PROMPT_FILE_MAX_AGE_MS',
      24 * 60 * 60 * 1000,
      60_000,
      7 * 24 * 60 * 60 * 1000
    ),
    globalAgentConcurrency,
    roleAgentConcurrency,
    agentQueueMaxLength: readBoundedInteger(
      env,
      'AI_FACTORY_AGENT_QUEUE_MAX_LENGTH',
      64,
      1,
      10_000
    ),
    agentQueueMaxWaitMs: readBoundedInteger(
      env,
      'AI_FACTORY_AGENT_QUEUE_MAX_WAIT_MS',
      120_000,
      100,
      1_800_000
    ),
    taskMaxTokens: readBoundedInteger(
      env,
      'AI_FACTORY_TASK_MAX_TOKENS',
      2_000_000,
      1_000,
      1_000_000_000
    ),
    taskMaxEstimatedCostUsd: readBoundedNumber(
      env,
      'AI_FACTORY_TASK_MAX_ESTIMATED_COST_USD',
      100,
      0.01,
      1_000_000
    ),
    taskMaxWallClockMs: readBoundedInteger(
      env,
      'AI_FACTORY_TASK_MAX_WALL_CLOCK_MS',
      4 * 60 * 60 * 1000,
      1_000,
      30 * 24 * 60 * 60 * 1000
    ),
    taskMaxArtifactBytes: readBoundedInteger(
      env,
      'AI_FACTORY_TASK_MAX_ARTIFACT_BYTES',
      256 * MIB,
      MIB,
      16 * 1024 * MIB
    ),
    taskMaxOutputBytes: readBoundedInteger(
      env,
      'AI_FACTORY_TASK_MAX_OUTPUT_BYTES',
      64 * MIB,
      64 * KIB,
      16 * 1024 * MIB
    ),
    taskMaxProcessRssBytes: readBoundedInteger(
      env,
      'AI_FACTORY_TASK_MAX_PROCESS_RSS_BYTES',
      4 * 1024 * MIB,
      64 * MIB,
      64 * 1024 * MIB
    ),
    processRssPollIntervalMs: readBoundedInteger(
      env,
      'AI_FACTORY_PROCESS_RSS_POLL_INTERVAL_MS',
      1_000,
      100,
      60_000
    ),
    globalMaxProcessTrees: readBoundedInteger(
      env,
      'AI_FACTORY_MAX_PROCESS_TREES',
      4,
      1,
      256
    ),
    globalMaxProcessCount: readBoundedInteger(
      env,
      'AI_FACTORY_MAX_PROCESS_COUNT',
      128,
      1,
      4096
    ),
    globalMaxAggregateRssBytes: readBoundedInteger(
      env,
      'AI_FACTORY_MAX_AGGREGATE_RSS_BYTES',
      16 * 1024 * MIB,
      128 * MIB,
      256 * 1024 * MIB
    ),
    processTreeMaxProcessCount: readBoundedInteger(
      env,
      'AI_FACTORY_PROCESS_TREE_MAX_PROCESS_COUNT',
      32,
      1,
      1024
    )
  }
}

let runtimeResourceLimits = parseRuntimeResourceLimits()

export function getRuntimeResourceLimits(): RuntimeResourceLimits {
  return {
    ...runtimeResourceLimits,
    roleAgentConcurrency: { ...runtimeResourceLimits.roleAgentConcurrency }
  }
}

/** Tests and startup configuration can replace the snapshot before starting any invocation. */
export function setRuntimeResourceLimits(limits: RuntimeResourceLimits): void {
  const replacement = {
    ...limits,
    roleAgentConcurrency: { ...limits.roleAgentConcurrency }
  }
  const previous = runtimeResourceLimits
  agentConcurrencyGovernor.configure(replacement)
  try {
    configureGlobalProcessResourceLimits({
      maxActiveTrees: replacement.globalMaxProcessTrees,
      maxProcessCount: replacement.globalMaxProcessCount,
      maxAggregateRssBytes: replacement.globalMaxAggregateRssBytes,
      maxProcessCountPerTree: replacement.processTreeMaxProcessCount,
      pollIntervalMs: replacement.processRssPollIntervalMs
    })
  } catch (error) {
    agentConcurrencyGovernor.configure(previous)
    throw error
  }
  runtimeResourceLimits = replacement
}

export interface AgentConcurrencySnapshot {
  global: { active: number; limit: number }
  roles: Record<ConfigurableAgentRole, { active: number; limit: number }>
  projects: { active: number; limitPerProject: 1 }
  queue: AgentQueueMetrics
}

export interface AgentConcurrencyPermit {
  release(): void
}

export type AgentQueueStatus =
  'waiting' | 'admitted' | 'completed' | 'rejected' | 'cancelled' | 'timed_out'

export interface AgentQueuePersistence {
  create(input: {
    taskId: string
    role: ConfigurableAgentRole
    projectKey?: string
    status: 'waiting' | 'rejected' | 'cancelled'
    reason?: string
  }): Promise<string>
  transition(
    id: string,
    status: Exclude<AgentQueueStatus, 'waiting'>,
    waitMs: number,
    reason?: string
  ): Promise<void>
}

export interface AgentQueueAcquireOptions {
  taskId?: string
  projectPath?: string
  signal?: AbortSignal
  persistence?: AgentQueuePersistence
}

export interface AgentQueueMetrics {
  length: number
  limit: number
  maxWaitMs: number
  enqueued: number
  admitted: number
  rejected: number
  cancelled: number
  timedOut: number
  totalWaitMs: number
  maximumObservedWaitMs: number
  averageWaitMs: number
}

interface QueueWaiter {
  role: ConfigurableAgentRole
  taskId?: string
  projectKey?: string
  persistence?: AgentQueuePersistence
  persistenceId?: string
  enqueuedAt: number
  timer: NodeJS.Timeout
  signal?: AbortSignal
  onAbort?: () => void
  resolve: (permit: AgentConcurrencyPermit) => void
  reject: (error: Error) => void
}

/**
 * Bounded FIFO admission for Agent invocations. The in-memory queue owns live promises while a
 * database row (provided through AgentQueuePersistence) records every wait/admission outcome.
 * A project key has a hard concurrency of one, preserving strict project serialization.
 */
export class AgentConcurrencyGovernor {
  private globalLimit: number
  private roleLimits: Record<ConfigurableAgentRole, number>
  private globalActive = 0
  private roleActive: Record<ConfigurableAgentRole, number> = {
    A: 0,
    B: 0,
    C: 0
  }
  private projectActive = new Map<string, number>()
  private waiters: QueueWaiter[] = []
  private queueLimit: number
  private queueMaxWaitMs: number
  private counters = {
    enqueued: 0,
    admitted: 0,
    rejected: 0,
    cancelled: 0,
    timedOut: 0,
    totalWaitMs: 0,
    maximumObservedWaitMs: 0
  }

  constructor(limits: RuntimeResourceLimits = getRuntimeResourceLimits()) {
    this.globalLimit = limits.globalAgentConcurrency
    this.roleLimits = { ...limits.roleAgentConcurrency }
    this.queueLimit = limits.agentQueueMaxLength
    this.queueMaxWaitMs = limits.agentQueueMaxWaitMs
  }

  configure(limits: RuntimeResourceLimits): void {
    if (this.globalActive !== 0 || this.waiters.length !== 0) {
      throw new Error(
        'Agent concurrency limits cannot change while invocations are active'
      )
    }
    this.globalLimit = limits.globalAgentConcurrency
    this.roleLimits = { ...limits.roleAgentConcurrency }
    this.queueLimit = limits.agentQueueMaxLength
    this.queueMaxWaitMs = limits.agentQueueMaxWaitMs
  }

  private normalizeProjectKey(
    projectPath?: string,
    taskId?: string
  ): string | undefined {
    if (projectPath) {
      const normalized = resolve(projectPath).replace(/\\/g, '/')
      return process.platform === 'win32'
        ? normalized.toLowerCase()
        : normalized
    }
    return taskId ? `task:${taskId}` : undefined
  }

  hasCapacity(role: ConfigurableAgentRole, projectKey?: string): boolean {
    return (
      this.globalActive < this.globalLimit &&
      this.roleActive[role] < this.roleLimits[role] &&
      (!projectKey || (this.projectActive.get(projectKey) || 0) < 1)
    )
  }

  canAccept(role: ConfigurableAgentRole): boolean {
    return this.hasCapacity(role) || this.waiters.length < this.queueLimit
  }

  tryAcquire(role: ConfigurableAgentRole): AgentConcurrencyPermit | undefined {
    if (!this.hasCapacity(role)) return undefined
    return this.activate(role)
  }

  async acquire(
    role: ConfigurableAgentRole,
    options: AgentQueueAcquireOptions = {}
  ): Promise<AgentConcurrencyPermit> {
    const projectKey = this.normalizeProjectKey(
      options.projectPath,
      options.taskId
    )
    if (options.signal?.aborted) {
      if (options.taskId && options.persistence) {
        await options.persistence.create({
          taskId: options.taskId,
          role,
          projectKey,
          status: 'cancelled',
          reason: 'cancelled_before_enqueue'
        })
      }
      this.counters.cancelled++
      throw new AgentQueueError(
        'cancelled',
        'Agent queue admission was cancelled'
      )
    }

    if (
      !this.hasCapacity(role, projectKey) &&
      this.waiters.length >= this.queueLimit
    ) {
      if (options.taskId && options.persistence) {
        await options.persistence.create({
          taskId: options.taskId,
          role,
          projectKey,
          status: 'rejected',
          reason: 'queue_full'
        })
      }
      this.counters.rejected++
      throw new AgentQueueError(
        'queue_full',
        `Agent queue is full (${this.queueLimit})`
      )
    }

    const enqueuedAt = Date.now()
    const persistenceId =
      options.taskId && options.persistence
        ? await options.persistence.create({
            taskId: options.taskId,
            role,
            projectKey,
            status: 'waiting'
          })
        : undefined

    // Persistence is asynchronous. Re-check after it completes so an abort that arrives while the
    // waiting row is being created cannot be missed before the listener below is registered.
    if (options.signal?.aborted) {
      const waitMs = Date.now() - enqueuedAt
      this.observeWait(waitMs)
      this.counters.cancelled++
      if (persistenceId && options.persistence) {
        await options.persistence.transition(
          persistenceId,
          'cancelled',
          waitMs,
          'cancelled'
        )
      }
      throw new AgentQueueError(
        'cancelled',
        'Agent queue admission was cancelled'
      )
    }

    if (this.hasCapacity(role, projectKey) && this.waiters.length === 0) {
      const permit = this.activate(
        role,
        projectKey,
        persistenceId,
        options.persistence,
        enqueuedAt
      )
      try {
        if (persistenceId && options.persistence) {
          await options.persistence.transition(persistenceId, 'admitted', 0)
        }
      } catch (error) {
        permit.release()
        throw error
      }
      this.counters.admitted++
      return permit
    }

    this.counters.enqueued++
    return await new Promise<AgentConcurrencyPermit>(
      (resolvePromise, rejectPromise) => {
        const waiter = {} as QueueWaiter
        const settleRejected = async (
          status: 'cancelled' | 'timed_out',
          code: 'cancelled' | 'wait_timeout',
          message: string
        ) => {
          const index = this.waiters.indexOf(waiter)
          if (index < 0) return
          this.waiters.splice(index, 1)
          clearTimeout(waiter.timer)
          if (waiter.signal && waiter.onAbort) {
            waiter.signal.removeEventListener('abort', waiter.onAbort)
          }
          const waitMs = Date.now() - enqueuedAt
          this.observeWait(waitMs)
          this.counters[status === 'cancelled' ? 'cancelled' : 'timedOut']++
          try {
            if (persistenceId && options.persistence) {
              await options.persistence.transition(
                persistenceId,
                status,
                waitMs,
                code
              )
            }
            rejectPromise(new AgentQueueError(code, message))
          } catch (error) {
            rejectPromise(
              error instanceof Error ? error : new Error(String(error))
            )
          }
          void this.drain()
        }
        waiter.role = role
        waiter.taskId = options.taskId
        waiter.projectKey = projectKey
        waiter.persistence = options.persistence
        waiter.persistenceId = persistenceId
        waiter.enqueuedAt = enqueuedAt
        waiter.resolve = resolvePromise
        waiter.reject = rejectPromise
        waiter.timer = setTimeout(() => {
          void settleRejected(
            'timed_out',
            'wait_timeout',
            `Agent queue wait exceeded ${this.queueMaxWaitMs}ms`
          )
        }, this.queueMaxWaitMs)
        // A queued acquisition is live work whose returned promise must always settle. Keeping
        // this timer referenced is important on Node 22: an unreferenced timer can let the event
        // loop finish while a caller is still awaiting admission, leaving the promise pending.
        if (options.signal) {
          waiter.signal = options.signal
          waiter.onAbort = () => {
            void settleRejected(
              'cancelled',
              'cancelled',
              'Agent queue admission was cancelled'
            )
          }
          options.signal.addEventListener('abort', waiter.onAbort, {
            once: true
          })
        }
        this.waiters.push(waiter)
        void this.drain()
      }
    )
  }

  private activate(
    role: ConfigurableAgentRole,
    projectKey?: string,
    persistenceId?: string,
    persistence?: AgentQueuePersistence,
    enqueuedAt: number = Date.now()
  ): AgentConcurrencyPermit {
    const admissionWaitMs = Math.max(0, Date.now() - enqueuedAt)
    this.globalActive++
    this.roleActive[role]++
    if (projectKey)
      this.projectActive.set(
        projectKey,
        (this.projectActive.get(projectKey) || 0) + 1
      )
    let released = false
    return {
      release: () => {
        if (released) return
        released = true
        this.globalActive--
        this.roleActive[role]--
        if (projectKey) {
          const remaining = (this.projectActive.get(projectKey) || 1) - 1
          if (remaining <= 0) this.projectActive.delete(projectKey)
          else this.projectActive.set(projectKey, remaining)
        }
        if (persistenceId && persistence) {
          void persistence
            .transition(persistenceId, 'completed', admissionWaitMs)
            .catch((error) =>
              logRuntimeWarning({
                eventType: 'agent.queue_persistence_failed',
                error,
                attributes: {
                  operation: 'complete_queue_entry',
                  queueEntryId: persistenceId
                }
              })
            )
        }
        void this.drain()
      }
    }
  }

  private observeWait(waitMs: number): void {
    this.counters.totalWaitMs += Math.max(0, waitMs)
    this.counters.maximumObservedWaitMs = Math.max(
      this.counters.maximumObservedWaitMs,
      Math.max(0, waitMs)
    )
  }

  private async drain(): Promise<void> {
    for (let index = 0; index < this.waiters.length;) {
      const waiter = this.waiters[index]
      if (!this.hasCapacity(waiter.role, waiter.projectKey)) {
        index++
        continue
      }
      this.waiters.splice(index, 1)
      clearTimeout(waiter.timer)
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener('abort', waiter.onAbort)
      }
      const waitMs = Date.now() - waiter.enqueuedAt
      const permit = this.activate(
        waiter.role,
        waiter.projectKey,
        waiter.persistenceId,
        waiter.persistence,
        waiter.enqueuedAt
      )
      try {
        if (waiter.persistenceId && waiter.persistence) {
          await waiter.persistence.transition(
            waiter.persistenceId,
            'admitted',
            waitMs
          )
        }
        this.observeWait(waitMs)
        this.counters.admitted++
        waiter.resolve(permit)
      } catch (error) {
        permit.release()
        waiter.reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
  }

  snapshot(): AgentConcurrencySnapshot {
    return {
      global: { active: this.globalActive, limit: this.globalLimit },
      roles: {
        A: { active: this.roleActive.A, limit: this.roleLimits.A },
        B: { active: this.roleActive.B, limit: this.roleLimits.B },
        C: { active: this.roleActive.C, limit: this.roleLimits.C }
      },
      projects: { active: this.projectActive.size, limitPerProject: 1 },
      queue: this.queueMetrics()
    }
  }

  queueMetrics(): AgentQueueMetrics {
    const completedWaits =
      this.counters.admitted + this.counters.cancelled + this.counters.timedOut
    return {
      length: this.waiters.length,
      limit: this.queueLimit,
      maxWaitMs: this.queueMaxWaitMs,
      ...this.counters,
      averageWaitMs:
        completedWaits > 0
          ? Math.round(this.counters.totalWaitMs / completedWaits)
          : 0
    }
  }
}

export class AgentCapacityError extends Error {
  readonly statusCode = 429

  constructor(role: ConfigurableAgentRole) {
    super(`Agent ${role} capacity is currently exhausted; retry later`)
    this.name = 'AgentCapacityError'
  }
}

export class AgentQueueError extends AgentCapacityError {
  constructor(
    public readonly code: 'queue_full' | 'wait_timeout' | 'cancelled',
    message: string
  ) {
    super('A')
    this.name = 'AgentQueueError'
    this.message = message
  }
}

export const agentConcurrencyGovernor = new AgentConcurrencyGovernor(
  runtimeResourceLimits
)

configureGlobalProcessResourceLimits({
  maxActiveTrees: runtimeResourceLimits.globalMaxProcessTrees,
  maxProcessCount: runtimeResourceLimits.globalMaxProcessCount,
  maxAggregateRssBytes: runtimeResourceLimits.globalMaxAggregateRssBytes,
  maxProcessCountPerTree: runtimeResourceLimits.processTreeMaxProcessCount,
  pollIntervalMs: runtimeResourceLimits.processRssPollIntervalMs
})

export function getGlobalProcessResourceSnapshot() {
  return globalProcessResourceGovernor.snapshot()
}

export function hasAgentInvocationCapacity(
  role: ConfigurableAgentRole
): boolean {
  return agentConcurrencyGovernor.canAccept(role)
}
