import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import mysql, { type Connection } from 'mysql2/promise'
import { closeDb, execute, initDb, query, queryOne } from '../db.js'
import { runMigrations } from '../migrate.js'
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  DATABASE_SCHEMA_FILES,
  databaseSchemaFileVersion
} from '../schema-version.js'
import { sessionManager } from '../services/session/session-manager.js'
import {
  migrateLegacyTaskHistoryBatch,
  rollbackTaskHistoryMigration
} from '../services/task-history-store.js'
import { integrationDatabaseName } from './integration-fixture.js'

const BASELINES = [13, 14, 20] as const
const CURRENT_SCHEMA_TABLES = [
  'task_dependencies',
  'task_dependency_graph_mutex',
  'governance_packs',
  'governance_pack_activations',
  'task_delivery_requests',
  'task_delivery_authorizations',
  'task_evidence_references'
] as const
const REPLAY_MIGRATIONS = [
  '21-task-dependencies.sql',
  '22-governance-packs.sql',
  '23-delivery-requests.sql',
  '24-task-evidence-references.sql'
] as const

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for the N-2 upgrade gate`)
  return value
}

function checksum(sql: string): string {
  return createHash('sha256')
    .update(sql.replace(/\r\n/g, '\n'), 'utf8')
    .digest('hex')
}

function statements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((value) => value.trim())
    .filter(Boolean)
}

async function installBaseline(version: number): Promise<void> {
  await execute(
    `CREATE TABLE schema_migrations (
       migration_name VARCHAR(255) PRIMARY KEY,
       checksum_sha256 CHAR(64) NOT NULL,
       applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  )
  const schemaDir = join(__dirname, '..', '..', 'schema')
  for (const file of DATABASE_SCHEMA_FILES.filter(
    (name) => databaseSchemaFileVersion(name) <= version
  )) {
    const sql = await readFile(join(schemaDir, file), 'utf8')
    for (const statement of statements(sql)) await query(statement)
    await execute(
      'INSERT INTO schema_migrations (migration_name, checksum_sha256) VALUES (?, ?)',
      [file, checksum(sql)]
    )
  }
}

async function simulateInterruptedLegacyDdl(baseline: number): Promise<void> {
  const schemaDir = join(__dirname, '..', '..', 'schema')
  const interrupted: Array<[string, number, number]> = [
    ['18-observability-slo.sql', 18, 2],
    ['20-task-worktrees.sql', 20, 3]
  ]
  for (const [file, migrationVersion, appliedStatements] of interrupted) {
    if (baseline >= migrationVersion) continue
    const sql = await readFile(join(schemaDir, file), 'utf8')
    for (const statement of statements(sql).slice(0, appliedStatements)) {
      await query(statement)
    }
  }
}

async function assertCurrentSchema(): Promise<void> {
  const rows = await query<{ migration_name: string; checksum_sha256: string }>(
    `SELECT migration_name, checksum_sha256
       FROM schema_migrations
      WHERE migration_name LIKE '%.sql'
      ORDER BY migration_name`
  )
  assert.deepEqual(
    rows.map((row) => row.migration_name),
    [...DATABASE_SCHEMA_FILES]
  )
  const schemaDir = join(__dirname, '..', '..', 'schema')
  for (const row of rows) {
    const sql = await readFile(join(schemaDir, row.migration_name), 'utf8')
    assert.equal(
      row.checksum_sha256,
      checksum(sql),
      `${row.migration_name} checksum`
    )
  }
  const tables = await query<{ TABLE_NAME: string }>(
    `SELECT TABLE_NAME
       FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN (${CURRENT_SCHEMA_TABLES.map(() => '?').join(', ')})`,
    [...CURRENT_SCHEMA_TABLES]
  )
  assert.deepEqual(
    tables.map((row) => row.TABLE_NAME).sort(),
    [...CURRENT_SCHEMA_TABLES].sort()
  )
}

/**
 * Model a crash after an early CREATE TABLE committed but before the rest of migrations 21-24 and
 * their ledger rows completed. These files intentionally use only replay-safe CREATE IF NOT EXISTS
 * and INSERT IGNORE statements.
 */
async function simulateInterruptedCurrentSchemaDdl(): Promise<void> {
  await execute(
    `DELETE FROM schema_migrations
      WHERE migration_name IN (${REPLAY_MIGRATIONS.map(() => '?').join(', ')})`,
    [...REPLAY_MIGRATIONS]
  )
  await execute('DROP TABLE task_dependency_graph_mutex')
  await execute('DROP TABLE governance_pack_activations')
  await execute('DROP TABLE task_delivery_authorizations')
}

