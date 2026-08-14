import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import mysql from 'mysql2/promise'
import request from 'supertest'
import { closeDb, initDb, query, queryOne } from '../db.js'
import { runMigrations } from '../migrate.js'
import tasksRouter from '../routes/tasks.js'
import { attachRequestContext } from '../security/request-context.js'
import { sessionManager } from '../services/session/session-manager.js'
import {
  EVIDENCE_SECTION_NAMES,
  buildEvidenceManifest
} from '../services/evidence-bundle-service.js'
import {
  listTaskHistoryExportLedger,
  listTaskImportedEvidence
} from '../services/task-history-store.js'
import { workspaceArtifactPath } from '../services/workspace-artifact-store.js'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for data lifecycle integration tests`)
  return value
}

describe('P1 data lifecycle integration', () => {
  let admin: mysql.Connection
  let database: string
  let artifactsDir: string
  let app: express.Express
  let previousArtifacts: string | undefined

  before(async () => {
    const host = required('AI_FACTORY_MYSQL_HOST')
    const port = Number(required('AI_FACTORY_MYSQL_PORT'))
    const user = required('AI_FACTORY_MYSQL_USER')
    const password = required('AI_FACTORY_MYSQL_PASSWORD')
    const source = process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE || required('AI_FACTORY_MYSQL_DATABASE')
    database = `${source.slice(0, 51)}_lifecycle_it`
    if (!/^[A-Za-z0-9_]+_lifecycle_it$/.test(database)) throw new Error('Unsafe integration database')
    admin = await mysql.createConnection({ host, port, user, password })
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
      connectionLimit: 4,
      queueLimit: 20,
      acquireTimeoutMs: 5_000
    })
    await runMigrations()
    artifactsDir = await mkdtemp(join(tmpdir(), 'ai-factory-lifecycle-it-'))
    previousArtifacts = process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = artifactsDir
    app = express()
    app.use(express.json({ limit: '8mb' }))
    app.use(attachRequestContext)
    app.use('/tasks', tasksRouter)
  })

  after(async () => {
    await closeDb().catch(() => undefined)
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``).catch(() => undefined)
    await admin.end()
    await rm(artifactsDir, { recursive: true, force: true })
    if (previousArtifacts === undefined) delete process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    else process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = previousArtifacts
  })

  it('rejects a tampered declared bundle with zero rows persisted', async () => {
    const sections = Object.fromEntries(
      EVIDENCE_SECTION_NAMES.map(section => [
        section,
        section === 'task'
          ? { name: 'bad', requirement: 'tampered' }
          : section === 'finalPlan' || section === 'humanApproval'
            ? null
            : section === 'exportMetadata'
              ? {}
              : []
      ])
    )
    const body: Record<string, unknown> = {
      ...sections,
      evidenceManifest: buildEvidenceManifest(sections)
    }
    body.messages = [{ role: 'system', type: 'system', content: 'changed after hashing' }]
    await request(app).post('/tasks/import').send(body).expect(400)
    assert.equal(Number((await queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM tasks'))?.count), 0)
  })

  it('rolls back every database row when a mid-import write fails', async () => {
    await query(
      `CREATE TRIGGER reject_import_history BEFORE INSERT ON task_history_records
       FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected import failure'`
    )
    try {
      await request(app)
        .post('/tasks/import')
        .send({
          task: { name: 'faulted', requirement: 'must not survive' },
          messages: [{ role: 'A', type: 'plan', content: 'external' }]
        })
        .expect(500)
      assert.equal(Number((await queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM tasks'))?.count), 0)
      assert.equal(Number((await queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM task_audit_events'))?.count), 0)
      assert.equal(Number((await queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM content_artifacts'))?.count), 0)
    } finally {
      await query('DROP TRIGGER reject_import_history')
    }
  })

  it('imports atomically while preserving external evidence as untrusted originals', async () => {
    const response = await request(app)
      .post('/tasks/import')
      .send({
        task: {
          name: 'safe import',
          requirement: 'requires fresh local authorization',
          autoExecute: true,
          directExecutionRiskAccepted: true,
          verificationWaiver: { reason: 'external waiver must not become local trust' }
        },
        messages: [{ role: 'A', type: 'plan', content: 'external message' }],
        planVersions: [{ content: 'external plan version' }],
        finalPlan: { content: 'external final plan', adoptedSuggestions: [], rejectedSuggestions: [] },
        humanApproval: { approved: true, timestamp: '2026-01-01T00:00:00.000Z' },
        executionVersions: [{ version: 1, report: 'external execution' }],
        codeReviews: [{ agent: 'B', result: 'external review' }]
      })
      .expect(200)
    const taskId = String(response.body.data.id)
    const task = await sessionManager.getTask(taskId)
    assert.equal(task?.autoExecute, false)
    assert.equal(task?.status, 'plan_ready')
    assert.equal(task?.humanApproval, null)
    assert.equal(task?.verificationWaiver, null)
    assert.deepEqual(task?.executionVersions, [])
    assert.deepEqual(task?.codeReviews, [])
    assert.equal(task?.messages.some(message => message.content === 'external message'), true)
    const importedMessage = task?.messages.find(message => message.content === 'external message')
    assert.equal(importedMessage?.role, 'system')
    assert.equal(importedMessage?.metadata?.provenance, 'imported-history')
    const evidence = await listTaskImportedEvidence(taskId)
    assert.equal(evidence.length, 1)
    assert.equal(evidence[0].trustLevel, 'imported_untrusted')
    assert.equal(evidence[0].internalIntegrity, 'not_declared')
    const recordTrust = await query<{ trust_level: string }>(
      'SELECT trust_level FROM task_history_records WHERE task_id = ? ORDER BY id ASC',
      [taskId]
    )
    assert.equal(recordTrust.some(row => row.trust_level === 'imported_untrusted'), true)

    const exported = await request(app).get(`/tasks/${taskId}/export`).expect(200)
    const exportPath = join(artifactsDir, 'imported-task-export.json')
    await writeFile(exportPath, JSON.stringify(exported.body.data), 'utf8')
    const verified = spawnSync(process.execPath, ['scripts/verify-evidence.mjs', exportPath], {
      cwd: join(__dirname, '..', '..'),
      encoding: 'utf8',
      windowsHide: true
    })
    assert.equal(verified.status, 0, verified.stderr)
    assert.match(verified.stdout, /Evidence internally consistent/)

    const forged = structuredClone(exported.body.data) as Record<string, unknown>
    const forgedMessages = forged.messages as Array<Record<string, unknown>>
    forgedMessages[1].content = 'rewritten while retaining the original history ledger'
    forged.evidenceManifest = buildEvidenceManifest(
      Object.fromEntries(EVIDENCE_SECTION_NAMES.map(section => [section, forged[section]]))
    )
    const forgedPath = join(artifactsDir, 'forged-history-export.json')
    await writeFile(forgedPath, JSON.stringify(forged), 'utf8')
    const forgedVerification = spawnSync(
      process.execPath,
      ['scripts/verify-evidence.mjs', forgedPath],
      { cwd: join(__dirname, '..', '..'), encoding: 'utf8', windowsHide: true }
    )
    assert.notEqual(forgedVerification.status, 0)
    assert.match(forgedVerification.stderr, /task history message payload hash mismatch/)

    await writeFile(workspaceArtifactPath(evidence[0].artifactSha256), 'forged bytes', 'utf8')
    await request(app).get(`/tasks/${taskId}/export`).expect(500)
  })

  it('appends immutable code-review decision and lifecycle revisions without deleting prior hashes', async () => {
    const plan = 'Create an immutable normalized review history fixture.'
    const repository = await mkdtemp(join(artifactsDir, 'normalized-review-repository-'))
    for (const args of [
      ['init', '-b', 'main', repository],
      ['-C', repository, 'config', 'user.email', 'history@example.invalid'],
      ['-C', repository, 'config', 'user.name', 'History Integration']
    ]) {
      const result = spawnSync('git', args, { encoding: 'utf8', windowsHide: true })
      assert.equal(result.status, 0, result.stderr)
    }
    await writeFile(join(repository, 'base.txt'), 'base\n', 'utf8')
    for (const args of [
      ['-C', repository, 'add', 'base.txt'],
      ['-C', repository, 'commit', '-m', 'base']
    ]) {
      const result = spawnSync('git', args, { encoding: 'utf8', windowsHide: true })
      assert.equal(result.status, 0, result.stderr)
    }
    const task = await sessionManager.createTask(
      'normalized review revisions',
      'Preserve every review payload revision for offline export verification',
      undefined,
      false,
      false,
      false,
      'normalized-review-fixture',
      repository,
      'main'
    )
    await sessionManager.saveFinalPlan(task.id, {
      content: plan,
      adoptedSuggestions: [],
      rejectedSuggestions: []
    })
    assert.equal(await sessionManager.transitionStatus(task.id, ['planning'], 'plan_ready'), true)
    assert.equal(
      await sessionManager.saveHumanApproval(
        task.id,
        { approved: true, timestamp: new Date() },
        {
          requestId: `integration:history:approve:${task.id}`,
          actorLabel: 'data-lifecycle-test',
          planContent: plan
        }
      ),
      true
    )
    const runId = await sessionManager.admitTaskRun(task.id, 'execute', 'A', {
      transitionFrom: ['approved'],
      requestId: `integration:history:admit:${task.id}`
    })
    const review = await sessionManager.addCodeReview(task.id, {
      runId,
      workspaceSnapshotId: `sha256:${'a'.repeat(64)}`,
      agent: 'B',
      version: 1,
      issues: [
        {
          severity: 'major',
          file: 'src/example.ts',
          description: 'Decision evidence must remain append-only',
          suggestion: 'Persist a revision instead of rewriting the row'
        }
      ],
      suggestions: [],
      overallAssessment: 'Requires an explicit decision'
    })
    assert.equal(
      await sessionManager.pauseTaskRunForReview(task.id, runId, {
        iterations: 1,
        converged: false,
        paused: true,
        reason: 'normalized-history-test'
      }),
      true
    )
    const issueId = review.issues[0].id
    assert.ok(issueId)
    const initialLedger = (await listTaskHistoryExportLedger(task.id)).records.filter(
      record => record.kind === 'code_review'
    )
    assert.equal(initialLedger.length, 1)
    assert.equal(initialLedger[0].logicalId, review.id)
    const originalId = initialLedger[0].id
    const originalPayloadSha256 = initialLedger[0].payloadSha256

    let deleteGuardInstalled = false
    try {
      await query(
        `CREATE TRIGGER forbid_normalized_review_delete BEFORE DELETE ON task_history_records
         FOR EACH ROW SIGNAL SQLSTATE '45000'
         SET MESSAGE_TEXT = 'normalized review history must be append-only'`
      )
      deleteGuardInstalled = true
      await sessionManager.updateIssueDecisionById(
        task.id,
        review.id,
        issueId,
        'adopted',
        'Implement the reviewed change and preserve this decision evidence'
      )
      let folded = await sessionManager.getTask(task.id)
      assert.equal(folded?.codeReviews.length, 1)
      assert.equal(folded?.codeReviews[0].id, review.id)
      assert.equal(folded?.codeReviews[0].issues[0].decision, 'adopted')

      const decisionLedger = (await listTaskHistoryExportLedger(task.id)).records.filter(
        record => record.kind === 'code_review'
      )
      assert.equal(decisionLedger.length, 2)
      assert.deepEqual(decisionLedger.map(record => record.logicalId), [review.id, review.id])
      assert.equal(decisionLedger[0].id, originalId)
      assert.equal(decisionLedger[0].payloadSha256, originalPayloadSha256)

      await sessionManager.reconcileCodeReviews(task.id, reviews =>
        reviews.map(candidate =>
          candidate.id === review.id
            ? {
                ...candidate,
                invalidatedAt: new Date(),
                invalidatedReason: 'workspace_snapshot_changed'
              }
            : candidate
        )
      )
      folded = await sessionManager.getTask(task.id)
      assert.equal(folded?.codeReviews.length, 1)
      assert.equal(folded?.codeReviews[0].issues[0].decision, 'adopted')
      assert.equal(folded?.codeReviews[0].invalidatedReason, 'workspace_snapshot_changed')

      const exported = await request(app).get(`/tasks/${task.id}/export`).expect(200)
      const exportLedger = (
        exported.body.data.task.historyLedger.records as Array<{
          id: string
          kind: string
          logicalId?: string
          payloadSha256: string
        }>
      ).filter(record => record.kind === 'code_review')
      assert.equal(exported.body.data.codeReviews.length, 1)
      assert.equal(exported.body.data.codeReviews[0].invalidatedReason, 'workspace_snapshot_changed')
      assert.equal(exportLedger.length, 3)
      assert.deepEqual(exportLedger.map(record => record.logicalId), [review.id, review.id, review.id])
      assert.equal(exportLedger[0].id, originalId)
      assert.equal(exportLedger[0].payloadSha256, originalPayloadSha256)
      assert.equal(new Set(exportLedger.map(record => record.id)).size, 3)
      assert.equal(new Set(exportLedger.map(record => record.payloadSha256)).size, 3)

      await sessionManager.reconcileCodeReviews(task.id, reviews =>
        reviews.filter(candidate => candidate.id !== review.id)
      )
      folded = await sessionManager.getTask(task.id)
      assert.deepEqual(folded?.codeReviews, [])

      const tombstoneExport = await request(app).get(`/tasks/${task.id}/export`).expect(200)
      const tombstoneLedger = (
        tombstoneExport.body.data.task.historyLedger.records as Array<{
          id: string
          kind: string
          logicalId?: string
          payload: Record<string, unknown>
          payloadSha256: string
        }>
      ).filter(record => record.kind === 'code_review')
      assert.deepEqual(tombstoneExport.body.data.codeReviews, [])
      assert.equal(tombstoneLedger.length, 4)
      assert.deepEqual(
        tombstoneLedger.map(record => record.logicalId),
        [review.id, review.id, review.id, review.id]
      )
      assert.deepEqual(tombstoneLedger[3].payload, {
        __aiFactoryTaskHistoryTombstone: {
          version: 1,
          kind: 'code_review_removed',
          logicalId: review.id
        }
      })

      const exportPath = join(artifactsDir, 'review-revisions-and-tombstone-export.json')
      await writeFile(exportPath, JSON.stringify(tombstoneExport.body.data), 'utf8')
      const verified = spawnSync(process.execPath, ['scripts/verify-evidence.mjs', exportPath], {
        cwd: join(__dirname, '..', '..'),
        encoding: 'utf8',
        windowsHide: true
      })
      assert.equal(verified.status, 0, verified.stderr)
      assert.match(
        verified.stdout,
        new RegExp(
          `task history records: ${tombstoneExport.body.data.task.historyLedger.records.length}`
        )
      )

      // Race a new immutable revision against several complete exports. The task-row snapshot
      // boundary must yield either the full tombstone state or the full restored revision state;
      // every returned package must remain independently verifiable.
      const concurrentExports = Array.from({ length: 1 }, () =>
        request(app).get(`/tasks/${task.id}/export`).expect(200)
      )
      const restoreRevision = sessionManager.reconcileCodeReviews(task.id, () => [
        {
          ...review,
          overallAssessment: 'restored after tombstone',
          invalidatedAt: undefined,
          invalidatedReason: undefined
        }
      ])
      const [concurrentResponses] = await Promise.all([
        Promise.all(concurrentExports),
        restoreRevision
      ])
      for (const [index, response] of concurrentResponses.entries()) {
        const concurrentPath = join(artifactsDir, `concurrent-history-export-${index}.json`)
        await writeFile(concurrentPath, JSON.stringify(response.body.data), 'utf8')
        const concurrentVerification = spawnSync(
          process.execPath,
          ['scripts/verify-evidence.mjs', concurrentPath],
          { cwd: join(__dirname, '..', '..'), encoding: 'utf8', windowsHide: true }
        )
        assert.equal(concurrentVerification.status, 0, concurrentVerification.stderr)
      }

      const forged = structuredClone(tombstoneExport.body.data) as Record<string, unknown>
      const forgedTask = forged.task as Record<string, unknown>
      const forgedHistoryLedger = forgedTask.historyLedger as {
        records: Array<{ kind: string; payload: Record<string, unknown> }>
      }
      const historicalReview = forgedHistoryLedger.records.find(
        record => record.kind === 'code_review'
      )
      assert.ok(historicalReview)
      historicalReview.payload.overallAssessment = 'tampered historical review payload'
      forged.evidenceManifest = buildEvidenceManifest(
        Object.fromEntries(EVIDENCE_SECTION_NAMES.map(section => [section, forged[section]]))
      )
      const forgedPath = join(artifactsDir, 'forged-historical-review-export.json')
      await writeFile(forgedPath, JSON.stringify(forged), 'utf8')
      const forgedVerification = spawnSync(
        process.execPath,
        ['scripts/verify-evidence.mjs', forgedPath],
        { cwd: join(__dirname, '..', '..'), encoding: 'utf8', windowsHide: true }
      )
      assert.notEqual(forgedVerification.status, 0)
      assert.match(forgedVerification.stderr, /task history code_review payload hash mismatch/)
    } finally {
      if (deleteGuardInstalled) await query('DROP TRIGGER forbid_normalized_review_delete')
    }
  })
})
