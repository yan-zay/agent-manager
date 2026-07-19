import { createHash } from 'crypto'
import { execute, query } from '../db.js'
import { countCharacters } from './content-limit-service.js'
import type { AgentResult } from '../types/agent.js'
import type { AgentRole } from '../types/session.js'

export type AgentInvocationStatus = 'running' | 'completed' | 'failed' | 'rejected' | 'cancelled'

export interface AgentInvocationContext {
  phase: string
  iteration?: number
  runId?: string
  sourceRoles?: AgentRole[]
}

interface BeginInvocationInput {
  taskId?: string
  role: 'A' | 'B' | 'C'
  provider: string
  model?: string
  prompt: string
  readOnly: boolean
  context?: AgentInvocationContext
}

interface InvocationRow {
  id: string | number
  task_id: string | number
  run_id: string | number | null
  agent_role: 'A' | 'B' | 'C'
  source_roles: string | AgentRole[]
  phase: string
  iteration: string | number
  provider: string
  model: string | null
  read_only: boolean | number
  status: AgentInvocationStatus
  input_chars: string | number
  input_bytes: string | number
  output_chars: string | number
  output_bytes: string | number
  input_tokens: string | number
  output_tokens: string | number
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
  agentRole: 'A' | 'B' | 'C'
  sourceRoles: AgentRole[]
  phase: string
  iteration: number
  provider: string
  model?: string
  readOnly: boolean
  status: AgentInvocationStatus
  inputChars: number
  inputBytes: number
  outputChars: number
  outputBytes: number
  inputTokens: number
  outputTokens: number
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
    agentRole: row.agent_role,
    sourceRoles: parseJson<AgentRole[]>(row.source_roles, []),
    phase: row.phase,
    iteration: toNumber(row.iteration),
    provider: row.provider,
    ...(row.model ? { model: row.model } : {}),
    readOnly: Boolean(row.read_only),
    status: row.status,
    inputChars: toNumber(row.input_chars),
    inputBytes: toNumber(row.input_bytes),
    outputChars: toNumber(row.output_chars),
    outputBytes: toNumber(row.output_bytes),
    inputTokens: toNumber(row.input_tokens),
    outputTokens: toNumber(row.output_tokens),
    duration: toNumber(row.duration_ms),
    promptSha256: row.prompt_sha256,
    ...(row.error_message ? { errorMessage: row.error_message } : {}),
    startedAt: new Date(row.started_at),
    ...(row.completed_at ? { completedAt: new Date(row.completed_at) } : {}),
  }
}

/** Monitoring is best-effort: telemetry storage must never turn a valid Agent call into a failure. */
export async function beginAgentInvocation(
  input: BeginInvocationInput
): Promise<string | undefined> {
  if (!input.taskId) return undefined
  try {
    const result = await execute(
      `INSERT INTO agent_invocations
       (task_id, run_id, agent_role, source_roles, phase, iteration, provider, model,
        read_only, input_chars, input_bytes, prompt_sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.taskId,
        input.context?.runId || null,
        input.role,
        JSON.stringify(input.context?.sourceRoles || []),
        input.context?.phase || 'unspecified',
        input.context?.iteration || 0,
        input.provider,
        input.model || null,
        input.readOnly,
        countCharacters(input.prompt),
        Buffer.byteLength(input.prompt, 'utf8'),
        createHash('sha256').update(input.prompt).digest('hex'),
      ]
    )
    return String(result.insertId)
  } catch (error: unknown) {
    console.warn(
      `[InvocationMonitor] Failed to start invocation: ${error instanceof Error ? error.message : String(error)}`
    )
    return undefined
  }
}

export async function finishAgentInvocation(
  invocationId: string | undefined,
  result: AgentResult,
  status?: AgentInvocationStatus
): Promise<void> {
  if (!invocationId) return
  try {
    await execute(
      `UPDATE agent_invocations
       SET status = ?, output_chars = ?, output_bytes = ?, input_tokens = ?, output_tokens = ?,
           duration_ms = ?, error_message = ?, completed_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND status = 'running'`,
      [
        status || (result.success ? 'completed' : 'failed'),
        countCharacters(result.content || ''),
        Buffer.byteLength(result.content || '', 'utf8'),
        result.usage?.inputTokens || 0,
        result.usage?.outputTokens || 0,
        Math.max(0, result.duration || 0),
        result.error || null,
        invocationId,
      ]
    )
  } catch (error: unknown) {
    console.warn(
      `[InvocationMonitor] Failed to finish invocation ${invocationId}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

export function aggregateTaskMonitoring(
  invocations: AgentInvocationRecord[],
  runs: TaskMonitoringRunRow[]
): TaskMonitoringResult {
  const runById = new Map(runs.map(run => [String(run.id), run]))
  const maxIterationByRun = new Map<string, number>()
  for (const invocation of invocations) {
    if (!invocation.runId) continue
    maxIterationByRun.set(
      invocation.runId,
      Math.max(maxIterationByRun.get(invocation.runId) || 0, invocation.iteration)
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
    (['A', 'B', 'C'] as const).map(role => [
      role,
      {
        role,
        invocations: 0,
        failures: 0,
        inputChars: 0,
        outputChars: 0,
        inputTokens: 0,
        outputTokens: 0,
        duration: 0,
      },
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
        invocations: [],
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
      duration: summary.duration + role.duration,
    }),
    { inputChars: 0, outputChars: 0, inputTokens: 0, outputTokens: 0, duration: 0 }
  )

  return {
    summary: {
      planIterations,
      executionIterations,
      totalIterations: planIterations + executionIterations,
      totalInvocations: invocations.length,
      completedInvocations: invocations.filter(item => item.status === 'completed').length,
      failedInvocations: invocations.filter(item => !['completed', 'running'].includes(item.status))
        .length,
      ...totals,
      inputBytes: invocations.reduce((sum, item) => sum + item.inputBytes, 0),
      outputBytes: invocations.reduce((sum, item) => sum + item.outputBytes, 0),
    },
    roles: [...roleMap.values()],
    rounds: [...roundMap.values()],
    invocations,
  }
}

export async function getTaskMonitoring(taskId: string): Promise<TaskMonitoringResult> {
  const [invocationRows, runRows] = await Promise.all([
    query<InvocationRow>(
      'SELECT * FROM agent_invocations WHERE task_id = ? ORDER BY started_at ASC, id ASC',
      [taskId]
    ),
    query<TaskMonitoringRunRow>(
      'SELECT * FROM task_runs WHERE task_id = ? ORDER BY started_at ASC, id ASC',
      [taskId]
    ),
  ])
  return aggregateTaskMonitoring(invocationRows.map(toInvocation), runRows)
}
