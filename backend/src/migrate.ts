/**
 * 数据库迁移服务
 *
 * 启动时自动应用 schema，避免依赖手工建表。
 * 幂等：所有 CREATE TABLE 使用 IF NOT EXISTS，INSERT 使用 IGNORE。
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import { query, execute } from './db.js'

const SCHEMA_DIR = join(__dirname, '..', 'schema')

// V5 schema 文件，按依赖顺序应用（task_runs 依赖 tasks）
const V5_SCHEMA_FILES = [
  '04-tasks-table.sql', // tasks + task_logs
  '07-settings-table.sql', // settings
  '08-task-runs-table.sql', // task_runs（外键依赖 tasks）
  '09-verification-profiles.sql', // verification_profiles
  '10-agent-invocations.sql', // agent_invocations（依赖 tasks + task_runs）
]

/**
 * 将 SQL 文件按分号拆分为独立语句，过滤注释和空行。
 * 这些 schema 文件不含 JSON 内分号，简单拆分是安全的。
 * 先移除 -- 注释行，再按分号拆分，避免注释行开头的语句被整段丢弃。
 */
function splitSqlStatements(sql: string): string[] {
  // 移除单行注释（-- 开头的行为空行）
  const noComments = sql
    .split('\n')
    .filter(line => !line.trimStart().startsWith('--'))
    .join('\n')

  return noComments
    .split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0)
}

/**
 * 升级旧库 tasks.status ENUM，添加 approved/failed。
 * 已升级的库跳过。
 */
async function migrateTaskStatusEnum(): Promise<void> {
  const rows = await query<{ COLUMN_TYPE: string }>(
    "SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'status'"
  )
  if (rows.length === 0) return
  if (rows[0].COLUMN_TYPE.includes("'awaiting_acceptance'")) return

  await execute(
    "ALTER TABLE tasks MODIFY COLUMN status ENUM('planning','plan_ready','approved','executing','reviewing','awaiting_acceptance','completed','failed','cancelled') NOT NULL DEFAULT 'planning'"
  )
  console.log('[Migration] Upgraded tasks.status ENUM (added awaiting_acceptance)')
}

async function migrateTaskRunStatusEnum(): Promise<void> {
  const rows = await query<{ COLUMN_TYPE: string }>(
    "SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_runs' AND COLUMN_NAME = 'status'"
  )
  if (rows.length === 0 || rows[0].COLUMN_TYPE.includes("'paused'")) return

  await execute(
    "ALTER TABLE task_runs MODIFY COLUMN status ENUM('running','paused','completed','failed','cancelled') NOT NULL DEFAULT 'running'"
  )
  console.log('[Migration] Upgraded task_runs.status ENUM (added paused)')
}

/**
 * 执行所有迁移。失败时抛出，由调用方决定是否阻断启动。
 */
export async function runMigrations(): Promise<void> {
  console.log('[Migration] Running database migrations...')

  for (const file of V5_SCHEMA_FILES) {
    const sql = readFileSync(join(SCHEMA_DIR, file), 'utf-8')
    const statements = splitSqlStatements(sql)
    for (const stmt of statements) {
      await query(stmt)
    }
    console.log(`[Migration] Applied ${file}`)
  }

  await migrateTaskStatusEnum()
  await migrateTaskRunStatusEnum()
  await migrateBaseCommitColumn()
  await migrateTaskTextColumns()
  console.log('[Migration] All migrations applied')
}

/** Existing V5 databases used TEXT before configurable large task fields were introduced. */
async function migrateTaskTextColumns(): Promise<void> {
  const rows = await query<{ COLUMN_NAME: string; DATA_TYPE: string }>(
    "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME IN ('description', 'requirement')"
  )
  for (const row of rows) {
    if (row.DATA_TYPE.toLowerCase() === 'longtext') continue
    const nullable = row.COLUMN_NAME === 'description' ? 'NULL' : 'NOT NULL'
    await execute(`ALTER TABLE tasks MODIFY COLUMN ${row.COLUMN_NAME} LONGTEXT ${nullable}`)
    console.log(`[Migration] Upgraded tasks.${row.COLUMN_NAME} to LONGTEXT`)
  }
}

/**
 * 升级 tasks 表，添加 base_commit 列（用于严格分支模式的回滚和 diff）。
 * 已存在的列跳过。
 */
async function migrateBaseCommitColumn(): Promise<void> {
  const rows = await query<{ COLUMN_NAME: string }>(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'base_commit'"
  )
  if (rows.length > 0) return

  await execute(
    "ALTER TABLE tasks ADD COLUMN base_commit VARCHAR(40) DEFAULT NULL COMMENT '执行前基准 commit SHA（用于回滚和 diff 计算）' AFTER branch"
  )
  console.log('[Migration] Added tasks.base_commit column')
}
