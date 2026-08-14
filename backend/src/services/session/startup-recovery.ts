import {
  execute as dbExecute,
  query as dbQuery,
  withTransaction as dbWithTransaction
} from '../../db.js'
import {
  appendTaskAuditEventWithClient,
  canonicalJson,
  sha256,
  type TaskAuditEventInput
} from '../task-audit-service.js'
import { randomUUID } from 'node:crypto'
import { TASK_HISTORY_STORAGE_VERSION } from '../task-history-store.js'
import { logRuntimeError } from '../observability/runtime-log.js'
import { writeStructuredLog } from '../observability/structured-logger.js'

interface InterruptedTask {
  id: string
  name: string
  status: string
  final_plan: string | null
  history_storage_version?: string | number
}

interface InterruptedRun {
  id: string
  run_type: string
}

interface RecoveryTimer {
  unref?: () => void
}

export interface InterruptedTaskRecoverySweeperOptions {
  store?: StartupRecoveryStore
  intervalMs?: number
  recover?: (store?: StartupRecoveryStore) => Promise<number>
  schedule?: (callback: () => void, intervalMs: number) => RecoveryTimer
  cancel?: (timer: RecoveryTimer) => void
  onError?: (error: Error) => void
}

export interface InterruptedTaskRecoverySweeper {
  intervalMs: number
  sweepNow(): Promise<number>
  stop(): void
}

export interface StartupRecoveryStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>
  execute(
    sql: string,
    params?: unknown[]
  ): Promise<{ affectedRows: number; insertId: string | number }>
  transaction?<T>(operation: (store: StartupRecoveryStore) => Promise<T>): Promise<T>
  appendAuditEvent?: (input: TaskAuditEventInput) => Promise<string>
}

const defaultStore: StartupRecoveryStore = {
  query: <T>(sql: string, params?: unknown[]) => dbQuery<T>(sql, params),
  execute: (sql: string, params?: unknown[]) => dbExecute(sql, params),
  transaction: operation =>
    dbWithTransaction(client =>
      operation({
        query: <T>(sql: string, params?: unknown[]) => client.query<T>(sql, params),
        execute: (sql: string, params?: unknown[]) => client.execute(sql, params),
        appendAuditEvent: input => appendTaskAuditEventWithClient(client, input)
      })
    )
}

/**
 * Recovers work that was genuinely interrupted by a server exit.
 * A reviewing task with a paused execute run is a valid durable human checkpoint,
 * so it must survive restarts unchanged.
 */
