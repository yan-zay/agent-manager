import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import mysql from 'mysql2/promise'
import { closeDb, execute, initDb, queryOne } from '../db.js'
import { runMigrations } from '../migrate.js'
import {
  planArtifactGc,
  purgeArtifactTrash,
  runArtifactGc,
  verifyReferencedArtifacts
} from '../services/artifact-retention-service.js'
import { sessionManager } from '../services/session/session-manager.js'
import {
  storeWorkspaceArtifactBuffer,
  workspaceArtifactPath
} from '../services/workspace-artifact-store.js'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for artifact retention integration tests`)
  return value
}

describe('P1 artifact retention and GC', () => {
  let admin: mysql.Connection
  let database: string
  let artifactRoot: string
  let originalArtifacts: string | undefined

  before(async () => {
    const host = required('AI_FACTORY_MYSQL_HOST')
    const port = Number(required('AI_FACTORY_MYSQL_PORT'))
    const user = required('AI_FACTORY_MYSQL_USER')
    const password = required('AI_FACTORY_MYSQL_PASSWORD')
    const source = process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE || required('AI_FACTORY_MYSQL_DATABASE')
    database = `${source.slice(0, 55)}_gc_it`
    if (!/^[A-Za-z0-9_]+_gc_it$/.test(database)) throw new Error('Unsafe GC database')
    admin = await mysql.createConnection({ host, port, user, password })
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``)
    await admin.query(
      `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    )
    artifactRoot = await mkdtemp(join(tmpdir(), 'ai-factory-gc-it-'))
    originalArtifacts = process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = artifactRoot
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
    await admin.end()
    await rm(artifactRoot, { recursive: true, force: true })
    if (originalArtifacts === undefined) delete process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    else process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = originalArtifacts
  })

  it('stages recoverable copies by default and only purges offline-confirmed unreferenced bytes', async () => {
    const task = await sessionManager.createTask('GC fixture', 'retain referenced artifacts')
    const referenced = await storeWorkspaceArtifactBuffer(
      Buffer.from('{"referenced":true}'),
      'application/json',
      1024
    )
    const orphan = await storeWorkspaceArtifactBuffer(
      Buffer.from('{"orphan":true}'),
      'application/json',
      1024
    )
    for (const artifact of [referenced, orphan]) {
      await execute(
        `INSERT INTO content_artifacts
           (sha256, size_bytes, media_type, storage_namespace, last_verified_at)
         VALUES (?, ?, 'application/json', 'sha256', UTC_TIMESTAMP(3))`,
        [artifact.sha256, artifact.sizeBytes]
      )
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
      await utimes(artifact.path, old, old)
    }
    await execute(
      `INSERT INTO task_imported_evidence
         (task_id, evidence_kind, artifact_sha256, internal_integrity, trust_level)
       VALUES (?, 'gc_fixture', ?, 'not_declared', 'imported_untrusted')`,
      [task.id, referenced.sha256]
    )
    const plan = await planArtifactGc(1)
    assert.deepEqual(plan.candidates.map(item => item.sha256), [orphan.sha256])
    const staged = await runArtifactGc({ execute: true, gracePeriodHours: 1 })
    assert.equal(staged.quarantined, 1)
    assert.equal(existsSync(workspaceArtifactPath(orphan.sha256)), true)
    assert.equal(
      existsSync(join(staged.trashPath || '', orphan.sha256)),
      true,
      'default GC must retain both source and recoverable copy'
    )
    await assert.rejects(
      runArtifactGc({ execute: true, purgeTrash: true, gracePeriodHours: 1 }),
      /offlineConfirmed=true/
    )
    const purged = await runArtifactGc({
      execute: true,
      purgeTrash: true,
      offlineConfirmed: true,
      gracePeriodHours: 1
    })
    assert.equal(purged.quarantined, 1)
    assert.equal(existsSync(workspaceArtifactPath(orphan.sha256)), false)
    assert.equal(existsSync(workspaceArtifactPath(referenced.sha256)), true)
    assert.equal(
      await queryOne('SELECT sha256 FROM content_artifacts WHERE sha256 = ?', [orphan.sha256]),
      null
    )
    const verification = await verifyReferencedArtifacts()
    assert.equal(verification.checked, 1)
    assert.deepEqual(verification.failures, [])
    const oldTrash = new Date(Date.now() - 2 * 60 * 60 * 1000)
    await utimes(staged.trashPath || '', oldTrash, oldTrash)
    const trashPurge = await purgeArtifactTrash({ offlineConfirmed: true, olderThanHours: 1 })
    assert.equal(trashPurge.purgedDirectories, 1)
  })
})