function scratchDatabase(source: string, suffix: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(source) || !/^_[a-z0-9_]+$/.test(suffix)) {
    throw new Error('Unsafe migration scratch database name')
  }
  const database = integrationDatabaseName(suffix.slice(1))
  if (database.toLowerCase() === source.toLowerCase()) {
    throw new Error('Unsafe migration scratch database name')
  }
  return database
}

async function createScratchDatabase(
  admin: Connection,
  database: string
): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS \`${database}\``)
  await admin.query(
    `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  )
}

function connectScratch(
  host: string,
  port: number,
  database: string,
  user: string,
  password: string
): void {
  initDb({
    host,
    port,
    database,
    user,
    password,
    connectionLimit: 3,
    queueLimit: 10,
    acquireTimeoutMs: 5_000
  })
}

async function main(): Promise<void> {
  const host = required('AI_FACTORY_MYSQL_HOST')
  const port = Number(required('AI_FACTORY_MYSQL_PORT'))
  const user = required('AI_FACTORY_MYSQL_USER')
  const password = required('AI_FACTORY_MYSQL_PASSWORD')
  const source =
    process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE ||
    required('AI_FACTORY_MYSQL_DATABASE')
  const admin = await mysql.createConnection({ host, port, user, password })
  const results: Array<Record<string, unknown>> = []
  let fresh: Record<string, unknown> | undefined
  try {
    const freshDatabase = scratchDatabase(
      source,
      `_migration_fresh_v${CURRENT_DATABASE_SCHEMA_VERSION}`
    )
    await createScratchDatabase(admin, freshDatabase)
    connectScratch(host, port, freshDatabase, user, password)
    try {
      await Promise.all([runMigrations(), runMigrations()])
      await runMigrations()
      await assertCurrentSchema()
      fresh = {
        databaseCreatedFromEmpty: true,
        singleMigratorSerialization: true,
        idempotentReplay: true,
        currentSchema: CURRENT_DATABASE_SCHEMA_VERSION
      }
    } finally {
      await closeDb()
      await admin.query(`DROP DATABASE IF EXISTS \`${freshDatabase}\``)
    }

    for (const baseline of BASELINES) {
      const database = scratchDatabase(source, `_upgrade_n2_v${baseline}`)
      await createScratchDatabase(admin, database)
      connectScratch(host, port, database, user, password)
      try {
        await installBaseline(baseline)
        // Model a process death after MySQL implicitly committed selected ALTERs but before the
        // corresponding schema_migrations row was written. Two starters then race for migration;
        // the existing named database lock must serialize them without duplicate ledger writes.
        await simulateInterruptedLegacyDdl(baseline)
        await Promise.all([runMigrations(), runMigrations()])
        await assertCurrentSchema()
        await simulateInterruptedCurrentSchemaDdl()
        await Promise.all([runMigrations(), runMigrations()])
        await assertCurrentSchema()
        const table = await queryOne<{ count: string | number }>(
          `SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.TABLES
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_history_records'`
        )
        const columns = await query<{ COLUMN_NAME: string }>(
          `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks'
             AND COLUMN_NAME IN ('history_storage_version', 'message_count',
                                 'plan_version_count', 'execution_version_count',
                                 'code_review_count')`
        )
        assert.equal(Number(table?.count), 1)
        assert.equal(columns.length, 5)

        const ddlObjects = await queryOne<{
          request_column: string | number
          request_index: string | number
          worktree_columns: string | number
        }>(
          `SELECT
             (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_invocations'
                 AND COLUMN_NAME = 'request_id') AS request_column,
             (SELECT COUNT(DISTINCT INDEX_NAME) FROM INFORMATION_SCHEMA.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_invocations'
                 AND INDEX_NAME = 'idx_agent_invocations_request') AS request_index,
             (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks'
                 AND COLUMN_NAME IN ('workspace_mode', 'source_project_path', 'worktree_path')) AS worktree_columns`
        )
        assert.equal(Number(ddlObjects?.request_column), 1)
        assert.equal(Number(ddlObjects?.request_index), 1)
        assert.equal(Number(ddlObjects?.worktree_columns), 3)
        const legacyMessage = {
          id: `legacy-${baseline}`,
          role: 'system',
          type: 'system',
          content: `legacy v${baseline}`,
          timestamp: '2026-01-01T00:00:00.000Z'
        }
        const inserted = await execute(
          `INSERT INTO tasks
             (name, requirement, messages, plan_versions, execution_versions, code_reviews,
              history_storage_version, message_count, plan_version_count,
              execution_version_count, code_review_count)
           VALUES (?, 'upgrade fixture', ?, JSON_ARRAY(), JSON_ARRAY(), JSON_ARRAY(), 0, 1, 0, 0, 0)`,
          [`N-2 v${baseline}`, JSON.stringify([legacyMessage])]
        )
        const taskId = String(inserted.insertId)

        const invocation = await execute(
          `INSERT INTO agent_invocations
             (task_id, agent_role, source_roles, phase, provider, read_only, status,
              input_chars, input_bytes, prompt_sha256, error_message)
           VALUES (?, 'A', JSON_ARRAY('A'), 'n_minus_two', 'fixture', true, 'failed',
                   0, 0, ?, 'sensitive legacy failure')`,
          [taskId, 'a'.repeat(64)]
        )
        await execute(
          "DELETE FROM schema_migrations WHERE migration_name = '18-observability-slo.sql'"
        )
        await runMigrations()
        const redactedOnce = await queryOne<{ error_message: string }>(
          'SELECT error_message FROM agent_invocations WHERE id = ?',
          [invocation.insertId]
        )
        assert.match(
          redactedOnce?.error_message || '',
          /^LEGACY_ERROR sha256:[a-f0-9]{64}$/
        )
        await execute(
          "DELETE FROM schema_migrations WHERE migration_name = '18-observability-slo.sql'"
        )
        await runMigrations()
        const redactedTwice = await queryOne<{ error_message: string }>(
          'SELECT error_message FROM agent_invocations WHERE id = ?',
          [invocation.insertId]
        )
        assert.equal(redactedTwice?.error_message, redactedOnce?.error_message)

        const immutable = await queryOne<{ checksum_sha256: string }>(
          "SELECT checksum_sha256 FROM schema_migrations WHERE migration_name = '18-observability-slo.sql'"
        )
        assert.ok(immutable)
        await execute(
          "UPDATE schema_migrations SET checksum_sha256 = ? WHERE migration_name = '18-observability-slo.sql'",
          ['0'.repeat(64)]
        )
        await assert.rejects(runMigrations(), /checksum mismatch/)
        await execute(
          "UPDATE schema_migrations SET checksum_sha256 = ? WHERE migration_name = '18-observability-slo.sql'",
          [immutable?.checksum_sha256]
        )
        const migrated = await migrateLegacyTaskHistoryBatch(10, 30)
        assert.equal(migrated.migrated, 1)
        const hydrated = await sessionManager.getTask(taskId)
        assert.equal(hydrated?.messages[0].content, `legacy v${baseline}`)
        const compact = await queryOne<{
          history_storage_version: string | number
          json_count: string | number
        }>(
          'SELECT history_storage_version, JSON_LENGTH(messages) AS json_count FROM tasks WHERE id = ?',
          [taskId]
        )
        assert.equal(Number(compact?.history_storage_version), 1)
        assert.equal(Number(compact?.json_count), 0)
        const postMigration = await sessionManager.addMessage(
          taskId,
          'system',
          'action',
          'post-migration mutation'
        )
        await assert.rejects(
          rollbackTaskHistoryMigration(taskId),
          /history changed after migration/
        )
        await execute(
          `DELETE FROM task_history_records
           WHERE task_id = ? AND record_kind = 'message' AND logical_id = ?`,
          [taskId, postMigration.id]
        )
        await execute(
          'UPDATE tasks SET message_count = message_count - 1 WHERE id = ?',
          [taskId]
        )
        assert.equal(await rollbackTaskHistoryMigration(taskId), true)
        const rolledBack = await sessionManager.getTask(taskId)
        assert.equal(rolledBack?.messages[0].content, `legacy v${baseline}`)
        results.push({
          baseline,
          upgraded: true,
          targetSchema: CURRENT_DATABASE_SCHEMA_VERSION,
          interruptedDdlRecovery: true,
          currentSchemaDdlReplay: true,
          singleMigratorSerialization: true,
          retrySafeDataRewrite: true,
          checksumImmutability: true,
          hydrationCompatible: true,
          rollbackRejectsPostMigrationWrites: true,
          rollback: true
        })
      } finally {
        await closeDb()
        await admin.query(`DROP DATABASE IF EXISTS \`${database}\``)
      }
    }
  } finally {
    await admin.end()
  }
  console.log(
    JSON.stringify(
      {
        format: 'ai-factory-n-minus-two-upgrade-v1',
        targetApplicationMigration: CURRENT_DATABASE_SCHEMA_VERSION,
        normalizedHistoryMigration: 15,
        fresh,
        testedBaselines: [...BASELINES],
        results
      },
      null,
      2
    )
  )
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
