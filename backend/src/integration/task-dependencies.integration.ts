import '../env.js'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import express from 'express'
import mysql from 'mysql2/promise'
import request from 'supertest'
import { closeDb, execute, initDb, query, withTransaction } from '../db.js'
import { runMigrations } from '../migrate.js'
import tasksRouter from '../routes/tasks.js'
import { attachRequestContext } from '../security/request-context.js'
import { registerBuiltinProviders } from '../services/agent/provider-registry.js'
import { sha256 } from '../services/task-audit-service.js'
import {
  assertTaskDependenciesCompletedWithClient,
  findTaskDependencyCycle,
  replaceTaskDependencies
} from '../services/task-dependency-service.js'
import { SessionManager } from '../services/session/session-manager.js'
import { integrationDatabaseName } from './integration-fixture.js'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for task dependency integration tests`)
  return value
}

describe('composite task dependency integration', () => {
  let admin: mysql.Connection
  let database: string
  let app: express.Express

  before(async () => {
    const host = required('AI_FACTORY_MYSQL_HOST')
    const port = Number(required('AI_FACTORY_MYSQL_PORT'))
    const user = required('AI_FACTORY_MYSQL_USER')
    const password = required('AI_FACTORY_MYSQL_PASSWORD')
    database = integrationDatabaseName('task_dependencies')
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

    app = express()
    app.use(express.json())
    app.use(attachRequestContext)
    app.use('/api/v1/tasks', tasksRouter)
  })

  after(async () => {
    await closeDb().catch(() => undefined)
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``).catch(() => undefined)
    await admin.end().catch(() => undefined)
  })

  async function createTask(name: string, projectPath: string): Promise<string> {
    const result = await execute(
      `INSERT INTO tasks
       (name, requirement, status, auto_execute, ultracode, workflow, project_name, project_path,
        branch, messages, plan_versions, execution_versions, code_reviews,
        history_storage_version, message_count, plan_version_count,
        execution_version_count, code_review_count)
       VALUES (?, ?, 'planning', 0, 0, 0, ?, ?, 'main', JSON_ARRAY(), JSON_ARRAY(),
               JSON_ARRAY(), JSON_ARRAY(), 0, 0, 0, 0, 0)`,
      [name, `${name} requirement`, name, projectPath]
    )
    return String(result.insertId)
  }

  it('exposes blockers and orders ready tasks across project paths before blocked tasks', async () => {
    const upstream = await createTask('upstream', 'C:\\project-a')
    const independent = await createTask('independent', 'C:\\project-b')
    const downstream = await createTask('downstream', 'C:\\project-c')

    const replaced = await request(app)
      .put(`/api/v1/tasks/${downstream}/dependencies`)
      .set('x-request-id', 'dependency-api-test')
      .send({ dependencyTaskIds: [upstream] })
      .expect(200)
    assert.equal(replaced.body.data.ready, false)
    assert.deepEqual(replaced.body.data.blockedBy.map((item: { taskId: string }) => item.taskId), [
      upstream
    ])

    const detail = await request(app)
      .get(`/api/v1/tasks/${downstream}`)
      .expect(200)
    assert.equal(detail.body.data.dependencyState.blockedReason, 'dependency_not_completed')
    assert.equal(detail.body.data.dependencyState.dependencies[0].projectPath, 'C:\\project-a')

    const queue = await request(app)
      .get('/api/v1/tasks?orderBy=dependency-readiness')
      .expect(200)
    const ids = queue.body.data.tasks.map((task: { id: string }) => task.id)
    assert.ok(ids.indexOf(upstream) < ids.indexOf(downstream))
    assert.ok(ids.indexOf(independent) < ids.indexOf(downstream))
    const downstreamSummary = queue.body.data.tasks.find(
      (task: { id: string }) => task.id === downstream
    )
    assert.equal(downstreamSummary._summary.blockedDependencyCount, 1)
    assert.equal(downstreamSummary._summary.dependencyReady, false)
  })

  it('fails admission closed until every upstream task reaches completed', async () => {
    const upstream = await createTask('gate-upstream', 'C:\\project-gate-a')
    const downstream = await createTask('gate-downstream', 'C:\\project-gate-b')
    await replaceTaskDependencies({
      taskId: downstream,
      dependencyTaskIds: [upstream],
      actorLabel: 'integration-test',
      requestId: 'dependency-gate-test'
    })

    await assert.rejects(
      withTransaction(client => assertTaskDependenciesCompletedWithClient(client, downstream)),
      /blocked by incomplete dependencies/
    )
    await execute("UPDATE tasks SET status = 'completed' WHERE id = ?", [upstream])
    await assert.doesNotReject(
      withTransaction(client => assertTaskDependenciesCompletedWithClient(client, downstream))
    )
  })

  it('rejects forged run IDs and dependency drift before an admitted writer can execute', async () => {
    const upstream = await createTask('entry-drift-upstream', 'C:\\project-entry-upstream')
    const downstream = await createTask('entry-drift-downstream', 'C:\\project-entry-downstream')
    await execute("UPDATE tasks SET status = 'completed' WHERE id = ?", [upstream])

    const plan = 'Implement the downstream change and verify it independently.'
    await execute(
      "UPDATE tasks SET status = 'approved', final_plan = ? WHERE id = ?",
      [JSON.stringify({ content: plan, adoptedSuggestions: [], rejectedSuggestions: [] }), downstream]
    )
    const authorization = await execute(
      `INSERT INTO task_authorizations
       (task_id, authorization_type, actor_type, actor_label, request_id, policy_version,
        risk_acknowledged, plan_sha256, metadata)
       VALUES (?, 'plan_approval', 'human', 'integration-test', 'entry-drift-auth', '1',
               0, ?, JSON_OBJECT())`,
      [downstream, sha256(plan)]
    )

    registerBuiltinProviders()
    const manager = new SessionManager()
    const admittedRunId = await manager.admitTaskRun(downstream, 'execute', 'A', {
      transitionFrom: ['approved'],
      requestId: 'entry-drift-admission'
    })
    await assert.doesNotReject(manager.assertAdmittedExecutionRun(downstream, admittedRunId))
    await assert.rejects(
      manager.admitTaskRun(`0${downstream}`, 'execute', 'A'),
      /canonical positive BIGINT string/
    )

    const forged = await execute(
      `INSERT INTO task_runs
       (task_id, run_type, status, agent_role, authorization_id, config_snapshot)
       VALUES (?, 'execute', 'running', 'A', ?, JSON_OBJECT())`,
      [downstream, String(authorization.insertId)]
    )
    await assert.rejects(
      manager.assertAdmittedExecutionRun(downstream, String(forged.insertId)),
      /not owned by this SessionManager/
    )

    await execute(
      `INSERT INTO task_dependencies (task_id, depends_on_task_id, created_by, request_id)
       VALUES (?, ?, 'integration-test', 'entry-drift-mutation')`,
      [downstream, upstream]
    )
    await assert.rejects(
      manager.assertAdmittedExecutionRun(downstream, admittedRunId),
      /dependencies changed or drifted after atomic run admission/
    )

    await execute('DELETE FROM task_dependencies WHERE task_id = ? AND depends_on_task_id = ?', [
      downstream,
      upstream
    ])
    await manager.updateTaskRunStatus(admittedRunId, 'cancelled', 'integration cleanup')
    await execute('DELETE FROM task_runs WHERE id = ?', [String(forged.insertId)])
  })

  it('commits unattended dependencies with creation and freezes them after authorization', async () => {
    const upstream = await createTask('atomic-upstream', 'C:\\project-atomic-upstream')
    const manager = new SessionManager()
    const created = await manager.createTask(
      'atomic-downstream',
      'must wait for upstream',
      undefined,
      true,
      false,
      false,
      'atomic-downstream',
      'C:\\project-atomic-downstream',
      'main',
      { allow: [], deny: [] },
      null,
      {
        requestId: 'atomic-create',
        actorLabel: 'integration-test',
        directExecutionRiskAccepted: true,
        source: 'api',
        dependencyTaskIds: [upstream]
      }
    )
    const state = await manager.getTaskDependencyState(created.id)
    assert.equal(state.ready, false)
    assert.deepEqual(state.dependencies.map(item => item.taskId), [upstream])
    await assert.rejects(
      replaceTaskDependencies({
        taskId: created.id,
        dependencyTaskIds: [],
        actorLabel: 'integration-test',
        requestId: 'post-authorization-change'
      }),
      /immutable after the task receives an execution authorization/
    )

    const before = await query<{ count: string | number }>(
      "SELECT COUNT(*) AS count FROM tasks WHERE name = 'rolled-back-dependent'"
    )
    await assert.rejects(
      manager.createTask(
        'rolled-back-dependent',
        'references a missing upstream',
        undefined,
        false,
        false,
        false,
        undefined,
        undefined,
        undefined,
        { allow: [], deny: [] },
        null,
        {
          requestId: 'atomic-rollback',
          actorLabel: 'integration-test',
          source: 'api',
          dependencyTaskIds: ['9223372036854775807']
        }
      ),
      /not found/
    )
    const after = await query<{ count: string | number }>(
      "SELECT COUNT(*) AS count FROM tasks WHERE name = 'rolled-back-dependent'"
    )
    assert.equal(Number(before[0].count), 0)
    assert.equal(Number(after[0].count), 0)
  })

  it('serializes concurrent inverse edges and commits at most one acyclic replacement', async () => {
    const left = await createTask('concurrent-left', 'C:\\project-left')
    const right = await createTask('concurrent-right', 'C:\\project-right')
    const results = await Promise.allSettled([
      replaceTaskDependencies({
        taskId: left,
        dependencyTaskIds: [right],
        actorLabel: 'integration-test',
        requestId: 'concurrent-left'
      }),
      replaceTaskDependencies({
        taskId: right,
        dependencyTaskIds: [left],
        actorLabel: 'integration-test',
        requestId: 'concurrent-right'
      })
    ])
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal(results.filter(result => result.status === 'rejected').length, 1)

    const edges = await query<{ task_id: string; depends_on_task_id: string }>(
      `SELECT task_id, depends_on_task_id FROM task_dependencies
        WHERE task_id IN (?, ?) OR depends_on_task_id IN (?, ?)
        ORDER BY task_id, depends_on_task_id`,
      [left, right, left, right]
    )
    assert.equal(
      findTaskDependencyCycle(
        edges.map(edge => ({
          taskId: String(edge.task_id),
          dependsOnTaskId: String(edge.depends_on_task_id)
        }))
      ),
      null
    )
  })
})
