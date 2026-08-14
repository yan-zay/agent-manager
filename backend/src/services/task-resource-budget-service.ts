import { query, queryOne, withTransaction, type DbClient } from '../db.js'
import type { AgentResult } from '../types/agent.js'
import {
  estimateModelCostUsd,
  hasModelPricing
} from './agent-invocation-service.js'
import { getRuntimeResourceLimits } from './resource-governor.js'
import type { WorkspaceSnapshotManifest } from './workspace-snapshot-service.js'
import { writeStructuredLog } from './observability/structured-logger.js'
import {
  createTaskBudgetAdmission,
  evaluateTaskBudgetPostflight,
  evaluateTaskBudgetPreflight,
  evaluateTaskBudgetUsage,
  normalizeBudgetNumber,
  snapshotTaskResourceBudget,
  type TaskBudgetAttemptAdmission,
  type TaskBudgetDimension,
  type TaskBudgetSourceRow,
  type TaskResourceBudgetSnapshot
} from './task-resource-budget-policy.js'

export type {
  TaskBudgetAttemptAdmission,
  TaskBudgetDimension,
  TaskResourceBudgetSnapshot
} from './task-resource-budget-policy.js'

interface TaskBudgetRow extends TaskBudgetSourceRow {
  task_id: string | number
}

export class TaskBudgetExceededError extends Error {
  readonly statusCode = 429

  constructor(
    public readonly dimension: TaskBudgetDimension,
    message: string
  ) {
    super(`TASK_BUDGET_EXCEEDED[${dimension}]: ${message}`)
    this.name = 'TaskBudgetExceededError'
  }
}

function taskPayloadBytesSql(): string {
  return `COALESCE(OCTET_LENGTH(description), 0) + OCTET_LENGTH(requirement) +
    OCTET_LENGTH(messages) + OCTET_LENGTH(plan_versions) + COALESCE(OCTET_LENGTH(final_plan), 0) +
    COALESCE(OCTET_LENGTH(human_approval), 0) + OCTET_LENGTH(execution_versions) +
    OCTET_LENGTH(code_reviews) + COALESCE(OCTET_LENGTH(agent_config), 0) +
    COALESCE(OCTET_LENGTH(token_usage), 0)`
}

function taskArtifactBytesSql(): string {
  return `${taskPayloadBytesSql()} + COALESCE((
    SELECT SUM(workspace.size_bytes) FROM task_workspace_artifacts workspace
    WHERE workspace.task_id = tasks.id
  ), 0)`
}

async function getTaskArtifactBytes(
  client: DbClient,
  taskId: string
): Promise<number> {
  const row = await client.queryOne<{ artifact_bytes: string | number }>(
    `SELECT ${taskArtifactBytesSql()} AS artifact_bytes FROM tasks WHERE id = ?`,
    [taskId]
  )
  if (!row)
    throw new Error(
      `Task ${taskId} does not exist while enforcing resource budget`
    )
  return normalizeBudgetNumber(row.artifact_bytes)
}

async function ensureBudgetWithClient(
  client: DbClient,
  taskId: string
): Promise<void> {
  const limits = getRuntimeResourceLimits()
  await client.execute(
    `INSERT IGNORE INTO task_resource_budgets
       (task_id, max_tokens, max_estimated_cost_usd, max_wall_clock_ms,
        max_artifact_bytes, max_output_bytes, max_process_rss_bytes,
        tokens_used, estimated_cost_usd_used, output_bytes_used, peak_process_rss_bytes)
     SELECT ?, ?, ?, ?, ?, ?, ?,
       COALESCE(SUM(ai.input_tokens + ai.output_tokens), 0),
       COALESCE(SUM(ai.estimated_cost_usd), 0),
       COALESCE(SUM(CASE WHEN ai.raw_output_bytes > 0 THEN ai.raw_output_bytes ELSE ai.output_bytes END), 0),
       COALESCE(MAX(ai.peak_process_rss_bytes), 0)
     FROM (SELECT 1) seed
     LEFT JOIN agent_invocations ai ON ai.task_id = ?`,
    [
      taskId,
      limits.taskMaxTokens,
      limits.taskMaxEstimatedCostUsd,
      limits.taskMaxWallClockMs,
      limits.taskMaxArtifactBytes,
      limits.taskMaxOutputBytes,
      limits.taskMaxProcessRssBytes,
      taskId
    ]
  )
}

