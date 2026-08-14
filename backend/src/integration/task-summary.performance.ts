import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import mysql from 'mysql2/promise'
import request from 'supertest'
import { closeDb, execute, initDb } from '../db.js'
import { runMigrations } from '../migrate.js'
import tasksRouter from '../routes/tasks.js'
import { sessionManager } from '../services/session/session-manager.js'
import { canonicalJson, sha256 } from '../services/task-audit-service.js'
import { WorkspaceArtifactWriter } from '../services/workspace-artifact-store.js'

const MESSAGE_COUNT = 10_000
const ARTIFACT_BYTES = 100 * 1024 * 1024
const SAMPLE_COUNT = 50
const P95_TARGET_MS = 300

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for the P1 performance gate`)
  return value
}

async function main(): Promise<void> {
  const host = env('AI_FACTORY_MYSQL_HOST')
  const port = Number(env('AI_FACTORY_MYSQL_PORT'))
  const user = env('AI_FACTORY_MYSQL_USER')
  const password = env('AI_FACTORY_MYSQL_PASSWORD')
  const sourceDatabase = process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE || env('AI_FACTORY_MYSQL_DATABASE')
  const database = `${sourceDatabase.slice(0, 54)}_perf_p1`
  if (!/^[A-Za-z0-9_]+_perf_p1$/.test(database)) throw new Error('Unsafe benchmark database name')
  const artifactsDir = await mkdtemp(join(tmpdir(), 'ai-factory-p1-perf-'))
  const previousArtifactDir = process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
  process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = artifactsDir
  const admin = await mysql.createConnection({ host, port, user, password })
  try {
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
      connectionLimit: 5,
      queueLimit: 20,
      acquireTimeoutMs: 5_000
    })
    await runMigrations()
    const task = await sessionManager.createTask('P1 performance gate', 'normalized history benchmark')
    const taskId = task.id
    const rows: unknown[] = []
    for (let index = 2; index <= MESSAGE_COUNT; index++) {
      const payload = canonicalJson({
        id: `benchmark-message-${index}`,
        role: 'system',
        type: 'system',
        content: `benchmark ${index}`,
        timestamp: '2026-01-01T00:00:00.000Z'
      })
      rows.push([
        taskId,
        'message',
        index,
        `benchmark-message-${index}`,
        payload,
        sha256(payload),
        'local'
      ])
      if (rows.length === 250 || index === MESSAGE_COUNT) {
        const placeholders = rows.map(() => '(?, ?, ?, ?, CAST(? AS JSON), NULL, ?, ?)').join(',')
        await execute(
          `INSERT INTO task_history_records
             (task_id, record_kind, sequence_no, logical_id, inline_payload, artifact_sha256,
              payload_sha256, trust_level) VALUES ${placeholders}`,
          rows.flat() as never[]
        )
        rows.length = 0
      }
    }
    await execute('UPDATE tasks SET message_count = ? WHERE id = ?', [MESSAGE_COUNT, taskId])

    // A valid 100 MiB JSON string is streamed to CAS; it is linked as an execution record without
    // ever being parsed by the summary endpoint.
    const writer = new WorkspaceArtifactWriter('application/json', ARTIFACT_BYTES)
    await writer.initialize()
    await writer.write(Buffer.from('"'))
    const chunk = Buffer.alloc(1024 * 1024, 0x61)
    let remaining = ARTIFACT_BYTES - 2
    while (remaining > 0) {
      const length = Math.min(remaining, chunk.length)
      await writer.write(chunk.subarray(0, length))
      remaining -= length
    }
    await writer.write(Buffer.from('"'))
    const artifact = await writer.finish()
    assert.equal(artifact.sizeBytes, ARTIFACT_BYTES)
    await execute(
      `INSERT INTO content_artifacts
         (sha256, size_bytes, media_type, storage_namespace, last_verified_at)
       VALUES (?, ?, 'application/json', 'sha256', UTC_TIMESTAMP(3))`,
      [artifact.sha256, artifact.sizeBytes]
    )
    await execute(
      `INSERT INTO task_history_records
         (task_id, record_kind, sequence_no, inline_payload, artifact_sha256, payload_sha256,
          trust_level)
       VALUES (?, 'execution_version', 1, NULL, ?, ?, 'local')`,
      [taskId, artifact.sha256, artifact.sha256]
    )
    await execute('UPDATE tasks SET execution_version_count = 1 WHERE id = ?', [taskId])

    const app = express()
    app.use('/tasks', tasksRouter)
    await request(app).get('/tasks?summary=true&limit=20').expect(200)
    const samples: number[] = []
    for (let index = 0; index < SAMPLE_COUNT; index++) {
      const started = performance.now()
      const response = await request(app).get('/tasks?summary=true&limit=20').expect(200)
      samples.push(performance.now() - started)
      assert.equal(response.body.data.tasks[0]._summary.messageCount, MESSAGE_COUNT)
    }
    samples.sort((left, right) => left - right)
    const percentile = (p: number): number => samples[Math.ceil(p * samples.length) - 1]
    const report = {
      format: 'ai-factory-task-summary-performance-v1',
      messageCount: MESSAGE_COUNT,
      artifactBytes: ARTIFACT_BYTES,
      samples: SAMPLE_COUNT,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      p99Ms: percentile(0.99),
      targetP95Ms: P95_TARGET_MS,
      passed: percentile(0.95) <= P95_TARGET_MS
    }
    console.log(JSON.stringify(report, null, 2))
    assert.ok(report.passed, `task summary p95 ${report.p95Ms.toFixed(2)}ms exceeded 300ms`)
  } finally {
    await closeDb().catch(() => undefined)
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``).catch(() => undefined)
    await admin.end()
    await rm(artifactsDir, { recursive: true, force: true })
    if (previousArtifactDir === undefined) delete process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    else process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = previousArtifactDir
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
