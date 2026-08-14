import { createHash } from 'node:crypto'
import { execute, query, queryOne } from '../../db.js'
import { canonicalJson } from '../task-audit-service.js'
import { writeStructuredLog } from './structured-logger.js'

export const SLO_SETTINGS_KEY = 'observability_slo_config'

export interface SloConfig {
  windowMinutes: number
  evaluationIntervalMs: number
  consecutiveFailures: number
  queueWaitMs: number
  recoveryFailures: number
  budgetBlocks: number
  containmentFailures: number
}

export const DEFAULT_SLO_CONFIG: Readonly<SloConfig> = Object.freeze({
  windowMinutes: 5,
  evaluationIntervalMs: 60_000,
  consecutiveFailures: 3,
  queueWaitMs: 60_000,
  recoveryFailures: 1,
  budgetBlocks: 1,
  containmentFailures: 1
})

export type SloSignalType =
  | 'invocation'
  | 'queue_wait'
  | 'recovery_failure'
  | 'budget_block'
  | 'containment_failure'

export interface SloSignal {
  type: SloSignalType
  occurredAt: Date
  taskId?: string
  runId?: string
  invocationId?: string
  requestId?: string
  provider?: string
  model?: string
  phase?: string
  success?: boolean
  value?: number
  dimension?: string
}

export type SloAlertType =
  | 'consecutive_invocation_failures'
  | 'queue_wait_exceeded'
  | 'recovery_failures'
  | 'budget_blocked'
  | 'process_containment_failure'

export interface SloAlertCandidate {
  fingerprint: string
  alertType: SloAlertType
  severity: 'warning' | 'critical'
  taskId?: string
  runId?: string
  invocationId?: string
  requestId?: string
  firstTriggeredAt: Date
  lastTriggeredAt: Date
  occurrenceCount: number
  payload: Record<string, string | number | boolean>
}