async function blockWithClient(
  client: DbClient,
  taskId: string,
  invocationId: string | undefined,
  phase: 'preflight' | 'postflight',
  violation: { dimension: TaskBudgetDimension; reason: string },
  snapshot: TaskResourceBudgetSnapshot
): Promise<void> {
  await client.execute(
    `UPDATE task_resource_budgets
     SET blocked_dimension = COALESCE(blocked_dimension, ?),
         blocked_reason = COALESCE(blocked_reason, ?),
         blocked_at = COALESCE(blocked_at, UTC_TIMESTAMP(3))
     WHERE task_id = ?`,
    [violation.dimension, violation.reason, taskId]
  )
  await client.execute(
    `INSERT INTO task_resource_budget_events
       (task_id, invocation_id, phase, dimension, reason, usage_snapshot)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      taskId,
      invocationId || null,
      phase,
      violation.dimension,
      violation.reason,
      JSON.stringify(snapshot)
    ]
  )
}

function logBudgetBlock(
  taskId: string,
  invocationId: string | undefined,
  phase: 'preflight' | 'postflight',
  dimension: TaskBudgetDimension
): void {
  writeStructuredLog({
    level: 'warn',
    eventType: 'task.budget_blocked',
    taskId,
    invocationId,
    phase,
    outcome: 'blocked',
    errorCode: 'TASK_BUDGET_EXCEEDED',
    attributes: { dimension }
  })
}

export async function initializeTaskResourceBudget(
  taskId?: string
): Promise<void> {
  if (!taskId) return
  await withTransaction((client) => ensureBudgetWithClient(client, taskId))
}

/**
 * Charges the currently captured repository evidence together with the durable task JSON. This is
 * called before an execution version is persisted, so an oversized workspace cannot create a new
 * trusted version and only be noticed by the next model invocation.
 */
export async function recordTaskWorkspaceArtifactUsage(
  taskId: string,
  manifest: WorkspaceSnapshotManifest
): Promise<TaskResourceBudgetSnapshot> {
  const unique = new Map<string, number>()
  const references = [
    manifest.tracked.binaryDiffArtifact,
    manifest.tracked.nameStatusArtifact,
    manifest.ignoredPolicy.ignoredPathsArtifact,
    ...manifest.ignoredPolicy.sources.map((source) => source.artifact),
    ...manifest.untracked.flatMap((entry) =>
      entry.artifact ? [entry.artifact] : []
    )
  ]
  for (const ref of references) {
    const existing = unique.get(ref.sha256)
    if (existing !== undefined && existing !== ref.sizeBytes) {
      throw new Error(`workspace artifact ${ref.sha256} has conflicting sizes`)
    }
    unique.set(ref.sha256, ref.sizeBytes)
  }
  const outcome = await withTransaction(async (client) => {
    await ensureBudgetWithClient(client, taskId)
    const row = await client.queryOne<TaskBudgetRow>(
      'SELECT * FROM task_resource_budgets WHERE task_id = ? FOR UPDATE',
      [taskId]
    )
    if (!row)
      throw new Error(
        `Task resource budget was not initialized for task ${taskId}`
      )
    for (const [hash, sizeBytes] of unique) {
      await client.execute(
        `INSERT INTO task_workspace_artifacts (task_id, sha256, size_bytes, first_run_id)
         VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE sha256 = VALUES(sha256)`,
        [taskId, hash, sizeBytes, manifest.runId]
      )
    }
    if (unique.size > 0) {
      const placeholders = [...unique].map(() => '?').join(', ')
      const stored = await client.query<{
        sha256: string
        size_bytes: string | number
      }>(
        `SELECT sha256, size_bytes FROM task_workspace_artifacts
         WHERE task_id = ? AND sha256 IN (${placeholders})`,
        [taskId, ...unique.keys()]
      )
      if (
        stored.length !== unique.size ||
        stored.some(
          (row) =>
            normalizeBudgetNumber(row.size_bytes) !== unique.get(row.sha256)
        )
      ) {
        throw new Error(
          'persisted workspace artifact ledger conflicts with captured evidence'
        )
      }
    }
    const artifactBytes = await getTaskArtifactBytes(client, taskId)
    await client.execute(
      'UPDATE task_resource_budgets SET artifact_bytes_used = GREATEST(artifact_bytes_used, ?) WHERE task_id = ?',
      [artifactBytes, taskId]
    )
    const snapshot = snapshotTaskResourceBudget(row, artifactBytes)
    const violation = evaluateTaskBudgetUsage(snapshot, 'postflight')
    if (violation) {
      await blockWithClient(
        client,
        taskId,
        undefined,
        'postflight',
        violation,
        snapshot
      )
      return { violation }
    }
    return { snapshot }
  })
  if (outcome.violation) {
    logBudgetBlock(taskId, undefined, 'postflight', outcome.violation.dimension)
    throw new TaskBudgetExceededError(
      outcome.violation.dimension,
      outcome.violation.reason
    )
  }
  return outcome.snapshot
}

export async function listTaskWorkspaceArtifactLedger(
  taskId: string
): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT task_id, sha256, size_bytes, first_run_id, first_recorded_at
     FROM task_workspace_artifacts WHERE task_id = ? ORDER BY sha256 ASC`,
    [taskId]
  )
}

