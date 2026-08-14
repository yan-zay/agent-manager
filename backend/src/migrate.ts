/**
 * 数据库迁移服务
 *
 * 启动时自动应用 schema，避免依赖手工建表。
 * 幂等：所有 CREATE TABLE 使用 IF NOT EXISTS，INSERT 使用 IGNORE。
 */

import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { query, execute, withNamedDatabaseLock } from './db.js'

const SCHEMA_DIR = join(__dirname, '..', 'schema')

// V5 schema 文件，按依赖顺序应用（task_runs 依赖 tasks）
const V5_SCHEMA_FILES = [
  '04-tasks-table.sql', // tasks + task_logs
  '07-settings-table.sql', // settings
  '08-task-runs-table.sql', // task_runs（外键依赖 tasks）
  '09-verification-profiles.sql', // verification_profiles
  '10-agent-invocations.sql', // agent_invocations（依赖 tasks + task_runs）
  '11-control-plane-audit.sql', // explicit authorization + hash-chained audit events
  '12-durable-run-leases.sql', // persistent task/project leases + monotonic fencing tokens
  '13-resource-governance.sql', // task hard budgets + bounded invocation queue audit
  '14-workspace-artifacts.sql', // per-task content-addressed workspace artifact ledger
  '15-task-history-artifacts.sql', // normalized task history + general CAS references
  '17-verification-baselines.sql', // immutable Verification baseline/differential evidence
  '18-observability-slo.sql', // correlation events, durable SLO alerts, invocation request ids
  '19-risk-policy-templates.sql', // versioned direct-execution policy + safe task templates
  '20-task-worktrees.sql', // optional, budgeted, auditable same-repository isolation
]

const MIGRATION_LOCK_NAME = 'ai-factory-manager:schema'

function schemaChecksum(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex')
}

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

type RecoverableColumn = {
  kind: 'column'
  table: string
  name: string
  columnType: string
  nullable: 'YES' | 'NO'
  defaultValue: string | null
}

type RecoverableIndex = {
  kind: 'index'
  table: string
  name: string
  columns: string[]
  unique: boolean
}

type RecoverableSchemaObject = RecoverableColumn | RecoverableIndex

/**
 * MySQL commits DDL implicitly, so the migration ledger and an ALTER cannot be atomic. These are
 * the ALTERs in migrations 18/20 whose exact postconditions can be verified after a crash. A
 * pre-existing object is skipped only when its shape matches the immutable migration file.
 */
const RECOVERABLE_SCHEMA_OBJECTS: Record<string, RecoverableSchemaObject> = {
  '18-observability-slo.sql:0': {
    kind: 'column',
    table: 'agent_invocations',
    name: 'request_id',
    columnType: 'varchar(128)',
    nullable: 'YES',
    defaultValue: null
  },
  '18-observability-slo.sql:1': {
    kind: 'index',
    table: 'agent_invocations',
    name: 'idx_agent_invocations_request',
    columns: ['request_id'],
    unique: false
  },
  '20-task-worktrees.sql:0': {
    kind: 'column',
    table: 'tasks',
    name: 'workspace_mode',
    columnType: "enum('strict_branch','worktree')",
    nullable: 'NO',
    defaultValue: 'strict_branch'
  },
  '20-task-worktrees.sql:1': {
    kind: 'column',
    table: 'tasks',
    name: 'source_project_path',
    columnType: 'varchar(1000)',
    nullable: 'YES',
    defaultValue: null
  },
  '20-task-worktrees.sql:2': {
    kind: 'column',
    table: 'tasks',
    name: 'worktree_path',
    columnType: 'varchar(1000)',
    nullable: 'YES',
    defaultValue: null
  }
}