function positiveInteger(
  value: unknown,
  name: string,
  minimum: number,
  maximum: number
): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}`
    )
  }
  return parsed
}

export function validateSloConfig(value: unknown): SloConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('SLO configuration must be an object')
  }
  const config = value as Record<string, unknown>
  const allowed = new Set(Object.keys(DEFAULT_SLO_CONFIG))
  const unknown = Object.keys(config).filter((key) => !allowed.has(key))
  if (unknown.length > 0)
    throw new Error(`Unknown SLO configuration field: ${unknown[0]}`)
  return {
    // Critical alert windows are intentionally capped at five minutes.
    windowMinutes: positiveInteger(config.windowMinutes, 'windowMinutes', 1, 5),
    evaluationIntervalMs: positiveInteger(
      config.evaluationIntervalMs,
      'evaluationIntervalMs',
      1_000,
      60_000
    ),
    consecutiveFailures: positiveInteger(
      config.consecutiveFailures,
      'consecutiveFailures',
      1,
      100
    ),
    queueWaitMs: positiveInteger(
      config.queueWaitMs,
      'queueWaitMs',
      1_000,
      86_400_000
    ),
    recoveryFailures: positiveInteger(
      config.recoveryFailures,
      'recoveryFailures',
      1,
      100
    ),
    budgetBlocks: positiveInteger(config.budgetBlocks, 'budgetBlocks', 1, 100),
    containmentFailures: positiveInteger(
      config.containmentFailures,
      'containmentFailures',
      1,
      100
    )
  }
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

export async function loadSloConfig(): Promise<SloConfig> {
  const row = await queryOne<{ value: unknown }>(
    'SELECT value FROM settings WHERE `key` = ?',
    [SLO_SETTINGS_KEY]
  )
  if (!row) return { ...DEFAULT_SLO_CONFIG }
  return validateSloConfig(parseJson(row.value))
}

export async function saveSloConfig(value: unknown): Promise<SloConfig> {
  const config = validateSloConfig(value)
  const serialized = canonicalJson(config)
  await execute(
    'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
    [SLO_SETTINGS_KEY, serialized, serialized]
  )
  return config
}

function fingerprint(parts: Array<string | undefined>): string {
  return createHash('sha256')
    .update(parts.map((part) => part ?? '-').join('\u0000'))
    .digest('hex')
}

function makeCandidate(
  alertType: SloAlertType,
  severity: SloAlertCandidate['severity'],
  signals: SloSignal[],
  identity: Array<string | undefined>,
  payload: SloAlertCandidate['payload']
): SloAlertCandidate {
  const sorted = [...signals].sort(
    (left, right) => left.occurredAt.getTime() - right.occurredAt.getTime()
  )
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  return {
    fingerprint: fingerprint([alertType, ...identity]),
    alertType,
    severity,
    ...(last.taskId ? { taskId: last.taskId } : {}),
    ...(last.runId ? { runId: last.runId } : {}),
    ...(last.invocationId ? { invocationId: last.invocationId } : {}),
    ...(last.requestId ? { requestId: last.requestId } : {}),
    firstTriggeredAt: first.occurredAt,
    lastTriggeredAt: last.occurredAt,
    occurrenceCount: signals.length,
    payload
  }
}

export function evaluateSloSignals(
  signals: SloSignal[],
  config: SloConfig,
  now = new Date()
): SloAlertCandidate[] {
  const cutoff = now.getTime() - config.windowMinutes * 60_000
  const inWindow = signals.filter((signal) => {
    const time = signal.occurredAt.getTime()
    return Number.isFinite(time) && time >= cutoff && time <= now.getTime()
  })
  const alerts: SloAlertCandidate[] = []

  const invocationGroups = new Map<string, SloSignal[]>()
  for (const signal of inWindow.filter((item) => item.type === 'invocation')) {
    const key = [
      signal.taskId ?? 'global',
      signal.provider ?? 'unknown',
      signal.phase ?? 'unspecified'
    ].join(':')
    const existing = invocationGroups.get(key) ?? []
    existing.push(signal)
    invocationGroups.set(key, existing)
  }
  for (const [key, group] of invocationGroups) {
    const ordered = [...group].sort(
      (left, right) => left.occurredAt.getTime() - right.occurredAt.getTime()
    )
    let consecutive: SloSignal[] = []
    for (const signal of ordered)
      consecutive = signal.success ? [] : [...consecutive, signal]
    if (consecutive.length >= config.consecutiveFailures) {
      const selected = consecutive.slice(-config.consecutiveFailures)
      alerts.push(
        makeCandidate(
          'consecutive_invocation_failures',
          'critical',
          selected,
          [key],
          {
            observed: consecutive.length,
            threshold: config.consecutiveFailures,
            provider: selected[0].provider ?? 'unknown',
            phase: selected[0].phase ?? 'unspecified'
          }
        )
      )
    }
  }

  for (const signal of inWindow.filter(
    (item) =>
      item.type === 'queue_wait' && (item.value ?? 0) >= config.queueWaitMs
  )) {
    alerts.push(
      makeCandidate(
        'queue_wait_exceeded',
        'warning',
        [signal],
        [signal.taskId, signal.invocationId],
        {
          observedMs: Math.round(signal.value ?? 0),
          thresholdMs: config.queueWaitMs
        }
      )
    )
  }

  const thresholdTypes: Array<{
    signal: SloSignalType
    alert: SloAlertType
    severity: SloAlertCandidate['severity']
    threshold: number
  }> = [
    {
      signal: 'recovery_failure',
      alert: 'recovery_failures',
      severity: 'critical',
      threshold: config.recoveryFailures
    },
    {
      signal: 'budget_block',
      alert: 'budget_blocked',
      severity: 'warning',
      threshold: config.budgetBlocks
    },
    {
      signal: 'containment_failure',
      alert: 'process_containment_failure',
      severity: 'critical',
      threshold: config.containmentFailures
    }
  ]
  for (const definition of thresholdTypes) {
    const grouped = new Map<string, SloSignal[]>()
    for (const signal of inWindow.filter(
      (item) => item.type === definition.signal
    )) {
      const key = `${signal.taskId ?? 'global'}:${signal.dimension ?? '-'}`
      grouped.set(key, [...(grouped.get(key) ?? []), signal])
    }
    for (const [key, group] of grouped) {
      if (group.length < definition.threshold) continue
      alerts.push(
        makeCandidate(definition.alert, definition.severity, group, [key], {
          observed: group.length,
          threshold: definition.threshold,
          ...(group[0].dimension ? { dimension: group[0].dimension } : {})
        })
      )
    }
  }
  return alerts.sort((left, right) =>
    left.fingerprint.localeCompare(right.fingerprint)
  )
}

interface InvocationSignalRow {
  id: string | number
  task_id: string | number
  run_id: string | number | null
  request_id: string | null
  provider: string
  model: string | null
  phase: string
  status: string
  occurred_at: Date | string
}

interface GenericSignalRow {
  id: string | number
  task_id: string | number | null
  run_id?: string | number | null
  invocation_id?: string | number | null
  request_id?: string | null
  occurred_at: Date | string
  value?: string | number
  dimension?: string | null
}

function date(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

export async function collectSloSignals(
  config: SloConfig,
  now = new Date()
): Promise<SloSignal[]> {
  const from = new Date(now.getTime() - config.windowMinutes * 60_000)
  const [invocations, queue, recovery, budgets, containment] =
    await Promise.all([
      query<InvocationSignalRow>(
        `SELECT id, task_id, run_id, request_id, provider, model, phase, status,
              COALESCE(completed_at, started_at) AS occurred_at
         FROM agent_invocations
        WHERE COALESCE(completed_at, started_at) >= ? AND status <> 'running'
        ORDER BY occurred_at ASC, id ASC`,
        [from]
      ),
      query<GenericSignalRow>(
        `SELECT id, task_id, NULL AS run_id, id AS invocation_id, NULL AS request_id,
              CASE WHEN status = 'waiting' THEN ? ELSE COALESCE(completed_at, admitted_at, enqueued_at) END AS occurred_at,
              CASE WHEN status = 'waiting'
                   THEN TIMESTAMPDIFF(MICROSECOND, enqueued_at, ?) DIV 1000
                   ELSE wait_ms END AS value
         FROM agent_invocation_queue
        WHERE enqueued_at >= ? OR status = 'waiting'`,
        [now, now, from]
      ),
      query<GenericSignalRow>(
        `SELECT id, task_id, run_id, invocation_id, request_id, occurred_at
         FROM observability_events
        WHERE occurred_at >= ? AND event_type = 'recovery.failure'`,
        [from]
      ),
      query<GenericSignalRow>(
        `SELECT id, task_id, NULL AS run_id, invocation_id, NULL AS request_id,
              created_at AS occurred_at, dimension
         FROM task_resource_budget_events WHERE created_at >= ?`,
        [from]
      ),
      query<GenericSignalRow>(
        `SELECT id, task_id, run_id, invocation_id, request_id, occurred_at
         FROM observability_events
        WHERE occurred_at >= ? AND event_type = 'process.containment_failure'`,
        [from]
      )
    ])
  return [
    ...invocations.map<SloSignal>((row) => ({
      type: 'invocation',
      occurredAt: date(row.occurred_at),
      taskId: String(row.task_id),
      ...(row.run_id !== null ? { runId: String(row.run_id) } : {}),
      invocationId: String(row.id),
      ...(row.request_id ? { requestId: row.request_id } : {}),
      provider: row.provider,
      ...(row.model ? { model: row.model } : {}),
      phase: row.phase,
      success: row.status === 'completed'
    })),
    ...queue.map((row) => ({
      type: 'queue_wait' as const,
      occurredAt: date(row.occurred_at),
      ...(row.task_id !== null ? { taskId: String(row.task_id) } : {}),
      invocationId: String(row.id),
      value: Number(row.value ?? 0)
    })),
    ...recovery.map((row) => genericSignal('recovery_failure', row)),
    ...budgets.map((row) => genericSignal('budget_block', row)),
    ...containment.map((row) => genericSignal('containment_failure', row))
  ]
}

function genericSignal(type: SloSignalType, row: GenericSignalRow): SloSignal {
  return {
    type,
    occurredAt: date(row.occurred_at),
    ...(row.task_id !== null ? { taskId: String(row.task_id) } : {}),
    ...(row.run_id !== undefined && row.run_id !== null
      ? { runId: String(row.run_id) }
      : {}),
    ...(row.invocation_id !== undefined && row.invocation_id !== null
      ? { invocationId: String(row.invocation_id) }
      : {}),
    ...(row.request_id ? { requestId: row.request_id } : {}),
    ...(row.dimension ? { dimension: row.dimension } : {})
  }
}

export async function persistSloAlerts(
  alerts: SloAlertCandidate[],
  config: SloConfig,
  now = new Date()
): Promise<void> {
  for (const alert of alerts) {
    await execute(
      `INSERT INTO observability_alerts
       (fingerprint_sha256, alert_type, severity, status, task_id, run_id, invocation_id,
        request_id, first_triggered_at, last_triggered_at, occurrence_count, payload)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         severity = VALUES(severity), status = 'active', task_id = VALUES(task_id),
         run_id = VALUES(run_id), invocation_id = VALUES(invocation_id),
         request_id = VALUES(request_id), last_triggered_at = VALUES(last_triggered_at),
         occurrence_count = occurrence_count + VALUES(occurrence_count), payload = VALUES(payload)`,
      [
        alert.fingerprint,
        alert.alertType,
        alert.severity,
        alert.taskId ?? null,
        alert.runId ?? null,
        alert.invocationId ?? null,
        alert.requestId ?? null,
        alert.firstTriggeredAt,
        alert.lastTriggeredAt,
        alert.occurrenceCount,
        canonicalJson(alert.payload)
      ]
    )
  }
  const activeFingerprints = alerts.map((alert) => alert.fingerprint)
  const cutoff = new Date(now.getTime() - config.windowMinutes * 60_000)
  if (activeFingerprints.length === 0) {
    await execute(
      "UPDATE observability_alerts SET status = 'resolved' WHERE status = 'active' AND last_triggered_at < ?",
      [cutoff]
    )
  } else {
    const placeholders = activeFingerprints.map(() => '?').join(', ')
    await execute(
      `UPDATE observability_alerts SET status = 'resolved'
        WHERE status = 'active' AND last_triggered_at < ?
          AND fingerprint_sha256 NOT IN (${placeholders})`,
      [cutoff, ...activeFingerprints]
    )
  }
}

export async function evaluateAndPersistSlo(
  now = new Date()
): Promise<SloAlertCandidate[]> {
  const config = await loadSloConfig()
  const alerts = evaluateSloSignals(
    await collectSloSignals(config, now),
    config,
    now
  )
  await persistSloAlerts(alerts, config, now)
  for (const alert of alerts) {
    writeStructuredLog({
      level: alert.severity === 'critical' ? 'error' : 'warn',
      eventType: `slo.${alert.alertType}`,
      taskId: alert.taskId,
      runId: alert.runId,
      invocationId: alert.invocationId,
      requestId: alert.requestId,
      outcome: 'triggered',
      attributes: alert.payload
    })
  }
  return alerts
}

export async function listSloAlerts(
  options: {
    status?: 'active' | 'resolved'
    limit?: number
  } = {}
): Promise<Record<string, unknown>[]> {
  const limit = Math.min(500, Math.max(1, Math.round(options.limit ?? 100)))
  const params: unknown[] = []
  const where = options.status ? 'WHERE status = ?' : ''
  if (options.status) params.push(options.status)
  params.push(limit)
  return query<Record<string, unknown>>(
    `SELECT id, fingerprint_sha256, alert_type, severity, status, task_id, run_id,
            invocation_id, request_id, first_triggered_at, last_triggered_at,
            occurrence_count, payload, created_at, updated_at
       FROM observability_alerts ${where}
      ORDER BY status = 'active' DESC, last_triggered_at DESC, id DESC LIMIT ?`,
    params
  )
}

export interface SloEvaluatorHandle {
  intervalMs: number
  evaluateNow(): Promise<SloAlertCandidate[]>
  stop(): void
}

export async function startSloEvaluator(): Promise<SloEvaluatorHandle> {
  let currentIntervalMs = (await loadSloConfig()).evaluationIntervalMs
  let running = false
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  const evaluateNow = async () => {
    if (running) return []
    running = true
    try {
      return await evaluateAndPersistSlo()
    } finally {
      running = false
    }
  }
  const schedule = () => {
    if (stopped) return
    timer = setTimeout(async () => {
      try {
        await evaluateNow()
      } catch (error) {
        writeStructuredLog({
          level: 'error',
          eventType: 'slo.evaluation_failed',
          error
        })
      } finally {
        if (!stopped) {
          try {
            currentIntervalMs = (await loadSloConfig()).evaluationIntervalMs
          } catch (error) {
            writeStructuredLog({
              level: 'error',
              eventType: 'slo.configuration_reload_failed',
              error
            })
          }
          schedule()
        }
      }
    }, currentIntervalMs)
    timer.unref()
  }
  schedule()
  return {
    get intervalMs() {
      return currentIntervalMs
    },
    evaluateNow,
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }
}
