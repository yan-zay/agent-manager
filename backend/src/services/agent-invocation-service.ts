import { createHash } from 'crypto'
import { execute, query } from '../db.js'
import { countCharacters } from './content-limit-service.js'
import type { AgentResult } from '../types/agent.js'
import type { AgentRole } from '../types/session.js'
import {
  getCurrentRequestId,
  sanitizeRequestId
} from '../security/request-context.js'
import {
  writeStructuredLog,
  type CorrelationIds
} from './observability/structured-logger.js'

export type AgentInvocationStatus =
  'running' | 'completed' | 'failed' | 'rejected' | 'cancelled'

export interface AgentInvocationContext {
  phase: string
  iteration?: number
  runId?: string
  requestId?: string
  sourceRoles?: AgentRole[]
}

interface BeginInvocationInput {
  taskId?: string
  role: 'A' | 'B' | 'C'
  provider: string
  model?: string
  reasoningEffort?: string
  serviceTier?: string
  prompt: string
  readOnly: boolean
  context?: AgentInvocationContext
}

interface InvocationRow {
  id: string | number
  task_id: string | number
  run_id: string | number | null
  request_id: string | null
  agent_role: 'A' | 'B' | 'C'
  source_roles: string | AgentRole[]
  phase: string
  iteration: string | number
  provider: string
  model: string | null
  reasoning_effort: string | null
  service_tier: string | null
  read_only: boolean | number
  status: AgentInvocationStatus
  input_chars: string | number
  input_bytes: string | number
  output_chars: string | number
  output_bytes: string | number
  raw_output_bytes: string | number
  peak_process_rss_bytes: string | number
  input_tokens: string | number
  output_tokens: string | number
  estimated_cost_usd: string | number
  duration_ms: string | number
  prompt_sha256: string
  error_message: string | null
  started_at: string | Date
  completed_at: string | Date | null
}

export interface TaskMonitoringRunRow {
  id: string | number
  run_type: 'plan' | 'execute'
  status: string
  result: string | Record<string, unknown> | null
  started_at: string | Date
  completed_at: string | Date | null
}

export interface AgentInvocationRecord {
  id: string
  taskId: string
  runId?: string
  requestId?: string
  agentRole: 'A' | 'B' | 'C'
  sourceRoles: AgentRole[]
  phase: string
  iteration: number
  provider: string
  model?: string
  reasoningEffort?: string
  serviceTier?: string
  readOnly: boolean
  status: AgentInvocationStatus
  inputChars: number
  inputBytes: number
  outputChars: number
  outputBytes: number
  rawOutputBytes: number
  peakProcessRssBytes: number
  inputTokens: number
  outputTokens: number
  estimatedCost: number
  duration: number
  promptSha256: string
  errorMessage?: string
  startedAt: Date
  completedAt?: Date
}

export interface TaskMonitoringResult {
  summary: {
    planIterations: number
    executionIterations: number
    totalIterations: number
    totalInvocations: number
    completedInvocations: number
    failedInvocations: number
    inputChars: number
    outputChars: number
    inputBytes: number
    outputBytes: number
    inputTokens: number
    outputTokens: number
    estimatedCost: number
    duration: number
  }
  roles: Array<{
    role: 'A' | 'B' | 'C'
    invocations: number
    failures: number
    inputChars: number
    outputChars: number
    inputTokens: number
    outputTokens: number
    estimatedCost: number
    duration: number
  }>
  rounds: Array<{
    runId?: string
    runType: 'plan' | 'execute' | 'other'
    runStatus?: string
    iteration: number
    invocations: AgentInvocationRecord[]
  }>
  invocations: AgentInvocationRecord[]
}