async function recoverableSchemaObjectExists(
  file: string,
  statementIndex: number
): Promise<boolean> {
  const expected = RECOVERABLE_SCHEMA_OBJECTS[`${file}:${statementIndex}`]
  if (!expected) return false
  if (expected.kind === 'column') {
    const rows = await query<{
      COLUMN_TYPE: string
      IS_NULLABLE: 'YES' | 'NO'
      COLUMN_DEFAULT: string | null
    }>(
      `SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [expected.table, expected.name]
    )
    if (rows.length === 0) return false
    const actual = rows[0]
    if (
      actual.COLUMN_TYPE.toLowerCase() !== expected.columnType ||
      actual.IS_NULLABLE !== expected.nullable ||
      actual.COLUMN_DEFAULT !== expected.defaultValue
    ) {
      throw new Error(
        `Migration ${file} found incompatible partially-applied column ${expected.table}.${expected.name}`
      )
    }
    return true
  }

  const rows = await query<{
    COLUMN_NAME: string
    SEQ_IN_INDEX: string | number
    NON_UNIQUE: string | number
  }>(
    `SELECT COLUMN_NAME, SEQ_IN_INDEX, NON_UNIQUE
       FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?
      ORDER BY SEQ_IN_INDEX`,
    [expected.table, expected.name]
  )
  if (rows.length === 0) return false
  const actualColumns = rows.map(row => row.COLUMN_NAME)
  const compatible =
    actualColumns.length === expected.columns.length &&
    actualColumns.every((column, index) => column === expected.columns[index]) &&
    rows.every((row, index) => Number(row.SEQ_IN_INDEX) === index + 1) &&
    rows.every(row => Number(row.NON_UNIQUE) === (expected.unique ? 0 : 1))
  if (!compatible) {
    throw new Error(
      `Migration ${file} found incompatible partially-applied index ${expected.table}.${expected.name}`
    )
  }
  return true
}

/** Make the data rewrite in migration 18 safe if it committed immediately before a process crash. */
export function retrySafeMigrationStatement(
  file: string,
  statementIndex: number,
  statement: string
): string {
  if (file !== '18-observability-slo.sql' || statementIndex !== 2) return statement
  return `${statement}\n   AND error_message NOT REGEXP '^LEGACY_ERROR sha256:[0-9a-f]{64}$'`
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

  await withNamedDatabaseLock(MIGRATION_LOCK_NAME, 60, async () => {
    await execute(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         migration_name VARCHAR(255) PRIMARY KEY,
         checksum_sha256 CHAR(64) NOT NULL,
         applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    )

    for (const file of V5_SCHEMA_FILES) {
      const sql = readFileSync(join(SCHEMA_DIR, file), 'utf-8')
      const checksum = schemaChecksum(sql)
      const rows = await query<{ checksum_sha256: string }>(
        'SELECT checksum_sha256 FROM schema_migrations WHERE migration_name = ?',
        [file]
      )
      if (rows[0] && rows[0].checksum_sha256 !== checksum) {
        throw new Error(
          `Migration checksum mismatch for ${file}; applied migrations are immutable`
        )
      }
      if (!rows[0]) {
        const statements = splitSqlStatements(sql)
        for (const [statementIndex, stmt] of statements.entries()) {
          if (await recoverableSchemaObjectExists(file, statementIndex)) continue
          await query(retrySafeMigrationStatement(file, statementIndex, stmt))
        }
        await execute(
          'INSERT INTO schema_migrations (migration_name, checksum_sha256) VALUES (?, ?)',
          [file, checksum]
        )
        console.log(`[Migration] Applied ${file}`)
      }
    }

    // Compatibility upgrades cover installations that predate the migration ledger. These are
    // introspection-driven and remain safe to run after the immutable bootstrap files above.
    await migrateTaskStatusEnum()
    await migrateTaskRunStatusEnum()
    await migrateBaseCommitColumn()
    await migrateTaskExecutionPolicyColumns()
    await migrateTaskRunEvidenceColumns()
    await migrateTaskRunLeaseColumns()
    await migrateInvocationEvidenceColumns()
    await migrateInvocationResourceColumns()
    await migrateTaskTextColumns()
    await migrateTaskHistoryColumns()
  })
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

/** 为既有任务库补充任务级路径门禁与显式验证豁免。 */
async function migrateTaskExecutionPolicyColumns(): Promise<void> {
  const rows = await query<{ COLUMN_NAME: string }>(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME IN ('path_policy', 'verification_waiver')"
  )
  const existing = new Set(rows.map(row => row.COLUMN_NAME))

  if (!existing.has('path_policy')) {
    await execute(
      "ALTER TABLE tasks ADD COLUMN path_policy JSON DEFAULT NULL COMMENT '{\"allow\":[],\"deny\":[]} task-level change path gate' AFTER base_commit"
    )
    console.log('[Migration] Added tasks.path_policy column')
  }
  if (!existing.has('verification_waiver')) {
    await execute(
      "ALTER TABLE tasks ADD COLUMN verification_waiver JSON DEFAULT NULL COMMENT 'explicit human waiver when no verification commands are available' AFTER path_policy"
    )
    console.log('[Migration] Added tasks.verification_waiver column')
  }
}

async function migrateTaskRunEvidenceColumns(): Promise<void> {
  const rows = await query<{ COLUMN_NAME: string }>(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_runs' AND COLUMN_NAME IN ('authorization_id', 'config_snapshot')"
  )
  const existing = new Set(rows.map(row => row.COLUMN_NAME))
  if (!existing.has('authorization_id')) {
    await execute(
      "ALTER TABLE task_runs ADD COLUMN authorization_id BIGINT NULL COMMENT 'authorization evidence used for a write run' AFTER agent_role"
    )
  }
  if (!existing.has('config_snapshot')) {
    await execute(
      "ALTER TABLE task_runs ADD COLUMN config_snapshot JSON NULL COMMENT 'immutable task/provider/policy snapshot at run admission' AFTER authorization_id"
    )
  }
}

async function migrateTaskRunLeaseColumns(): Promise<void> {
  const rows = await query<{ COLUMN_NAME: string }>(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_runs' AND COLUMN_NAME IN ('lease_holder_id', 'task_fencing_token', 'project_fencing_token', 'writer_version')"
  )
  const existing = new Set(rows.map(row => row.COLUMN_NAME))
  if (!existing.has('lease_holder_id')) {
    await execute(
      "ALTER TABLE task_runs ADD COLUMN lease_holder_id VARCHAR(128) NULL COMMENT 'unique durable lease admission owner' AFTER config_snapshot"
    )
  }
  if (!existing.has('task_fencing_token')) {
    await execute(
      "ALTER TABLE task_runs ADD COLUMN task_fencing_token BIGINT UNSIGNED NULL COMMENT 'task lease fencing token' AFTER lease_holder_id"
    )
  }
  if (!existing.has('project_fencing_token')) {
    await execute(
      "ALTER TABLE task_runs ADD COLUMN project_fencing_token BIGINT UNSIGNED NULL COMMENT 'canonical project lease fencing token for execute runs' AFTER task_fencing_token"
    )
  }
  if (!existing.has('writer_version')) {
    await execute(
      "ALTER TABLE task_runs ADD COLUMN writer_version BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'monotonic optimistic version for run mutations' AFTER project_fencing_token"
    )
  }
  const indexes = await query<{ INDEX_NAME: string }>(
    "SELECT DISTINCT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_runs' AND INDEX_NAME = 'idx_task_runs_lease_holder'"
  )
  if (indexes.length === 0) {
    await execute('ALTER TABLE task_runs ADD INDEX idx_task_runs_lease_holder (lease_holder_id)')
  }
}

async function migrateInvocationEvidenceColumns(): Promise<void> {
  const rows = await query<{ COLUMN_NAME: string }>(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_invocations' AND COLUMN_NAME IN ('reasoning_effort', 'service_tier', 'estimated_cost_usd')"
  )
  const existing = new Set(rows.map(row => row.COLUMN_NAME))
  if (!existing.has('reasoning_effort')) {
    await execute(
      'ALTER TABLE agent_invocations ADD COLUMN reasoning_effort VARCHAR(32) NULL AFTER model'
    )
  }
  if (!existing.has('service_tier')) {
    await execute(
      'ALTER TABLE agent_invocations ADD COLUMN service_tier VARCHAR(32) NULL AFTER reasoning_effort'
    )
  }
  if (!existing.has('estimated_cost_usd')) {
    await execute(
      'ALTER TABLE agent_invocations ADD COLUMN estimated_cost_usd DECIMAL(20,8) UNSIGNED NOT NULL DEFAULT 0 AFTER output_tokens'
    )
  }
}

async function migrateInvocationResourceColumns(): Promise<void> {
  const rows = await query<{ COLUMN_NAME: string }>(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_invocations' AND COLUMN_NAME IN ('raw_output_bytes', 'peak_process_rss_bytes')"
  )
  const existing = new Set(rows.map(row => row.COLUMN_NAME))
  if (!existing.has('raw_output_bytes')) {
    await execute(
      'ALTER TABLE agent_invocations ADD COLUMN raw_output_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER output_bytes'
    )
  }
  if (!existing.has('peak_process_rss_bytes')) {
    await execute(
      'ALTER TABLE agent_invocations ADD COLUMN peak_process_rss_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER raw_output_bytes'
    )
  }
}

/**
 * Add normalized-history cutover columns one at a time. Keeping these ALTERs outside the immutable
 * schema file makes an interrupted DDL sequence safe to resume on MySQL installations where ALTER
 * TABLE commits implicitly.
 */
async function migrateTaskHistoryColumns(): Promise<void> {
  const countBackfillMigration = '15-task-history-counts-backfill-v1'
  const definitions: Array<[string, string]> = [
    [
      'history_storage_version',
      "TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0=legacy task JSON, 1=normalized append-only history'"
    ],
    ['message_count', 'BIGINT UNSIGNED NOT NULL DEFAULT 0'],
    ['plan_version_count', 'BIGINT UNSIGNED NOT NULL DEFAULT 0'],
    ['execution_version_count', 'BIGINT UNSIGNED NOT NULL DEFAULT 0'],
    ['code_review_count', 'BIGINT UNSIGNED NOT NULL DEFAULT 0']
  ]
  const rows = await query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks'
       AND COLUMN_NAME IN ('history_storage_version', 'message_count', 'plan_version_count',
                           'execution_version_count', 'code_review_count')`
  )
  const existing = new Set(rows.map(row => row.COLUMN_NAME))
  for (const [column, definition] of definitions) {
    if (existing.has(column)) continue
    await execute(`ALTER TABLE tasks ADD COLUMN ${column} ${definition}`)
    console.log(`[Migration] Added tasks.${column} column`)
  }
  const backfilled = await query<{ migration_name: string }>(
    'SELECT migration_name FROM schema_migrations WHERE migration_name = ?',
    [countBackfillMigration]
  )
  if (backfilled.length === 0) {
    // Version-0 rows keep their legacy JSON arrays; counts are materialized once so the summary
    // API never has to parse a multi-megabyte JSON document. All subsequent writes maintain them.
    await execute(
      `UPDATE tasks SET
         message_count = JSON_LENGTH(COALESCE(messages, JSON_ARRAY())),
         plan_version_count = JSON_LENGTH(COALESCE(plan_versions, JSON_ARRAY())),
         execution_version_count = JSON_LENGTH(COALESCE(execution_versions, JSON_ARRAY())),
         code_review_count = JSON_LENGTH(COALESCE(code_reviews, JSON_ARRAY()))
       WHERE history_storage_version = 0`
    )
    await execute(
      `INSERT INTO schema_migrations (migration_name, checksum_sha256)
       VALUES (?, ?)`,
      [countBackfillMigration, schemaChecksum(countBackfillMigration)]
    )
  }
}