export async function recoverInterruptedTasks(
  store: StartupRecoveryStore = defaultStore
): Promise<number> {
  const interruptedTasks = await store.query<InterruptedTask>(
    `SELECT DISTINCT t.id, t.name, t.status, t.final_plan, t.history_storage_version
     FROM tasks t
     LEFT JOIN task_runs running_run
       ON running_run.task_id = t.id AND running_run.status = 'running'
     LEFT JOIN task_runs paused_run
       ON paused_run.task_id = t.id
      AND paused_run.status = 'paused'
      AND paused_run.run_type = 'execute'
     WHERE ((t.status = 'executing' OR running_run.id IS NOT NULL)
       AND NOT EXISTS (
         SELECT 1 FROM control_plane_leases active_lease
         INNER JOIN task_runs leased_run ON leased_run.id = active_lease.run_id
         WHERE leased_run.task_id = t.id
           AND active_lease.resource_type = 'task'
           AND active_lease.holder_id IS NOT NULL
           AND active_lease.expires_at > UTC_TIMESTAMP(3)
       ))
        OR (t.status = 'reviewing' AND paused_run.id IS NULL)`
  )

  if (interruptedTasks.length === 0) return 0

  console.log(`[Recovery] Found ${interruptedTasks.length} interrupted tasks`)
  let recoveredCount = 0
  for (const task of interruptedTasks) {
    const recover = async (tx: StartupRecoveryStore) => {
      // Admission also locks the task row before acquiring the task/project lease. Keeping the
      // same lock order closes the selection-to-recovery race: a different live instance may
      // acquire a lease after the outer candidate query, but it cannot do so between this lock
      // and the active-lease recheck below.
      const lockedTasks = await tx.query<InterruptedTask>(
        'SELECT id, name, status, final_plan, history_storage_version FROM tasks WHERE id = ? FOR UPDATE',
        [task.id]
      )
      const lockedTask = lockedTasks[0]
      if (!lockedTask) return undefined

      const activeLeases = await tx.query<{ run_id: string }>(
        `SELECT active_lease.run_id
         FROM control_plane_leases active_lease
         INNER JOIN task_runs leased_run ON leased_run.id = active_lease.run_id
         WHERE leased_run.task_id = ?
           AND active_lease.resource_type = 'task'
           AND active_lease.holder_id IS NOT NULL
           AND active_lease.expires_at > UTC_TIMESTAMP(3)
         FOR UPDATE`,
        [task.id]
      )
      if (activeLeases.length > 0) return undefined

      const pausedRuns = await tx.query<{ id: string }>(
        `SELECT id FROM task_runs
         WHERE task_id = ? AND status = 'paused' AND run_type = 'execute'
         FOR UPDATE`,
        [task.id]
      )
      if (lockedTask.status === 'reviewing' && pausedRuns.length > 0) return undefined

      const runs = await tx.query<InterruptedRun>(
        `SELECT run.id, run.run_type FROM task_runs run
         LEFT JOIN control_plane_leases lease
           ON lease.run_id = run.id
          AND lease.resource_type = 'task'
          AND lease.holder_id IS NOT NULL
          AND lease.expires_at > UTC_TIMESTAMP(3)
         WHERE run.task_id = ? AND run.status = 'running' AND lease.run_id IS NULL`,
        [task.id]
      )
      for (const run of runs) {
        await tx.execute(
          `UPDATE agent_invocations
           SET status = 'cancelled',
               error_message = COALESCE(error_message, 'server restarted'),
               completed_at = UTC_TIMESTAMP(3)
           WHERE run_id = ? AND status = 'running'`,
          [run.id]
        )
        await tx.execute(
          "UPDATE task_runs SET status = 'cancelled', error_message = 'server restarted', completed_at = UTC_TIMESTAMP(3), writer_version = writer_version + 1 WHERE id = ? AND status = 'running'",
          [run.id]
        )
        await tx.execute(
          `UPDATE control_plane_leases
           SET holder_id = NULL, run_id = NULL, heartbeat_at = UTC_TIMESTAMP(3), expires_at = UTC_TIMESTAMP(3)
           WHERE run_id = ? AND expires_at <= UTC_TIMESTAMP(3)`,
          [run.id]
        )
        if (tx.appendAuditEvent) {
          await tx.appendAuditEvent({
            taskId: String(task.id),
            runId: String(run.id),
            eventType: 'run.recovered_after_lease_expiry',
            actorType: 'system',
            requestId: `recovery:run:${run.id}`,
            payload: {
              from: 'running',
              to: 'cancelled',
              reason: 'server restarted and durable lease expired'
            }
          })
        }
      }

      const shouldRecover =
        lockedTask.status === 'executing' ||
        lockedTask.status === 'reviewing' ||
        runs.length > 0
      if (!shouldRecover) return undefined

      const onlyPlanningWasInterrupted =
        lockedTask.status === 'planning' &&
        runs.length > 0 &&
        runs.every(run => run.run_type === 'plan') &&
        !lockedTask.final_plan
      const newStatus = onlyPlanningWasInterrupted ? 'planning' : 'failed'
      if (Number(lockedTask.history_storage_version || 0) === TASK_HISTORY_STORAGE_VERSION) {
        const message = {
          id: randomUUID(),
          role: 'system',
          type: 'action',
          content: '服务器重启：未完成的运行实例已取消，请显式重试',
          timestamp: new Date().toISOString()
        }
        const payload = canonicalJson(message)
        const sequence = await tx.query<{ next_sequence: string | number }>(
          `SELECT COALESCE(MAX(sequence_no), 0) + 1 AS next_sequence
           FROM task_history_records WHERE task_id = ? AND record_kind = 'message'`,
          [task.id]
        )
        await tx.execute(
          `INSERT INTO task_history_records
             (task_id, record_kind, sequence_no, logical_id, inline_payload, artifact_sha256,
              payload_sha256, trust_level)
           VALUES (?, 'message', ?, ?, ?, NULL, ?, 'local')`,
          [task.id, Number(sequence[0]?.next_sequence || 1), message.id, payload, sha256(payload)]
        )
        await tx.execute(
          `UPDATE tasks SET status = ?, message_count = message_count + 1,
             updated_at = UTC_TIMESTAMP() WHERE id = ?`,
          [newStatus, task.id]
        )
      } else {
        await tx.execute(
          "UPDATE tasks SET status = ?, messages = JSON_ARRAY_APPEND(COALESCE(messages, JSON_ARRAY()), '$', JSON_OBJECT('id', UUID(), 'role', 'system', 'type', 'action', 'content', '服务器重启：未完成的运行实例已取消，请显式重试', 'timestamp', UTC_TIMESTAMP())), message_count = message_count + 1, updated_at = UTC_TIMESTAMP() WHERE id = ?",
          [newStatus, task.id]
        )
      }
      if (tx.appendAuditEvent) {
        await tx.appendAuditEvent({
          taskId: String(task.id),
          eventType: 'task.recovered_after_lease_expiry',
          actorType: 'system',
          requestId: `recovery:task:${task.id}`,
          payload: {
            from: lockedTask.status,
            to: newStatus,
            recoveredRunIds: runs.map(run => String(run.id))
          }
        })
      }
      return newStatus
    }
    const newStatus = store.transaction
      ? await store.transaction(recover)
      : await recover(store)
    if (newStatus) {
      recoveredCount++
      writeStructuredLog({
        eventType: 'recovery.task_recovered',
        taskId: String(task.id),
        phase: 'startup_recovery',
        outcome: newStatus
      })
    }
  }

  return recoveredCount
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback
  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
  return resolved
}

