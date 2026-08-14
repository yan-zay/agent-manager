export type TaskBudgetDimension =
  | 'tokens'
  | 'estimated_cost_usd'
  | 'wall_clock'
  | 'artifact_bytes'
  | 'output_bytes'
  | 'process_rss'
  | 'token_usage_unavailable'
  | 'pricing_unavailable'

export interface TaskBudgetSourceRow {
  max_tokens: string | number
  max_estimated_cost_usd: string | number
  max_wall_clock_ms: string | number
  max_artifact_bytes: string | number
  max_output_bytes: string | number
  max_process_rss_bytes: string | number
  tokens_used: string | number
  estimated_cost_usd_used: string | number
  artifact_bytes_used: string | number
  output_bytes_used: string | number
  peak_process_rss_bytes: string | number
  blocked_dimension: TaskBudgetDimension | null
  blocked_reason: string | null
  started_at: Date | string
  blocked_at: Date | string | null
}

export interface TaskResourceBudgetSnapshot {
  limits: {
    tokens: number
    estimatedCostUsd: number
    wallClockMs: number
    artifactBytes: number
    outputBytes: number
    processRssBytes: number
  }
  usage: {
    tokens: number
    estimatedCostUsd: number
    wallClockMs: number
    artifactBytes: number
    outputBytes: number
    peakProcessRssBytes: number
  }
  costBasis: 'estimated_from_provider_reported_tokens'
  blocked?: {
    dimension: TaskBudgetDimension
    reason: string
    at?: Date
  }
  startedAt: Date
}

export interface TaskBudgetViolation {
  dimension: TaskBudgetDimension
  reason: string
}

export interface TaskBudgetAttemptAdmission {
  snapshot: TaskResourceBudgetSnapshot
  remainingWallClockMs: number
  remainingOutputBytes: number
  remainingArtifactBytes: number
  maxProcessRssBytes: number
}

export function normalizeBudgetNumber(value: string | number | null | undefined): number {
  const parsed = Number(value || 0)
  return Number.isFinite(parsed) ? parsed : 0
}

export function snapshotTaskResourceBudget(
  row: TaskBudgetSourceRow,
  artifactBytes: number,
  now = Date.now()
): TaskResourceBudgetSnapshot {
  const startedAt = new Date(row.started_at)
  const snapshot: TaskResourceBudgetSnapshot = {
    limits: {
      tokens: normalizeBudgetNumber(row.max_tokens),
      estimatedCostUsd: normalizeBudgetNumber(row.max_estimated_cost_usd),
      wallClockMs: normalizeBudgetNumber(row.max_wall_clock_ms),
      artifactBytes: normalizeBudgetNumber(row.max_artifact_bytes),
      outputBytes: normalizeBudgetNumber(row.max_output_bytes),
      processRssBytes: normalizeBudgetNumber(row.max_process_rss_bytes),
    },
    usage: {
      tokens: normalizeBudgetNumber(row.tokens_used),
      estimatedCostUsd: normalizeBudgetNumber(row.estimated_cost_usd_used),
      wallClockMs: Math.max(0, now - startedAt.getTime()),
      artifactBytes: Math.max(normalizeBudgetNumber(row.artifact_bytes_used), artifactBytes),
      outputBytes: normalizeBudgetNumber(row.output_bytes_used),
      peakProcessRssBytes: normalizeBudgetNumber(row.peak_process_rss_bytes),
    },
    costBasis: 'estimated_from_provider_reported_tokens',
    startedAt,
  }
  if (row.blocked_dimension && row.blocked_reason) {
    snapshot.blocked = {
      dimension: row.blocked_dimension,
      reason: row.blocked_reason,
      ...(row.blocked_at ? { at: new Date(row.blocked_at) } : {}),
    }
  }
  return snapshot
}

/**
 * Enforces exact-boundary semantics: an invocation may finish exactly at a hard limit, while the
 * next invocation is rejected before it starts. Persisted blocks always win over current counters.
 */
export function evaluateTaskBudgetUsage(
  snapshot: TaskResourceBudgetSnapshot,
  phase: 'preflight' | 'postflight'
): TaskBudgetViolation | undefined {
  if (snapshot.blocked) return snapshot.blocked
  const compare =
    phase === 'postflight'
      ? (usage: number, limit: number) => usage > limit
      : (usage: number, limit: number) => usage >= limit
  const checks: Array<[TaskBudgetDimension, number, number, string]> = [
    ['tokens', snapshot.usage.tokens, snapshot.limits.tokens, 'provider-reported tokens'],
    [
      'estimated_cost_usd',
      snapshot.usage.estimatedCostUsd,
      snapshot.limits.estimatedCostUsd,
      'estimated USD based on the pinned pricing snapshot',
    ],
    ['wall_clock', snapshot.usage.wallClockMs, snapshot.limits.wallClockMs, 'wall-clock ms'],
    ['artifact_bytes', snapshot.usage.artifactBytes, snapshot.limits.artifactBytes, 'artifact bytes'],
    ['output_bytes', snapshot.usage.outputBytes, snapshot.limits.outputBytes, 'raw output bytes'],
    [
      'process_rss',
      snapshot.usage.peakProcessRssBytes,
      snapshot.limits.processRssBytes,
      'peak process-tree RSS bytes',
    ],
  ]
  for (const [dimension, usage, limit, label] of checks) {
    if (compare(usage, limit)) {
      return { dimension, reason: `${label} budget reached: ${usage}/${limit}` }
    }
  }
  return undefined
}

function pricingUnavailable(model?: string): TaskBudgetViolation {
  return {
    dimension: 'pricing_unavailable',
    reason: `Estimated USD budget cannot be enforced because pricing is unavailable for model ${model || '(unspecified)'}`,
  }
}

export function evaluateTaskBudgetPreflight(
  snapshot: TaskResourceBudgetSnapshot,
  pricingAvailable: boolean,
  model?: string
): TaskBudgetViolation | undefined {
  return evaluateTaskBudgetUsage(snapshot, 'preflight') ||
    (pricingAvailable ? undefined : pricingUnavailable(model))
}

export function evaluateTaskBudgetPostflight(
  snapshot: TaskResourceBudgetSnapshot,
  input: { usageAvailable: boolean; pricingAvailable: boolean; model?: string }
): TaskBudgetViolation | undefined {
  if (!input.usageAvailable) {
    return {
      dimension: 'token_usage_unavailable',
      reason: 'Provider did not report token usage; Token and estimated USD hard budgets fail closed',
    }
  }
  if (!input.pricingAvailable) return pricingUnavailable(input.model)
  return evaluateTaskBudgetUsage(snapshot, 'postflight')
}

export function createTaskBudgetAdmission(
  snapshot: TaskResourceBudgetSnapshot
): TaskBudgetAttemptAdmission {
  return {
    snapshot,
    remainingWallClockMs: Math.max(1, snapshot.limits.wallClockMs - snapshot.usage.wallClockMs),
    remainingOutputBytes: Math.max(0, snapshot.limits.outputBytes - snapshot.usage.outputBytes),
    remainingArtifactBytes: Math.max(
      0,
      snapshot.limits.artifactBytes - snapshot.usage.artifactBytes
    ),
    maxProcessRssBytes: snapshot.limits.processRssBytes,
  }
}
