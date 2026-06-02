// Dispatcher runs — 运行历史记录服务

import { query, queryOne, execute } from '../../db';
import type { DispatcherRunRecord, DispatcherCycleRecord } from './dispatcher-types';

export type { DispatcherRunRecord as DispatcherRun, DispatcherCycleRecord as DispatcherCycle };

export interface RunStartParams {
  runId: string;
  projectId: string;
  dryRun?: boolean;
}

export interface EventLevelCount {
  level: string;
  count: number;
}

export interface RunDetail {
  run: DispatcherRunRecord;
  summary: {
    totalCycles: number;
    totalActions: number;
    totalErrors: number;
    durationMs: number | null;
  };
  latestCycle: DispatcherCycleRecord | null;
  eventCountsByLevel: EventLevelCount[];
}

export interface RunStopParams {
  runId: string;
  stoppedBy: string;
  stopReason?: string;
}

export interface CycleRecordParams {
  runId: string;
  cycleIndex: number;
  startedAt: string;
  durationMs: number;
  actionsTaken: number;
  errors: number;
  queueSnapshot?: unknown;
  errorDetails?: unknown;
}

/**
 * 记录 dispatcher 启动
 */
export async function recordRunStart(params: RunStartParams): Promise<void> {
  await execute(
    `INSERT INTO dispatcher_runs (run_id, project_id, status, dry_run, started_at, created_at)
     VALUES (?, ?, 'running', ?, NOW(3), NOW(3))`,
    [params.runId, params.projectId, params.dryRun ? 1 : 0]
  );
}

/**
 * 记录 dispatcher 停止
 */
export async function recordRunStop(params: RunStopParams): Promise<void> {
  await execute(
    `UPDATE dispatcher_runs
     SET status = 'stopped',
         stopped_at = NOW(3),
         duration_ms = TIMESTAMPDIFF(MICROSECOND, started_at, NOW(3)) / 1000,
         stopped_by = ?,
         stop_reason = ?
     WHERE run_id = ? AND status = 'running'`,
    [params.stoppedBy, params.stopReason || null, params.runId]
  );
}

/**
 * 记录 dispatcher 运行失败
 */
export async function recordRunFailure(runId: string, error: string): Promise<void> {
  await execute(
    `UPDATE dispatcher_runs
     SET status = 'failed',
         stopped_at = NOW(3),
         duration_ms = TIMESTAMPDIFF(MICROSECOND, started_at, NOW(3)) / 1000,
         stopped_by = 'crash',
         stop_reason = ?
     WHERE run_id = ? AND status = 'running'`,
    [error, runId]
  );
}

/**
 * 更新运行统计（全部累计模式）
 */
export async function updateRunStats(
  runId: string,
  actionCount: number,
  errorCount: number
): Promise<void> {
  await execute(
    `UPDATE dispatcher_runs
     SET cycle_count = cycle_count + 1, action_count = action_count + ?, error_count = error_count + ?
     WHERE run_id = ?`,
    [actionCount, errorCount, runId]
  );
}

/**
 * 记录循环明细
 */
export async function recordCycle(params: CycleRecordParams): Promise<void> {
  await execute(
    `INSERT INTO dispatcher_cycles
     (run_id, cycle_index, started_at, duration_ms, actions_taken, errors, queue_snapshot, error_details)
     VALUES (?, ?, NOW(3), ?, ?, ?, ?, ?)`,
    [
      params.runId,
      params.cycleIndex,
      params.durationMs,
      params.actionsTaken,
      params.errors,
      params.queueSnapshot ? JSON.stringify(params.queueSnapshot) : null,
      params.errorDetails ? JSON.stringify(params.errorDetails) : null,
    ]
  );
}

/**
 * 获取运行历史列表
 */
export async function getRuns(
  projectId?: string,
  limit = 50,
  offset = 0,
  status?: string
): Promise<{ runs: DispatcherRunRecord[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (projectId) {
    conditions.push('project_id = ?');
    params.push(projectId);
  }
  if (status) {
    conditions.push('status = ?');
    params.push(status);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await queryOne<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM dispatcher_runs ${whereClause}`,
    params
  );
  const total = countResult?.cnt || 0;

  const runs = await query<DispatcherRunRecord>(
    `SELECT * FROM dispatcher_runs ${whereClause}
     ORDER BY started_at DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  return { runs, total };
}

/**
 * 获取单次运行详情
 */
export async function getRun(runId: string): Promise<DispatcherRunRecord | null> {
  return queryOne<DispatcherRunRecord>(
    'SELECT * FROM dispatcher_runs WHERE run_id = ?',
    [runId]
  );
}

/**
 * 获取运行的循环明细（分页）
 */
export async function getRunCycles(
  runId: string,
  limit = 50,
  offset = 0
): Promise<{ cycles: DispatcherCycleRecord[]; total: number }> {
  const countResult = await queryOne<{ cnt: number }>(
    'SELECT COUNT(*) as cnt FROM dispatcher_cycles WHERE run_id = ?',
    [runId]
  );
  const total = countResult?.cnt || 0;

  const cycles = await query<DispatcherCycleRecord>(
    'SELECT * FROM dispatcher_cycles WHERE run_id = ? ORDER BY cycle_index LIMIT ? OFFSET ?',
    [runId, limit, offset]
  );

  return { cycles, total };
}

/**
 * 获取最近的运行记录
 */
export async function getRecentRun(projectId?: string): Promise<DispatcherRunRecord | null> {
  if (projectId) {
    return queryOne<DispatcherRunRecord>(
      'SELECT * FROM dispatcher_runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 1',
      [projectId]
    );
  }
  return queryOne<DispatcherRunRecord>(
    'SELECT * FROM dispatcher_runs ORDER BY started_at DESC LIMIT 1'
  );
}

/**
 * 获取运行详情（含汇总、最新循环、事件级别统计）
 */
export async function getRunDetail(runId: string): Promise<RunDetail | null> {
  const run = await getRun(runId);
  if (!run) return null;

  // Cycle aggregates
  const aggResult = await queryOne<{ totalCycles: number; totalActions: number; totalErrors: number }>(
    `SELECT COUNT(*) as totalCycles,
            COALESCE(SUM(actions_taken), 0) as totalActions,
            COALESCE(SUM(errors), 0) as totalErrors
     FROM dispatcher_cycles WHERE run_id = ?`,
    [runId]
  );

  // Latest cycle
  const latestCycle = await queryOne<DispatcherCycleRecord>(
    'SELECT * FROM dispatcher_cycles WHERE run_id = ? ORDER BY cycle_index DESC LIMIT 1',
    [runId]
  );

  // Event counts by level
  const eventCountsByLevel = await query<EventLevelCount>(
    `SELECT level, COUNT(*) as count
     FROM dispatcher_events WHERE run_id = ?
     GROUP BY level ORDER BY FIELD(level, 'debug', 'info', 'event', 'warn', 'error')`,
    [runId]
  );

  return {
    run,
    summary: {
      totalCycles: aggResult?.totalCycles ?? 0,
      totalActions: aggResult?.totalActions ?? 0,
      totalErrors: aggResult?.totalErrors ?? 0,
      durationMs: run.duration_ms,
    },
    latestCycle: latestCycle || null,
    eventCountsByLevel,
  };
}
