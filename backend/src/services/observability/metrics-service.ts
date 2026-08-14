import { query, queryOne } from '../../db.js'
import { HttpError } from '../../utils/http.js'
import { getPersistentAgentQueueMetrics } from '../agent-invocation-service.js'
import {
  agentConcurrencyGovernor,
  getGlobalProcessResourceSnapshot
} from '../resource-governor.js'

export type MetricsDimension = 'task' | 'model' | 'provider' | 'phase'

interface AggregateRow {
  dimension_value: string | number | null
  total: string | number
  successful: string | number
  failed: string | number
  estimated_cost_usd: string | number
  input_tokens: string | number
  output_tokens: string | number
  average_duration_ms: string | number
}

export interface InvocationMetricGroup {
  value: string
  total: number
  successful: number
  failed: number
  successRate: number
  estimatedCostUsd: number
  inputTokens: number
  outputTokens: number
  averageDurationMs: number
}

export interface ObservabilityMetrics {
  generatedAt: string
  windowMinutes: number
  from: string
  invocations: {
    total: number
    successful: number
    failed: number
    successRate: number
    estimatedCostUsd: number
    byTask: InvocationMetricGroup[]
    byModel: InvocationMetricGroup[]
    byProvider: InvocationMetricGroup[]
    byPhase: InvocationMetricGroup[]
  }
  queue: Awaited<ReturnType<typeof getPersistentAgentQueueMetrics>> & {
    live: ReturnType<typeof agentConcurrencyGovernor.snapshot>['queue']
  }
  recovery: { successful: number; failed: number }
  budgets: { blocked: number; affectedTasks: number }
  containment: { failures: number; affectedTasks: number }
  resources: {
    liveConcurrency: ReturnType<typeof agentConcurrencyGovernor.snapshot>
    processes: ReturnType<typeof getGlobalProcessResourceSnapshot>
    taskBudgets: {
      tasks: number
      tokensUsed: number
      estimatedCostUsdUsed: number
      artifactBytesUsed: number
      outputBytesUsed: number
      peakProcessRssBytes: number
    }
  }
  faultTraceability: { total: number; withTaskId: number; percentage: number }
}

const DIMENSION_SQL: Record<MetricsDimension, string> = {
  task: 'CAST(task_id AS CHAR)',
  model: "COALESCE(NULLIF(model, ''), 'unknown')",
  provider: "COALESCE(NULLIF(provider, ''), 'unknown')",
  phase: "COALESCE(NULLIF(phase, ''), 'unspecified')"
}

function number(value: string | number | null | undefined): number {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function percentage(successful: number, total: number): number {
  return total === 0 ? 100 : Math.round((successful / total) * 10_000) / 100
}

export function mapInvocationMetricRows(
  rows: AggregateRow[]
): InvocationMetricGroup[] {
  return rows.map((row) => {
    const total = number(row.total)
    const successful = number(row.successful)
    return {
      value: String(row.dimension_value ?? 'unknown'),
      total,
      successful,
      failed: number(row.failed),
      successRate: percentage(successful, total),
      estimatedCostUsd: number(row.estimated_cost_usd),
      inputTokens: number(row.input_tokens),
      outputTokens: number(row.output_tokens),
      averageDurationMs: Math.round(number(row.average_duration_ms))
    }
  })
}

export function calculateFaultTraceability(total: number, withTaskId: number) {
  const boundedTotal = Math.max(0, Math.round(total))
  const boundedTraced = Math.min(
    boundedTotal,
    Math.max(0, Math.round(withTaskId))
  )
  return {
    total: boundedTotal,
    withTaskId: boundedTraced,
    percentage: percentage(boundedTraced, boundedTotal)
  }
}

async function invocationGroups(
  dimension: MetricsDimension,
  from: Date
): Promise<InvocationMetricGroup[]> {
  const expression = DIMENSION_SQL[dimension]
  const rows = await query<AggregateRow>(
    `SELECT ${expression} AS dimension_value,
            COUNT(*) AS total,
            COALESCE(SUM(status = 'completed'), 0) AS successful,
            COALESCE(SUM(status IN ('failed', 'rejected', 'cancelled')), 0) AS failed,
            COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(AVG(duration_ms), 0) AS average_duration_ms
       FROM agent_invocations
      WHERE started_at >= ? AND status <> 'running'
      GROUP BY ${expression}
      ORDER BY estimated_cost_usd DESC, total DESC, dimension_value ASC`,
    [from]
  )
  return mapInvocationMetricRows(rows)
}

export function parseMetricsWindowMinutes(value: unknown): number {
  const parsed = value === undefined ? 24 * 60 : Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 30 * 24 * 60) {
    throw new HttpError(
      400,
      'windowMinutes must be an integer between 1 and 43200'
    )
  }
  return parsed
}