export async function listTaskResourceBudgetEvents(
  taskId: string
): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT id, task_id, invocation_id, phase, dimension, reason, usage_snapshot, created_at
     FROM task_resource_budget_events WHERE task_id = ? ORDER BY id ASC`,
    [taskId]
  )
}

export async function prepareTaskBudgetAttempt(
  taskId: string,
  invocationId: string | undefined,
  model?: string
): Promise<TaskBudgetAttemptAdmission> {
  const outcome = await withTransaction(async (client) => {
    await ensureBudgetWithClient(client, taskId)
    const row = await client.queryOne<TaskBudgetRow>(
      'SELECT * FROM task_resource_budgets WHERE task_id = ? FOR UPDATE',
      [taskId]
    )
    if (!row)
      throw new Error(
        `Task resource budget was not initialized for task ${taskId}`
      )
    const artifactBytes = await getTaskArtifactBytes(client, taskId)
    await client.execute(
      'UPDATE task_resource_budgets SET artifact_bytes_used = GREATEST(artifact_bytes_used, ?) WHERE task_id = ?',
      [artifactBytes, taskId]
    )
    const snapshot = snapshotTaskResourceBudget(row, artifactBytes)
    const violation = evaluateTaskBudgetPreflight(
      snapshot,
      hasModelPricing(model),
      model
    )
    if (violation) {
      await blockWithClient(
        client,
        taskId,
        invocationId,
        'preflight',
        violation,
        snapshot
      )
      return { violation }
    }
    return {
      admission: createTaskBudgetAdmission(snapshot)
    }
  })
  if (outcome.violation) {
    logBudgetBlock(
      taskId,
      invocationId,
      'preflight',
      outcome.violation.dimension
    )
    throw new TaskBudgetExceededError(
      outcome.violation.dimension,
      outcome.violation.reason
    )
  }
  return outcome.admission
}

export async function completeTaskBudgetAttempt(
  taskId: string,
  invocationId: string | undefined,
  model: string | undefined,
  result: AgentResult
): Promise<TaskResourceBudgetSnapshot> {
  const outcome = await withTransaction(async (client) => {
    const row = await client.queryOne<TaskBudgetRow>(
      'SELECT * FROM task_resource_budgets WHERE task_id = ? FOR UPDATE',
      [taskId]
    )
    if (!row)
      throw new Error(
        `Task resource budget was not initialized for task ${taskId}`
      )

    const reportedUsage = result.usage
    const usageAvailable = Boolean(
      reportedUsage &&
      Number.isFinite(reportedUsage.inputTokens) &&
      Number.isFinite(reportedUsage.outputTokens)
    )
    const inputTokens =
      usageAvailable && reportedUsage
        ? Math.max(0, reportedUsage.inputTokens)
        : 0
    const outputTokens =
      usageAvailable && reportedUsage
        ? Math.max(0, reportedUsage.outputTokens)
        : 0
    const outputBytes = Math.max(
      0,
      result.resourceUsage?.observedOutputBytes ??
        Buffer.byteLength(result.content || '', 'utf8')
    )
    const peakRssBytes = Math.max(
      0,
      result.resourceUsage?.peakProcessRssBytes || 0
    )
    const estimatedCostUsd = estimateModelCostUsd(
      model,
      inputTokens,
      outputTokens
    )

    await client.execute(
      `UPDATE task_resource_budgets
       SET tokens_used = tokens_used + ?,
           estimated_cost_usd_used = estimated_cost_usd_used + ?,
           output_bytes_used = output_bytes_used + ?,
           peak_process_rss_bytes = GREATEST(peak_process_rss_bytes, ?)
       WHERE task_id = ?`,
      [
        inputTokens + outputTokens,
        estimatedCostUsd,
        outputBytes,
        peakRssBytes,
        taskId
      ]
    )
    const updated = await client.queryOne<TaskBudgetRow>(
      'SELECT * FROM task_resource_budgets WHERE task_id = ?',
      [taskId]
    )
    if (!updated)
      throw new Error(`Task resource budget disappeared for task ${taskId}`)
    const artifactBytes = await getTaskArtifactBytes(client, taskId)
    const snapshot = snapshotTaskResourceBudget(updated, artifactBytes)
    const violation = evaluateTaskBudgetPostflight(snapshot, {
      usageAvailable,
      pricingAvailable: hasModelPricing(model),
      model
    })
    if (violation) {
      await blockWithClient(
        client,
        taskId,
        invocationId,
        'postflight',
        violation,
        snapshot
      )
      return { violation }
    }
    return { snapshot }
  })
  if (outcome.violation) {
    logBudgetBlock(
      taskId,
      invocationId,
      'postflight',
      outcome.violation.dimension
    )
    throw new TaskBudgetExceededError(
      outcome.violation.dimension,
      outcome.violation.reason
    )
  }
  return outcome.snapshot
}

export async function getTaskResourceBudgetSnapshot(
  taskId: string
): Promise<TaskResourceBudgetSnapshot | null> {
  const row = await queryOne<TaskBudgetRow>(
    'SELECT * FROM task_resource_budgets WHERE task_id = ?',
    [taskId]
  )
  if (!row) return null
  const artifact = await queryOne<{ artifact_bytes: string | number }>(
    `SELECT ${taskArtifactBytesSql()} AS artifact_bytes FROM tasks WHERE id = ?`,
    [taskId]
  )
  return snapshotTaskResourceBudget(
    row,
    normalizeBudgetNumber(artifact?.artifact_bytes)
  )
}

export function getDefaultTaskResourceBudget(): TaskResourceBudgetSnapshot['limits'] {
  const limits = getRuntimeResourceLimits()
  return {
    tokens: limits.taskMaxTokens,
    estimatedCostUsd: limits.taskMaxEstimatedCostUsd,
    wallClockMs: limits.taskMaxWallClockMs,
    artifactBytes: limits.taskMaxArtifactBytes,
    outputBytes: limits.taskMaxOutputBytes,
    processRssBytes: limits.taskMaxProcessRssBytes
  }
}

/** @deprecated Prefer the named pure-policy exports in task-resource-budget-policy.ts. */
export const taskBudgetInternals = {
  exceeded: (snapshot: TaskResourceBudgetSnapshot, postflight: boolean) =>
    evaluateTaskBudgetUsage(snapshot, postflight ? 'postflight' : 'preflight'),
  snapshotFromRow: snapshotTaskResourceBudget
}
