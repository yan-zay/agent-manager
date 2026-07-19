import { execute as dbExecute, query as dbQuery } from '../../db.js'

interface InterruptedTask {
  id: string
  name: string
  status: string
  final_plan: string | null
}

interface InterruptedRun {
  id: string
  run_type: string
}

export interface StartupRecoveryStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>
  execute(
    sql: string,
    params?: unknown[]
  ): Promise<{ affectedRows: number; insertId: string | number }>
}

const defaultStore: StartupRecoveryStore = {
  query: <T>(sql: string, params?: unknown[]) => dbQuery<T>(sql, params),
  execute: (sql: string, params?: unknown[]) => dbExecute(sql, params),
}

/**
 * Recovers work that was genuinely interrupted by a server exit.
 * A reviewing task with a paused execute run is a valid durable human checkpoint,
 * so it must survive restarts unchanged.
 */
export async function recoverInterruptedTasks(
  store: StartupRecoveryStore = defaultStore
): Promise<number> {
  await store.execute(
    "UPDATE agent_invocations SET status = 'cancelled', error_message = COALESCE(error_message, 'server restarted'), completed_at = UTC_TIMESTAMP(3) WHERE status = 'running'"
  )
  const interruptedTasks = await store.query<InterruptedTask>(
    `SELECT DISTINCT t.id, t.name, t.status, t.final_plan
     FROM tasks t
     LEFT JOIN task_runs running_run
       ON running_run.task_id = t.id AND running_run.status = 'running'
     LEFT JOIN task_runs paused_run
       ON paused_run.task_id = t.id
      AND paused_run.status = 'paused'
      AND paused_run.run_type = 'execute'
     WHERE t.status = 'executing'
        OR running_run.id IS NOT NULL
        OR (t.status = 'reviewing' AND paused_run.id IS NULL)`
  )

  if (interruptedTasks.length === 0) return 0

  console.log(`[Recovery] Found ${interruptedTasks.length} interrupted tasks`)
  for (const task of interruptedTasks) {
    const runs = await store.query<InterruptedRun>(
      "SELECT id, run_type FROM task_runs WHERE task_id = ? AND status = 'running'",
      [task.id]
    )
    for (const run of runs) {
      await store.execute(
        "UPDATE task_runs SET status = 'cancelled', error_message = 'server restarted', completed_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'running'",
        [run.id]
      )
    }

    const onlyPlanningWasInterrupted =
      task.status === 'planning' &&
      runs.length > 0 &&
      runs.every(run => run.run_type === 'plan') &&
      !task.final_plan
    const newStatus = onlyPlanningWasInterrupted ? 'planning' : 'failed'
    await store.execute(
      "UPDATE tasks SET status = ?, messages = JSON_ARRAY_APPEND(COALESCE(messages, JSON_ARRAY()), '$', JSON_OBJECT('id', UUID(), 'role', 'system', 'type', 'action', 'content', '服务器重启：未完成的运行实例已取消，请显式重试', 'timestamp', UTC_TIMESTAMP())), updated_at = UTC_TIMESTAMP() WHERE id = ?",
      [newStatus, task.id]
    )
    console.log(`[Recovery] Recovered task: ${task.name} (${task.id}) -> ${newStatus}`)
  }

  return interruptedTasks.length
}
