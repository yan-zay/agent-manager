import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import mysql from 'mysql2/promise'
import { closeDb, execute, initDb, query, queryOne } from '../db.js'
import { runMigrations } from '../migrate.js'
import { sessionManager } from '../services/session/session-manager.js'
import {
  migrateLegacyTaskHistoryBatch,
  rollbackTaskHistoryMigration
} from '../services/task-history-store.js'

const BASELINES = [13, 14] as const
const FILES = [
  '04-tasks-table.sql',
  '07-settings-table.sql',
  '08-task-runs-table.sql',
  '09-verification-profiles.sql',
  '10-agent-invocations.sql',
  '11-control-plane-audit.sql',
  '12-durable-run-leases.sql',
  '13-resource-governance.sql',
  '14-workspace-artifacts.sql'
]

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for the N-2 upgrade gate`)
  return value
}

function fileVersion(file: string): number {
  return Number(file.slice(0, 2))
}

function checksum(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex')
}

function statements(sql: string): string[] {
  return sql
    .split('\n')
    .filter(line => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map(value => value.trim())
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
  for (const file of FILES.filter(name => fileVersion(name) <= version)) {
    const sql = await readFile(join(schemaDir, file), 'utf8')
    for (const statement of statements(sql)) await query(statement)
    await execute(
      'INSERT INTO schema_migrations (migration_name, checksum_sha256) VALUES (?, ?)',
      [file, checksum(sql)]
    )
  }
}

async function simulateInterruptedP1Ddl(): Promise<void> {
  const schemaDir = join(__dirname, '..', '..', 'schema')
  const interrupted: Array<[string, number]> = [
    ['18-observability-slo.sql', 2],
    ['20-task-worktrees.sql', 3]
  ]
  for (const [file, appliedStatements] of interrupted) {
    const sql = await readFile(join(schemaDir, file), 'utf8')
    for (const statement of statements(sql).slice(0, appliedStatements)) {
      await query(statement)
    }
  }
}

async function main(): Promise<void> {
  const host = required('AI_FACTORY_MYSQL_HOST')
  const port = Number(required('AI_FACTORY_MYSQL_PORT'))
  const user = required('AI_FACTORY_MYSQL_USER')
  const password = required('AI_FACTORY_MYSQL_PASSWORD')
  const source = process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE || required('AI_FACTORY_MYSQL_DATABASE')
  const admin = await mysql.createConnection({ host, port, user, password })
  const results: Array<Record<string, unknown>> = []
  try {
    for (const baseline of BASELINES) {
      const database = `${source.slice(0, 48)}_upgrade_n2_v${baseline}`
      if (!/^[A-Za-z0-9_]+_upgrade_n2_v(?:13|14)$/.test(database)) {
        throw new Error('Unsafe N-2 scratch database name')
      }
      await admin.query(`DROP DATABASE IF EXISTS \`${database}\``)
      await admin.query(
        `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      )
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
      try {
        await installBaseline(baseline)
        // Model a process death after MySQL implicitly committed selected ALTERs but before the
        // corresponding schema_migrations row was written. Two starters then race for migration;
        // the existing named database lock must serialize them without duplicate ledger writes.
        await simulateInterruptedP1Ddl()
        await Promise.all([runMigrations(), runMigrations()])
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
        await execute("DELETE FROM schema_migrations WHERE migration_name = '18-observability-slo.sql'")
        await runMigrations()
        const redactedOnce = await queryOne<{ error_message: string }>(
          'SELECT error_message FROM agent_invocations WHERE id = ?',
          [invocation.insertId]
        )
        assert.match(redactedOnce?.error_message || '', /^LEGACY_ERROR sha256:[a-f0-9]{64}$/)
        await execute("DELETE FROM schema_migrations WHERE migration_name = '18-observability-slo.sql'")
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
        await execute('UPDATE tasks SET message_count = message_count - 1 WHERE id = ?', [taskId])
        assert.equal(await rollbackTaskHistoryMigration(taskId), true)
        const rolledBack = await sessionManager.getTask(taskId)
        assert.equal(rolledBack?.messages[0].content, `legacy v${baseline}`)
        results.push({
          baseline,
          upgraded: true,
          interruptedDdlRecovery: true,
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
        targetApplicationMigration: 20,
        normalizedHistoryMigration: 15,
        testedBaselines: [...BASELINES],
        results
      },
      null,
      2
    )
  )
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