export async function getObservabilityMetrics(
  windowMinutes = 24 * 60,
  now = new Date()
): Promise<ObservabilityMetrics> {
  const from = new Date(now.getTime() - windowMinutes * 60_000)
  const [
    byTask,
    byModel,
    byProvider,
    byPhase,
    persistentQueue,
    recovery,
    budgets,
    containment,
    taskBudgets,
    faults
  ] = await Promise.all([
    invocationGroups('task', from),
    invocationGroups('model', from),
    invocationGroups('provider', from),
    invocationGroups('phase', from),
    getPersistentAgentQueueMetrics(),
    queryOne<{
      successful: string | number
      failed: string | number
    }>(
      `SELECT
           (SELECT COUNT(*) FROM task_audit_events
             WHERE created_at >= ? AND event_type IN
               ('run.recovered_after_lease_expiry', 'task.recovered_after_lease_expiry')) AS successful,
           (SELECT COUNT(*) FROM observability_events
             WHERE occurred_at >= ? AND event_type = 'recovery.failure') AS failed`,
      [from, from]
    ),
    queryOne<{ blocked: string | number; affected_tasks: string | number }>(
      `SELECT COUNT(*) AS blocked, COUNT(DISTINCT task_id) AS affected_tasks
           FROM task_resource_budget_events WHERE created_at >= ?`,
      [from]
    ),
    queryOne<{ failures: string | number; affected_tasks: string | number }>(
      `SELECT COUNT(*) AS failures, COUNT(DISTINCT task_id) AS affected_tasks
           FROM observability_events
          WHERE occurred_at >= ? AND event_type = 'process.containment_failure'`,
      [from]
    ),
    queryOne<{
      tasks: string | number
      tokens_used: string | number
      estimated_cost_usd_used: string | number
      artifact_bytes_used: string | number
      output_bytes_used: string | number
      peak_process_rss_bytes: string | number
    }>(
      `SELECT COUNT(*) AS tasks,
                COALESCE(SUM(tokens_used), 0) AS tokens_used,
                COALESCE(SUM(estimated_cost_usd_used), 0) AS estimated_cost_usd_used,
                COALESCE(SUM(artifact_bytes_used), 0) AS artifact_bytes_used,
                COALESCE(SUM(output_bytes_used), 0) AS output_bytes_used,
                COALESCE(MAX(peak_process_rss_bytes), 0) AS peak_process_rss_bytes
           FROM task_resource_budgets`
    ),
    queryOne<{ total: string | number; with_task_id: string | number }>(
      `SELECT COUNT(*) AS total, COALESCE(SUM(fault.task_id IS NOT NULL), 0) AS with_task_id
           FROM (
             SELECT task_id FROM agent_invocations
              WHERE started_at >= ? AND status IN ('failed', 'rejected')
             UNION ALL
             SELECT task_id FROM task_runs WHERE started_at >= ? AND status = 'failed'
             UNION ALL
             SELECT task_id FROM observability_events
              WHERE occurred_at >= ? AND level = 'error'
           ) fault`,
      [from, from, from]
    )
  ])

  const totals = byTask.reduce(
    (value, row) => ({
      total: value.total + row.total,
      successful: value.successful + row.successful,
      failed: value.failed + row.failed,
      estimatedCostUsd: value.estimatedCostUsd + row.estimatedCostUsd
    }),
    { total: 0, successful: 0, failed: 0, estimatedCostUsd: 0 }
  )
  const liveConcurrency = agentConcurrencyGovernor.snapshot()
  return {
    generatedAt: now.toISOString(),
    windowMinutes,
    from: from.toISOString(),
    invocations: {
      ...totals,
      successRate: percentage(totals.successful, totals.total),
      byTask,
      byModel,
      byProvider,
      byPhase
    },
    queue: { ...persistentQueue, live: liveConcurrency.queue },
    recovery: {
      successful: number(recovery?.successful),
      failed: number(recovery?.failed)
    },
    budgets: {
      blocked: number(budgets?.blocked),
      affectedTasks: number(budgets?.affected_tasks)
    },
    containment: {
      failures: number(containment?.failures),
      affectedTasks: number(containment?.affected_tasks)
    },
    resources: {
      liveConcurrency,
      processes: getGlobalProcessResourceSnapshot(),
      taskBudgets: {
        tasks: number(taskBudgets?.tasks),
        tokensUsed: number(taskBudgets?.tokens_used),
        estimatedCostUsdUsed: number(taskBudgets?.estimated_cost_usd_used),
        artifactBytesUsed: number(taskBudgets?.artifact_bytes_used),
        outputBytesUsed: number(taskBudgets?.output_bytes_used),
        peakProcessRssBytes: number(taskBudgets?.peak_process_rss_bytes)
      }
    },
    faultTraceability: calculateFaultTraceability(
      number(faults?.total),
      number(faults?.with_task_id)
    )
  }
}