function parseJson<T>(value: string | T | null, fallback: T): T {
  if (value === null) return fallback
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function toNumber(value: string | number | null | undefined): number {
  const parsed = Number(value || 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function toInvocation(row: InvocationRow): AgentInvocationRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    ...(row.run_id !== null ? { runId: String(row.run_id) } : {}),
    ...(row.request_id ? { requestId: row.request_id } : {}),
    agentRole: row.agent_role,
    sourceRoles: parseJson<AgentRole[]>(row.source_roles, []),
    phase: row.phase,
    iteration: toNumber(row.iteration),
    provider: row.provider,
    ...(row.model ? { model: row.model } : {}),
    ...(row.reasoning_effort ? { reasoningEffort: row.reasoning_effort } : {}),
    ...(row.service_tier ? { serviceTier: row.service_tier } : {}),
    readOnly: Boolean(row.read_only),
    status: row.status,
    inputChars: toNumber(row.input_chars),
    inputBytes: toNumber(row.input_bytes),
    outputChars: toNumber(row.output_chars),
    outputBytes: toNumber(row.output_bytes),
    rawOutputBytes: toNumber(row.raw_output_bytes),
    peakProcessRssBytes: toNumber(row.peak_process_rss_bytes),
    inputTokens: toNumber(row.input_tokens),
    outputTokens: toNumber(row.output_tokens),
    estimatedCost: toNumber(row.estimated_cost_usd),
    duration: toNumber(row.duration_ms),
    promptSha256: row.prompt_sha256,
    ...(row.error_message ? { errorMessage: row.error_message } : {}),
    startedAt: new Date(row.started_at),
    ...(row.completed_at ? { completedAt: new Date(row.completed_at) } : {})
  }
}

const KNOWN_OPERATIONAL_ERROR_CODES = new Set([
  'ABORT_ERR',
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'GLOBAL_PROCESS_LIMIT',
  'GLOBAL_RSS_LIMIT',
  'NO_PROGRESS_TIMEOUT',
  'OUTPUT_LIMIT',
  'PROCESS_CONTAINMENT_FAILURE',
  'PROCESS_COUNT_LIMIT',
  'RSS_LIMIT',
  'RSS_MONITOR_ERROR',
  'TASK_BUDGET_EXCEEDED',
  'TOTAL_TIMEOUT'
])

function safeErrorCode(value: string | undefined): string | undefined {
  const candidate = value?.match(/^([A-Z][A-Z0-9_]{2,95})\b/)?.[1]
  return candidate && KNOWN_OPERATIONAL_ERROR_CODES.has(candidate)
    ? candidate
    : undefined
}

function safeErrorReference(value: string | undefined): string | null {
  if (!value) return null
  const code = safeErrorCode(value) ?? 'UNCLASSIFIED_ERROR'
  return `${code} sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`
}

export const invocationMonitoringInternals = {
  safeErrorCode,
  safeErrorReference
}

const liveInvocationCorrelations = new Map<
  string,
  CorrelationIds & { provider: string; model?: string; phase: string }
>()

/** Monitoring is best-effort: telemetry storage must never turn a valid Agent call into a failure. */
export async function beginAgentInvocation(
  input: BeginInvocationInput
): Promise<string | undefined> {
  if (!input.taskId) return undefined
  const requestId = sanitizeRequestId(
    input.context?.requestId ?? getCurrentRequestId()
  )
  try {
    const result = await execute(
      `INSERT INTO agent_invocations
       (task_id, run_id, request_id, agent_role, source_roles, phase, iteration, provider, model,
        reasoning_effort, service_tier, read_only, input_chars, input_bytes, prompt_sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.taskId,
        input.context?.runId || null,
        requestId || null,
        input.role,
        JSON.stringify(input.context?.sourceRoles || []),
        input.context?.phase || 'unspecified',
        input.context?.iteration || 0,
        input.provider,
        input.model || null,
        input.reasoningEffort || null,
        input.serviceTier || null,
        input.readOnly,
        countCharacters(input.prompt),
        Buffer.byteLength(input.prompt, 'utf8'),
        createHash('sha256').update(input.prompt).digest('hex')
      ]
    )
    const invocationId = String(result.insertId)
    const correlation = {
      ...(requestId ? { requestId } : {}),
      taskId: input.taskId,
      ...(input.context?.runId ? { runId: input.context.runId } : {}),
      invocationId,
      provider: input.provider,
      ...(input.model ? { model: input.model } : {}),
      phase: input.context?.phase || 'unspecified'
    }
    liveInvocationCorrelations.set(invocationId, correlation)
    writeStructuredLog({
      eventType: 'agent.invocation_started',
      ...correlation,
      outcome: 'running',
      attributes: { role: input.role, readOnly: input.readOnly }
    })
    return invocationId
  } catch (error: unknown) {
    writeStructuredLog({
      level: 'warn',
      eventType: 'agent.invocation_monitor_start_failed',
      requestId,
      taskId: input.taskId,
      runId: input.context?.runId,
      provider: input.provider,
      model: input.model,
      phase: input.context?.phase,
      error
    })
    return undefined
  }
}

export async function finishAgentInvocation(
  invocationId: string | undefined,
  result: AgentResult,
  status?: AgentInvocationStatus,
  model?: string
): Promise<void> {
  if (!invocationId) return
  const correlation = liveInvocationCorrelations.get(invocationId)
  try {
    await execute(
      `UPDATE agent_invocations
       SET status = ?, output_chars = ?, output_bytes = ?, input_tokens = ?, output_tokens = ?,
           raw_output_bytes = ?, peak_process_rss_bytes = ?, estimated_cost_usd = ?,
           duration_ms = ?, error_message = ?, completed_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND status = 'running'`,
      [
        status || (result.success ? 'completed' : 'failed'),
        countCharacters(result.content || ''),
        Buffer.byteLength(result.content || '', 'utf8'),
        result.usage?.inputTokens || 0,
        result.usage?.outputTokens || 0,
        result.resourceUsage?.observedOutputBytes ||
          Buffer.byteLength(result.content || '', 'utf8'),
        result.resourceUsage?.peakProcessRssBytes || 0,
        estimateModelCostUsd(
          model,
          result.usage?.inputTokens || 0,
          result.usage?.outputTokens || 0
        ),
        Math.max(0, result.duration || 0),
        safeErrorReference(result.error),
        invocationId
      ]
    )
    const resolvedStatus = status || (result.success ? 'completed' : 'failed')
    writeStructuredLog({
      level: resolvedStatus === 'completed' ? 'info' : 'warn',
      eventType: 'agent.invocation_completed',
      ...correlation,
      invocationId,
      model: correlation?.model ?? model,
      outcome: resolvedStatus,
      durationMs: result.duration,
      error: result.error,
      errorCode: safeErrorCode(result.error),
      attributes: {
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0
      }
    })
  } catch (error: unknown) {
    writeStructuredLog({
      level: 'warn',
      eventType: 'agent.invocation_monitor_finish_failed',
      ...correlation,
      invocationId,
      error
    })
  } finally {
    liveInvocationCorrelations.delete(invocationId)
  }
}

const MODEL_PRICING_USD_PER_MILLION: Readonly<
  Record<string, { input: number; output: number }>
> = {
  'gpt-5.6-sol': { input: 5, output: 30 },
  'gpt-5.6-terra': { input: 2, output: 12 }
}

export function hasModelPricing(model: string | undefined): boolean {
  return Boolean(model && MODEL_PRICING_USD_PER_MILLION[model.toLowerCase()])
}

export async function createAgentQueueEntry(input: {
  taskId: string
  role: 'A' | 'B' | 'C'
  projectKey?: string
  status: 'waiting' | 'rejected' | 'cancelled'
  reason?: string
}): Promise<string> {
  const result = await execute(
    `INSERT INTO agent_invocation_queue
       (task_id, agent_role, project_key_sha256, status, reason)
     VALUES (?, ?, ?, ?, ?)`,
    [
      input.taskId,
      input.role,
      input.projectKey
        ? createHash('sha256').update(input.projectKey, 'utf8').digest('hex')
        : null,
      input.status,
      input.reason || null
    ]
  )
  return String(result.insertId)
}

export async function transitionAgentQueueEntry(
  id: string,
  status: 'admitted' | 'completed' | 'rejected' | 'cancelled' | 'timed_out',
  waitMs: number,
  reason?: string
): Promise<void> {
  const admitted = status === 'admitted'
  const completed = [
    'completed',
    'rejected',
    'cancelled',
    'timed_out'
  ].includes(status)
  await execute(
    `UPDATE agent_invocation_queue
     SET status = ?, wait_ms = ?, reason = COALESCE(?, reason),
         admitted_at = CASE WHEN ? THEN UTC_TIMESTAMP(3) ELSE admitted_at END,
         completed_at = CASE WHEN ? THEN UTC_TIMESTAMP(3) ELSE completed_at END
     WHERE id = ?`,
    [
      status,
      Math.max(0, Math.round(waitMs)),
      reason || null,
      admitted,
      completed,
      id
    ]
  )
}

export async function recoverStaleAgentQueueEntries(): Promise<number> {
  const result = await execute(
    `UPDATE agent_invocation_queue
     SET status = 'cancelled', reason = 'manager_restart',
         wait_ms = TIMESTAMPDIFF(MICROSECOND, enqueued_at, UTC_TIMESTAMP(3)) DIV 1000,
         completed_at = UTC_TIMESTAMP(3)
     WHERE status IN ('waiting', 'admitted')`
  )
  return result.affectedRows
}

export async function listTaskAgentQueueEntries(
  taskId: string
): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT id, task_id, agent_role, project_key_sha256, status, wait_ms, reason,
            enqueued_at, admitted_at, completed_at
     FROM agent_invocation_queue WHERE task_id = ? ORDER BY id ASC`,
    [taskId]
  )
}

export async function getPersistentAgentQueueMetrics(): Promise<{
  total: number
  waiting: number
  admitted: number
  completed: number
  rejected: number
  cancelled: number
  timedOut: number
  averageWaitMs: number
  maximumWaitMs: number
}> {
  const row = await query<{
    total: string | number
    waiting: string | number
    admitted: string | number
    completed: string | number
    rejected: string | number
    cancelled: string | number
    timed_out: string | number
    average_wait_ms: string | number
    maximum_wait_ms: string | number
  }>(
    `SELECT COUNT(*) AS total,
       COALESCE(SUM(status = 'waiting'), 0) AS waiting,
       COALESCE(SUM(status = 'admitted'), 0) AS admitted,
       COALESCE(SUM(status = 'completed'), 0) AS completed,
       COALESCE(SUM(status = 'rejected'), 0) AS rejected,
       COALESCE(SUM(status = 'cancelled'), 0) AS cancelled,
       COALESCE(SUM(status = 'timed_out'), 0) AS timed_out,
       COALESCE(AVG(wait_ms), 0) AS average_wait_ms,
       COALESCE(MAX(wait_ms), 0) AS maximum_wait_ms
     FROM agent_invocation_queue`
  )
  const value = row[0]
  return {
    total: toNumber(value?.total),
    waiting: toNumber(value?.waiting),
    admitted: toNumber(value?.admitted),
    completed: toNumber(value?.completed),
    rejected: toNumber(value?.rejected),
    cancelled: toNumber(value?.cancelled),
    timedOut: toNumber(value?.timed_out),
    averageWaitMs: Math.round(toNumber(value?.average_wait_ms)),
    maximumWaitMs: toNumber(value?.maximum_wait_ms)
  }
}

/** Pricing snapshot dated 2026-08-12. Unknown/custom models deliberately return zero. */
export function estimateModelCostUsd(
  model: string | undefined,
  inputTokens: number,
  outputTokens: number
): number {
  const price = model
    ? MODEL_PRICING_USD_PER_MILLION[model.toLowerCase()]
    : undefined
  if (!price) return 0
  return (
    (Math.max(0, inputTokens) * price.input +
      Math.max(0, outputTokens) * price.output) /
    1_000_000
  )
}

export function aggregateTaskMonitoring(
  invocations: AgentInvocationRecord[],
  runs: TaskMonitoringRunRow[]
): TaskMonitoringResult {
  const runById = new Map(runs.map((run) => [String(run.id), run]))
  const maxIterationByRun = new Map<string, number>()
  for (const invocation of invocations) {
    if (!invocation.runId) continue
    maxIterationByRun.set(
      invocation.runId,
      Math.max(
        maxIterationByRun.get(invocation.runId) || 0,
        invocation.iteration
      )
    )
  }

  let planIterations = 0
  let executionIterations = 0
  for (const run of runs) {
    const result = parseJson<Record<string, unknown>>(run.result, {})
    const iterations = Math.max(
      toNumber(result.iterations as string | number | undefined),
      maxIterationByRun.get(String(run.id)) || 0
    )
    if (run.run_type === 'plan') planIterations += iterations
    if (run.run_type === 'execute') executionIterations += iterations
  }

  const roleMap = new Map(
    (['A', 'B', 'C'] as const).map((role) => [
      role,
      {
        role,
        invocations: 0,
        failures: 0,
        inputChars: 0,
        outputChars: 0,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCost: 0,
        duration: 0
      }
    ])
  )

  const roundMap = new Map<string, TaskMonitoringResult['rounds'][number]>()
  for (const invocation of invocations) {
    const role = roleMap.get(invocation.agentRole)
    if (!role) continue
    role.invocations++
    if (!['completed', 'running'].includes(invocation.status)) role.failures++
    role.inputChars += invocation.inputChars
    role.outputChars += invocation.outputChars
    role.inputTokens += invocation.inputTokens
    role.outputTokens += invocation.outputTokens
    role.estimatedCost += invocation.estimatedCost
    role.duration += invocation.duration

    const roundKey = `${invocation.runId || 'other'}:${invocation.iteration}`
    let round = roundMap.get(roundKey)
    if (!round) {
      const run = invocation.runId ? runById.get(invocation.runId) : undefined
      round = {
        ...(invocation.runId ? { runId: invocation.runId } : {}),
        runType: run?.run_type || 'other',
        ...(run ? { runStatus: run.status } : {}),
        iteration: invocation.iteration,
        invocations: []
      }
      roundMap.set(roundKey, round)
    }
    round.invocations.push(invocation)
  }

  const totals = [...roleMap.values()].reduce(
    (summary, role) => ({
      inputChars: summary.inputChars + role.inputChars,
      outputChars: summary.outputChars + role.outputChars,
      inputTokens: summary.inputTokens + role.inputTokens,
      outputTokens: summary.outputTokens + role.outputTokens,
      estimatedCost: summary.estimatedCost + role.estimatedCost,
      duration: summary.duration + role.duration
    }),
    {
      inputChars: 0,
      outputChars: 0,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCost: 0,
      duration: 0
    }
  )

  return {
    summary: {
      planIterations,
      executionIterations,
      totalIterations: planIterations + executionIterations,
      totalInvocations: invocations.length,
      completedInvocations: invocations.filter(
        (item) => item.status === 'completed'
      ).length,
      failedInvocations: invocations.filter(
        (item) => !['completed', 'running'].includes(item.status)
      ).length,
      ...totals,
      inputBytes: invocations.reduce((sum, item) => sum + item.inputBytes, 0),
      outputBytes: invocations.reduce((sum, item) => sum + item.outputBytes, 0)
    },
    roles: [...roleMap.values()],
    rounds: [...roundMap.values()],
    invocations
  }
}

export async function getTaskMonitoring(
  taskId: string
): Promise<TaskMonitoringResult> {
  const [invocationRows, runRows] = await Promise.all([
    query<InvocationRow>(
      'SELECT * FROM agent_invocations WHERE task_id = ? ORDER BY started_at ASC, id ASC',
      [taskId]
    ),
    query<TaskMonitoringRunRow>(
      'SELECT * FROM task_runs WHERE task_id = ? ORDER BY started_at ASC, id ASC',
      [taskId]
    )
  ])
  return aggregateTaskMonitoring(invocationRows.map(toInvocation), runRows)
}