function optionalPositiveIntegerEnvironment(name: string): number | undefined {
  const value = process.env[name]
  if (value === undefined || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
  return parsed
}

export function getInterruptedTaskRecoverySweepIntervalMs(
  leaseTtlMs: number = positiveInteger(
    optionalPositiveIntegerEnvironment('AI_FACTORY_RUN_LEASE_TTL_MS'),
    120_000,
    'AI_FACTORY_RUN_LEASE_TTL_MS'
  )
): number {
  const configured = optionalPositiveIntegerEnvironment(
    'AI_FACTORY_INTERRUPTED_TASK_RECOVERY_SWEEP_INTERVAL_MS'
  )
  return positiveInteger(
    configured,
    Math.max(1_000, Math.min(30_000, Math.floor(leaseTtlMs / 3))),
    'AI_FACTORY_INTERRUPTED_TASK_RECOVERY_SWEEP_INTERVAL_MS'
  )
}

/**
 * Re-runs crash recovery for the lifetime of the control plane.
 *
 * An immediately restarted process must not steal a still-unexpired lease because that holder
 * may be a genuinely live peer. The bounded periodic sweep waits for the database lease TTL;
 * once heartbeats cease and the lease expires, recovery closes the abandoned run automatically.
 */
export function startInterruptedTaskRecoverySweeper(
  options: InterruptedTaskRecoverySweeperOptions = {}
): InterruptedTaskRecoverySweeper {
  const intervalMs = positiveInteger(
    options.intervalMs,
    getInterruptedTaskRecoverySweepIntervalMs(),
    'recovery sweep intervalMs'
  )
  const recover = options.recover ?? recoverInterruptedTasks
  const store = options.store ?? defaultStore
  const schedule =
    options.schedule ??
    ((callback: () => void, delayMs: number) => setInterval(callback, delayMs))
  const cancel =
    options.cancel ??
    ((timer: RecoveryTimer) => clearInterval(timer as NodeJS.Timeout))
  const onError =
    options.onError ??
    ((error: Error) =>
      logRuntimeError({
        eventType: 'recovery.periodic_sweep_failed',
        phase: 'startup_recovery',
        error,
        attributes: { operation: 'interrupted_task_sweep' }
      }))

  let stopped = false
  let inFlight: Promise<number> | undefined
  const sweepNow = (): Promise<number> => {
    if (stopped) return Promise.resolve(0)
    if (inFlight) return inFlight
    inFlight = recover(store).finally(() => {
      inFlight = undefined
    })
    return inFlight
  }
  const timer = schedule(() => {
    void sweepNow().catch(error => {
      onError(error instanceof Error ? error : new Error(String(error)))
    })
  }, intervalMs)
  timer.unref?.()

  return {
    intervalMs,
    sweepNow,
    stop: () => {
      if (stopped) return
      stopped = true
      cancel(timer)
    }
  }
}
