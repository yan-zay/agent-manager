import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import mysql from 'mysql2/promise'
import { closeDb, execute, initDb } from '../db.js'
import { runMigrations } from '../migrate.js'
import {
  createDataBackup,
  runRestoreDrill,
  verifyDataBackup
} from '../services/data-backup-service.js'
import { sessionManager } from '../services/session/session-manager.js'
import { storeWorkspaceArtifactBuffer } from '../services/workspace-artifact-store.js'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for backup/restore integration tests`)
  return value
}

describe('P1 backup and restore drill', () => {
  let admin: mysql.Connection
  let database: string
  let restoredDatabase: string
  let scratch: string
  let artifacts: string
  let backupPath: string
  let restoredArtifacts: string
  let originalDatabase: string
  let originalArtifacts: string | undefined

  before(async () => {
    const host = required('AI_FACTORY_MYSQL_HOST')
    const port = Number(required('AI_FACTORY_MYSQL_PORT'))
    const user = required('AI_FACTORY_MYSQL_USER')
    const password = required('AI_FACTORY_MYSQL_PASSWORD')
    originalDatabase = required('AI_FACTORY_MYSQL_DATABASE')
    const source = process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE || originalDatabase
    database = `${source.slice(0, 53)}_backup_it`
    restoredDatabase = `${database.slice(0, 48)}_restore_drill`
    if (!/^[A-Za-z0-9_]+_backup_it$/.test(database)) throw new Error('Unsafe backup test database')
    if (!/^[A-Za-z0-9_]+_restore_drill$/.test(restoredDatabase)) {
      throw new Error('Unsafe restore test database')
    }
    admin = await mysql.createConnection({ host, port, user, password })
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``)
    await admin.query(`DROP DATABASE IF EXISTS \`${restoredDatabase}\``)
    await admin.query(
      `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    )
    scratch = await mkdtemp(join(tmpdir(), 'ai-factory-backup-it-'))
    artifacts = join(scratch, 'source-artifacts')
    backupPath = join(scratch, 'backup')
    restoredArtifacts = join(scratch, 'restored-artifacts')
    originalArtifacts = process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    process.env.AI_FACTORY_MYSQL_DATABASE = database
    process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = artifacts
    initDb({
      host,
      port,
      database,
      user,
      password,
      connectionLimit: 4,
      queueLimit: 20,
      acquireTimeoutMs: 5_000
    })
    await runMigrations()
  })

  after(async () => {
    await closeDb().catch(() => undefined)
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``).catch(() => undefined)
    await admin.query(`DROP DATABASE IF EXISTS \`${restoredDatabase}\``).catch(() => undefined)
    await admin.end()
    await rm(scratch, { recursive: true, force: true })
    process.env.AI_FACTORY_MYSQL_DATABASE = originalDatabase
    if (originalArtifacts === undefined) delete process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    else process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = originalArtifacts
  })

  it('creates a verified backup and restores it into new isolated targets within the SLO', async () => {
    const task = await sessionManager.createTask('backup fixture', 'restore every trusted byte')
    const artifact = await storeWorkspaceArtifactBuffer(
      Buffer.from('{"backup":"original bytes"}'),
      'application/json',
      1024
    )
    await execute(
      `INSERT INTO content_artifacts
         (sha256, size_bytes, media_type, storage_namespace, last_verified_at)
         VALUES (?, ?, 'application/json', 'sha256', UTC_TIMESTAMP(3))`,
      [artifact.sha256, artifact.sizeBytes]
    )
    await execute(
      `INSERT INTO task_imported_evidence
         (task_id, evidence_kind, artifact_sha256, internal_integrity, trust_level)
       VALUES (?, 'backup_fixture', ?, 'not_declared', 'imported_untrusted')`,
      [task.id, artifact.sha256]
    )

    const backup = await createDataBackup(backupPath)
    const verified = await verifyDataBackup(backupPath)
    assert.equal(verified.rootSha256, backup.manifest.rootSha256)
    assert.equal(verified.artifacts.some(item => item.sha256 === artifact.sha256), true)
    const restored = await runRestoreDrill({ backupPath, scratchRoot: scratch })
    restoredDatabase = restored.restoredDatabase
    restoredArtifacts = restored.artifactsPath
    const [taskRows] = await admin.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS count FROM \`${restoredDatabase}\`.tasks`
    )
    assert.equal(Number(taskRows[0].count), 1)
    assert.deepEqual(
      await readFile(join(restoredArtifacts, artifact.sha256.slice(0, 2), artifact.sha256)),
      Buffer.from('{"backup":"original bytes"}')
    )
    const report = {
      format: 'ai-factory-restore-drill-v1',
      rpoHours: restored.rpoHours,
      rtoMinutes: restored.rtoMinutes,
      targetRpoHours: 24,
      targetRtoMinutes: 60,
      passed: restored.passed,
      manifestRootSha256: verified.rootSha256
    }
    console.log(JSON.stringify(report, null, 2))
    assert.equal(report.passed, true)
  })

  it('fails closed and removes staging when the database snapshot references missing CAS bytes', async () => {
    const missingHash = 'f'.repeat(64)
    await execute(
      `INSERT INTO content_artifacts
         (sha256, size_bytes, media_type, storage_namespace, last_verified_at)
       VALUES (?, 7, 'application/octet-stream', 'sha256', UTC_TIMESTAMP(3))`,
      [missingHash]
    )
    const failedTarget = join(scratch, 'backup-missing-artifact')
    await assert.rejects(createDataBackup(failedTarget), /ENOENT|no such file/i)
    await assert.rejects(access(failedTarget))
  })
})
