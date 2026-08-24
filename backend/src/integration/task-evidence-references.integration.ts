import '../env.js'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import express from 'express'
import mysql from 'mysql2/promise'
import request from 'supertest'
import { closeDb, execute, initDb, query, withTransaction } from '../db.js'
import { runMigrations } from '../migrate.js'
import { evidenceReferencesRouter } from '../routes/evidence-references.js'
import { attachRequestContext } from '../security/request-context.js'
import type { ExecutionVersion, VerificationResult } from '../types/session.js'
import {
  appendTaskAuditEventWithClient,
  canonicalJson,
  sha256
} from '../services/task-audit-service.js'
import { replaceTaskDependencies } from '../services/task-dependency-service.js'
import {
  TaskEvidenceReferenceConflictError,
  assertTaskEvidenceReferencesValidWithClient,
  computeHumanAcceptanceEvidenceRoot,
  replaceTaskEvidenceReferences,
  replaceTaskEvidenceReferencesWithClient
} from '../services/task-evidence-reference-service.js'
import { registerBuiltinProviders } from '../services/agent/provider-registry.js'
import { SessionManager } from '../services/session/session-manager.js'
import { appendTaskHistoryRecordWithClient } from '../services/task-history-store.js'
import { storeWorkspaceArtifactBuffer } from '../services/workspace-artifact-store.js'
import {
  computeWorkspaceSnapshotId,
  type WorkspaceArtifactRef,
  type WorkspaceSnapshotManifest
} from '../services/workspace-snapshot-service.js'
import {
  createIntegrationFixture,
  integrationDatabaseName,
  removeIntegrationFixture
} from './integration-fixture.js'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for evidence reference integration tests`)
  return value
}

interface AcceptedTaskFixture {
  taskId: string
  runId: string
  acceptanceEventId: string
  acceptancePayloadJson: string
}

describe('local reusable task evidence references', () => {
  let admin: mysql.Connection
  let database: string
  let artifactRoot: string
  let previousArtifactRoot: string | undefined
  let app: express.Express

  before(async () => {
    const host = required('AI_FACTORY_MYSQL_HOST')
    const port = Number(required('AI_FACTORY_MYSQL_PORT'))
    const user = required('AI_FACTORY_MYSQL_USER')
    const password = required('AI_FACTORY_MYSQL_PASSWORD')
    database = integrationDatabaseName('task_evidence_references')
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
      connectionLimit: 6,
      queueLimit: 20,
      acquireTimeoutMs: 5_000
    })
    await runMigrations()
    artifactRoot = await createIntegrationFixture('task_evidence_references')
    previousArtifactRoot = process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = artifactRoot

    app = express()
    app.use(express.json())
    app.use(attachRequestContext)
    app.use('/api/v1/evidence', evidenceReferencesRouter)
  })

  after(async () => {
    await closeDb().catch(() => undefined)
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``).catch(() => undefined)
    await admin.end().catch(() => undefined)
    await removeIntegrationFixture(artifactRoot).catch(() => undefined)
    if (previousArtifactRoot === undefined) delete process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    else process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = previousArtifactRoot
  })

  async function createTask(name: string, status = 'planning'): Promise<string> {
    const result = await execute(
      `INSERT INTO tasks
       (name, requirement, status, auto_execute, ultracode, workflow, project_name, project_path,
        branch, messages, plan_versions, execution_versions, code_reviews,
        history_storage_version, message_count, plan_version_count,
        execution_version_count, code_review_count)
       VALUES (?, ?, ?, 0, 0, 0, ?, ?, 'main', JSON_ARRAY(), JSON_ARRAY(), JSON_ARRAY(),
               JSON_ARRAY(), 1, 0, 0, 0, 0)`,
      [name, `${name} requirement`, status, name, `C:\\${name}`]
    )
    return String(result.insertId)
  }

  async function storeRef(
    bytes: Buffer,
    mediaType: WorkspaceArtifactRef['mediaType']
  ): Promise<WorkspaceArtifactRef> {
    const stored = await storeWorkspaceArtifactBuffer(bytes, mediaType, 1024 * 1024)
    return { sha256: stored.sha256, sizeBytes: stored.sizeBytes, mediaType }
  }

  async function createAcceptedTask(name: string): Promise<AcceptedTaskFixture> {
    const taskId = await createTask(name)
    const run = await execute(
      `INSERT INTO task_runs (task_id, run_type, status, agent_role, result, completed_at)
       VALUES (?, 'execute', 'completed', 'A', JSON_OBJECT('acceptedFixture', true), UTC_TIMESTAMP(3))`,
      [taskId]
    )
    const runId = String(run.insertId)
    const binaryDiff = await storeRef(Buffer.from('diff --git a/a b/a\n', 'utf8'), 'application/vnd.git.diff')
    const nameStatus = await storeRef(Buffer.from('M\0a\0', 'utf8'), 'application/octet-stream')
    const infoExclude = await storeRef(Buffer.from('# local excludes\n', 'utf8'), 'application/octet-stream')
    const ignoredPaths = await storeRef(Buffer.alloc(0), 'application/octet-stream')
    const baseCommit = '1'.repeat(40)
    const headCommit = '2'.repeat(40)
    const policySha256 = sha256(
      canonicalJson({
        mode: 'git-exclude-standard-v1',
        policyId: 'control-plane-git-standard-ignored-exclusion-v1',
        contentTreatment: 'excluded-by-bound-policy',
        sources: [
          {
            kind: 'git-info-exclude',
            identifier: '.git/info/exclude',
            artifact: infoExclude
          }
        ]
      })
    )
    const statusSha256 = sha256('stable-status')
    const manifest: WorkspaceSnapshotManifest = {
      format: 'ai-factory-workspace-snapshot-v3',
      algorithm: 'sha256',
      baseCommit,
      headCommit,
      runId,
      tracked: {
        binaryDiffSha256: binaryDiff.sha256,
        nameStatusSha256: nameStatus.sha256,
        binaryDiffArtifact: binaryDiff,
        nameStatusArtifact: nameStatus,
        changes: [{ status: 'M', paths: ['a'] }]
      },
      ignoredPolicy: {
        mode: 'git-exclude-standard-v1',
        policyId: 'control-plane-git-standard-ignored-exclusion-v1',
        policySha256,
        contentTreatment: 'excluded-by-bound-policy',
        sources: [
          {
            kind: 'git-info-exclude',
            identifier: '.git/info/exclude',
            artifact: infoExclude
          }
        ],
        ignoredPathsArtifact: ignoredPaths,
        ignoredPathCount: 0
      },
      untracked: [],
      workspaceArtifactBytes:
        binaryDiff.sizeBytes + nameStatus.sizeBytes + infoExclude.sizeBytes + ignoredPaths.sizeBytes,
      stability: {
        headBefore: headCommit,
        headAfter: headCommit,
        statusBeforeSha256: statusSha256,
        statusAfterSha256: statusSha256
      },
      complete: true,
      errors: []
    }
    const workspaceSnapshotId = computeWorkspaceSnapshotId(manifest)
    if (!workspaceSnapshotId) throw new Error('integration workspace manifest is invalid')
    const profileSha256 = '3'.repeat(64)
    const verification: VerificationResult[] = [
      {
        name: 'fixture test',
        passed: true,
        output: 'ok',
        duration: 1,
        required: true,
        command: 'npm test',
        workspaceSnapshotId,
        profileSha256,
        profileVersion: '1'
      }
    ]
    const execution: ExecutionVersion = {
      version: 1,
      runId,
      diff: 'diff --git a/a b/a',
      tests: 'fixture test: PASS',
      changedFiles: 'M a',
      baseCommit,
      headCommit,
      workspaceSnapshotId,
      workspaceSnapshotManifest: manifest,
      verificationResults: verification,
      report: 'local accepted fixture',
      author: 'A',
      timestamp: new Date()
    }
    // Normalized history canonicalizes nested object keys before SessionManager reloads the
    // execution. Human acceptance hashes that reloaded verification representation.
    const persistedVerification = JSON.parse(canonicalJson(verification)) as VerificationResult[]
    await withTransaction(async client => {
      await appendTaskHistoryRecordWithClient(client, {
        taskId,
        kind: 'execution_version',
        payload: execution,
        trustLevel: 'local'
      })
      const unique = new Map(
        [binaryDiff, nameStatus, infoExclude, ignoredPaths].map(ref => [ref.sha256, ref] as const)
      )
      for (const ref of unique.values()) {
        await client.execute(
          `INSERT INTO task_workspace_artifacts (task_id, sha256, size_bytes, first_run_id)
           VALUES (?, ?, ?, ?)`,
          [taskId, ref.sha256, ref.sizeBytes, runId]
        )
      }
      const evidenceRootSha256 = computeHumanAcceptanceEvidenceRoot({
        runId,
        executionVersion: 1,
        workspaceSnapshotId,
        guidanceId: null,
        reviewers: ['B', 'C'],
        verificationProfileSha256: profileSha256,
        verificationProfileVersion: '1',
        verification: persistedVerification
      })
      await client.execute("UPDATE tasks SET status = 'completed' WHERE id = ?", [taskId])
      const payload = {
        actorLabel: 'integration-human',
        evidenceRootSha256,
        executionVersion: 1,
        workspaceSnapshotId,
        guidanceId: null,
        reviewers: ['B', 'C'],
        verificationProfileSha256: profileSha256,
        verificationProfileVersion: '1'
      }
      const acceptanceEventId = await appendTaskAuditEventWithClient(client, {
        taskId,
        runId,
        eventType: 'task.human_accepted',
        actorType: 'human',
        requestId: `accept-${taskId}`,
        payload
      })
      assert.ok(acceptanceEventId)
    })
    const acceptance = await query<{ id: string | number; payload: unknown }>(
      `SELECT id, payload FROM task_audit_events
        WHERE task_id = ? AND event_type = 'task.human_accepted'`,
      [taskId]
    )
    return {
      taskId,
      runId,
      acceptanceEventId: String(acceptance[0].id),
      acceptancePayloadJson: canonicalJson(
        typeof acceptance[0].payload === 'string'
          ? JSON.parse(acceptance[0].payload)
          : acceptance[0].payload
      )
    }
  }

  it('migrates fresh MySQL and exposes only fully validated context-only references', async () => {
    const table = await query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = DATABASE() AND table_name = 'task_evidence_references'`
    )
    assert.equal(table.length, 1)

    const upstream = await createAcceptedTask('evidence-upstream')
    const downstream = await createTask('evidence-downstream')
    await replaceTaskDependencies({
      taskId: downstream,
      dependencyTaskIds: [upstream.taskId],
      actorLabel: 'integration-human',
      requestId: 'declare-evidence-dependency'
    })

    const replaced = await request(app)
      .put(`/api/v1/evidence/tasks/${downstream}/references`)
      .set('x-request-id', 'replace-evidence-reference')
      .send({ upstreamTaskIds: [upstream.taskId] })
      .expect(200)
    assert.equal(replaced.body.data.referenceCount, 1)
    assert.equal(replaced.body.data.usageScope, 'context_only')
    assert.deepEqual(replaced.body.data.inheritedAuthorities, {
      executionAuthorization: false,
      verificationWaiver: false,
      reviewerApproval: false,
      humanAcceptance: false
    })
    assert.equal(replaced.body.data.references[0].upstreamRunId, upstream.runId)
    assert.equal(
      replaced.body.data.references[0].acceptanceAuditEventId,
      upstream.acceptanceEventId
    )
    assert.match(replaced.body.data.references[0].bindingSha256, /^[a-f0-9]{64}$/)

    const listed = await request(app)
      .get(`/api/v1/evidence/tasks/${downstream}/references`)
      .expect(200)
    assert.equal(listed.body.data.validated, true)
    await assert.doesNotReject(
      withTransaction(client => assertTaskEvidenceReferencesValidWithClient(client, downstream))
    )

    await execute(
      `INSERT INTO task_authorizations
       (task_id, authorization_type, actor_type, actor_label, request_id, policy_version,
        risk_acknowledged, plan_sha256, metadata)
       VALUES (?, 'plan_approval', 'human', 'integration-human', 'freeze-reference', '1',
               0, ?, JSON_OBJECT())`,
      [downstream, '4'.repeat(64)]
    )
    await assert.rejects(
      replaceTaskEvidenceReferences({
        taskId: downstream,
        upstreamTaskIds: [],
        actorLabel: 'integration-human',
        requestId: 'forbidden-after-authorization'
      }),
      /immutable after.*authorization/
    )

    // The downstream owns both the dependency edge and reference. Cascading task removal must
    // delete both without weakening the upstream RESTRICT boundary.
    await execute('DELETE FROM tasks WHERE id = ?', [downstream])
    const removedReferences = await query<{ count: string | number }>(
      'SELECT COUNT(*) AS count FROM task_evidence_references WHERE task_id = ?',
      [downstream]
    )
    assert.equal(Number(removedReferences[0].count), 0)
  })

  it('rejects undeclared and imported_untrusted evidence without trust promotion', async () => {
    const local = await createAcceptedTask('undeclared-upstream')
    const target = await createTask('undeclared-downstream')
    await assert.rejects(
      replaceTaskEvidenceReferences({
        taskId: target,
        upstreamTaskIds: [local.taskId],
        actorLabel: 'integration-human',
        requestId: 'undeclared-reference'
      }),
      /not a declared dependency/
    )

    const imported = await createAcceptedTask('imported-upstream')
    const importedTarget = await createTask('imported-downstream')
    await replaceTaskDependencies({
      taskId: importedTarget,
      dependencyTaskIds: [imported.taskId],
      actorLabel: 'integration-human',
      requestId: 'declare-imported-dependency'
    })
    await execute(
      `UPDATE task_history_records SET trust_level = 'imported_untrusted'
        WHERE task_id = ? AND record_kind = 'execution_version'`,
      [imported.taskId]
    )
    await assert.rejects(
      replaceTaskEvidenceReferences({
        taskId: importedTarget,
        upstreamTaskIds: [imported.taskId],
        actorLabel: 'integration-human',
        requestId: 'reject-imported-reference'
      }),
      (error: unknown) =>
        error instanceof TaskEvidenceReferenceConflictError &&
        /imported_untrusted/.test(error.message)
    )
  })

  it('fails closed on audit drift and rolls every reference write back with its audit event', async () => {
    const upstream = await createAcceptedTask('rollback-upstream')
    const downstream = await createTask('rollback-downstream')
    await replaceTaskDependencies({
      taskId: downstream,
      dependencyTaskIds: [upstream.taskId],
      actorLabel: 'integration-human',
      requestId: 'declare-rollback-dependency'
    })
    await replaceTaskEvidenceReferences({
      taskId: downstream,
      upstreamTaskIds: [upstream.taskId],
      actorLabel: 'integration-human',
      requestId: 'initial-reference'
    })

    await assert.rejects(
      withTransaction(async client => {
        await replaceTaskEvidenceReferencesWithClient(client, {
          taskId: downstream,
          upstreamTaskIds: [],
          actorLabel: 'integration-human',
          requestId: 'injected-rollback'
        })
        throw new Error('injected failure after reference and audit writes')
      }),
      /injected failure/
    )
    const surviving = await query<{ count: string | number }>(
      'SELECT COUNT(*) AS count FROM task_evidence_references WHERE task_id = ?',
      [downstream]
    )
    const rolledBackAudit = await query<{ count: string | number }>(
      `SELECT COUNT(*) AS count FROM task_audit_events
        WHERE task_id = ? AND request_id = 'injected-rollback'`,
      [downstream]
    )
    assert.equal(Number(surviving[0].count), 1)
    assert.equal(Number(rolledBackAudit[0].count), 0)

    await replaceTaskDependencies({
      taskId: downstream,
      dependencyTaskIds: [],
      actorLabel: 'integration-human',
      requestId: 'remove-reference-dependency'
    })
    await assert.rejects(
      withTransaction(client => assertTaskEvidenceReferencesValidWithClient(client, downstream)),
      /no longer backed by a completed declared dependency/
    )
    await replaceTaskDependencies({
      taskId: downstream,
      dependencyTaskIds: [upstream.taskId],
      actorLabel: 'integration-human',
      requestId: 'restore-reference-dependency'
    })
    await assert.doesNotReject(
      withTransaction(client => assertTaskEvidenceReferencesValidWithClient(client, downstream))
    )

    const plan = 'Use the referenced evidence only as context; verify this task independently.'
    await execute(
      `UPDATE tasks SET status = 'approved', final_plan = ? WHERE id = ?`,
      [
        JSON.stringify({ content: plan, adoptedSuggestions: [], rejectedSuggestions: [] }),
        downstream
      ]
    )
    await execute(
      `INSERT INTO task_authorizations
       (task_id, authorization_type, actor_type, actor_label, request_id, policy_version,
        risk_acknowledged, plan_sha256, metadata)
       VALUES (?, 'plan_approval', 'human', 'integration-human', 'admit-reference-run', '1',
               0, ?, JSON_OBJECT())`,
      [downstream, sha256(plan)]
    )
    registerBuiltinProviders()
    const manager = new SessionManager()
    const admittedRunId = await manager.admitTaskRun(downstream, 'execute', 'A', {
      transitionFrom: ['approved'],
      requestId: 'evidence-reference-run-admission'
    })
    await assert.doesNotReject(manager.assertAdmittedExecutionRun(downstream, admittedRunId))

    await execute(
      'UPDATE task_audit_events SET payload = JSON_SET(payload, ?, ?) WHERE id = ?',
      ['$.evidenceRootSha256', '0'.repeat(64), upstream.acceptanceEventId]
    )
    await assert.rejects(
      withTransaction(client => assertTaskEvidenceReferencesValidWithClient(client, downstream)),
      /payload hash has drifted/
    )
    await assert.rejects(
      manager.assertAdmittedExecutionRun(downstream, admittedRunId),
      /payload hash has drifted/
    )
    await request(app)
      .get(`/api/v1/evidence/tasks/${downstream}/references`)
      .expect(409)

    await execute('UPDATE task_audit_events SET payload = CAST(? AS JSON) WHERE id = ?', [
      upstream.acceptancePayloadJson,
      upstream.acceptanceEventId
    ])
    await assert.doesNotReject(
      withTransaction(client => assertTaskEvidenceReferencesValidWithClient(client, downstream))
    )
    await assert.doesNotReject(manager.assertAdmittedExecutionRun(downstream, admittedRunId))
    await manager.updateTaskRunStatus(admittedRunId, 'cancelled', 'integration cleanup')
  })
})
