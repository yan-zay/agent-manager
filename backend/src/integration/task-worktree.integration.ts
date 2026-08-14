import '../env.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import mysql from 'mysql2/promise'
import { closeDb, execute, initDb } from '../db.js'
import { runMigrations } from '../migrate.js'
import { SessionManager } from '../services/session/session-manager.js'
import { recoverInterruptedTasks } from '../services/session/startup-recovery.js'
import {
  getVerificationProfileProjectPath,
  resolveVerificationProfile,
  saveVerificationProfile
} from '../services/verification-baseline-service.js'
import {
  cleanupTaskWorktree,
  createTaskWorktree,
  getTaskWorktree,
  recoverTaskWorktrees,
  WorktreeBudgetExceededError
} from '../services/task-worktree-service.js'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for worktree integration`)
  return value
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe'
  }).trim()
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('P1 optional worktree lifecycle', () => {
  let admin: mysql.Connection
  let database: string
  let root: string
  let repository: string
  let manager: SessionManager

  before(async () => {
    const host = required('AI_FACTORY_MYSQL_HOST')
    const port = Number(required('AI_FACTORY_MYSQL_PORT'))
    const user = required('AI_FACTORY_MYSQL_USER')
    const password = required('AI_FACTORY_MYSQL_PASSWORD')
    const source =
      process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE ||
      required('AI_FACTORY_MYSQL_DATABASE')
    database = `${source.slice(0, 52)}_worktree_it`
    if (!/^[A-Za-z0-9_]+_worktree_it$/.test(database))
      throw new Error('Unsafe integration database')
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
      acquireTimeoutMs: 5000
    })
    await runMigrations()
    root = mkdtempSync(join(tmpdir(), 'ai-factory-worktree-it-'))
    repository = join(root, 'repository')
    execFileSync('git', ['init', '-b', 'main', repository], { stdio: 'pipe' })
    git(repository, 'config', 'user.email', 'worktree@example.invalid')
    git(repository, 'config', 'user.name', 'Worktree Integration')
    writeFileSync(join(repository, 'base.txt'), 'base\n')
    git(repository, 'add', 'base.txt')
    git(repository, 'commit', '-m', 'base')
    manager = new SessionManager()
  })

  after(async () => {
    await closeDb().catch(() => undefined)
    await admin
      .query(`DROP DATABASE IF EXISTS \`${database}\``)
      .catch(() => undefined)
    await admin.end().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  })

  it('isolates same-project tasks, recovers lifecycle state, and cleans only after confirmation', async () => {
    const sourceProfile = await saveVerificationProfile(repository, 'Source repository profile', [
      { name: 'source-test', command: 'npm test', required: true, timeout: 120000 }
    ])
    const first = await manager.createTask(
      'first worktree',
      'isolate first',
      undefined,
      false,
      false,
      false,
      'repo',
      repository,
      'main'
    )
    const second = await manager.createTask(
      'second worktree',
      'isolate second',
      undefined,
      false,
      false,
      false,
      'repo',
      repository,
      'main'
    )
    const firstWorktree = await createTaskWorktree({
      taskId: first.id,
      sourceProjectPath: repository,
      branch: 'main',
      requestId: 'it:first'
    })
    const secondWorktree = await createTaskWorktree({
      taskId: second.id,
      sourceProjectPath: repository,
      branch: 'main',
      requestId: 'it:second'
    })
    const boundWorktreeTask = await manager.getTask(first.id)
    const boundProfilePath = boundWorktreeTask
      ? getVerificationProfileProjectPath(boundWorktreeTask)
      : undefined
    assert.equal(boundProfilePath, sourceProfile.projectPath)
    assert.equal(
      (
        await resolveVerificationProfile(
          boundProfilePath || firstWorktree.worktreePath,
          firstWorktree.worktreePath
        )
      ).profileSha256,
      (await resolveVerificationProfile(repository)).profileSha256
    )

    // Profile identity and command discovery are intentionally separate. When the source
    // repository has no stored profile, build files created only inside the managed worktree
    // must drive auto-detection. A stored source profile must still take precedence over them.
    await execute('DELETE FROM verification_profiles WHERE project_path = ?', [
      sourceProfile.projectPath
    ])
    const worktreePackagePath = join(firstWorktree.worktreePath, 'package.json')
    writeFileSync(
      worktreePackagePath,
      JSON.stringify({ scripts: { test: 'node --test', build: 'node build.mjs' } })
    )
    const worktreeDetected = await resolveVerificationProfile(
      sourceProfile.projectPath,
      firstWorktree.worktreePath
    )
    const sourceDetected = await resolveVerificationProfile(
      sourceProfile.projectPath,
      sourceProfile.projectPath
    )
    assert.equal(worktreeDetected.source, 'auto-detected')
    assert.deepEqual(
      worktreeDetected.commands.map(command => command.command),
      ['npm test', 'npm run build']
    )
    assert.deepEqual(sourceDetected.commands, [])
    const restoredSourceProfile = await saveVerificationProfile(
      repository,
      'Restored source repository profile',
      [{ name: 'source-lint', command: 'npm run lint', required: true, timeout: 120000 }]
    )
    const storedFromSource = await resolveVerificationProfile(
      restoredSourceProfile.projectPath,
      firstWorktree.worktreePath
    )
    assert.equal(storedFromSource.source, 'stored')
    assert.deepEqual(storedFromSource.commands.map(command => command.command), ['npm run lint'])
    rmSync(worktreePackagePath, { force: true })

    writeFileSync(join(firstWorktree.worktreePath, 'first-only.txt'), 'first')
    writeFileSync(
      join(secondWorktree.worktreePath, 'second-only.txt'),
      'second'
    )
    assert.equal(
      existsSync(join(firstWorktree.worktreePath, 'second-only.txt')),
      false
    )
    assert.equal(
      existsSync(join(secondWorktree.worktreePath, 'first-only.txt')),
      false
    )
    assert.equal(existsSync(join(repository, 'first-only.txt')), false)

    // Reproduce the real crash window: Git worktree exists and metadata says creating, but the
    // task-binding transaction never committed.
    await execute(
      "UPDATE task_worktrees SET state = 'creating' WHERE task_id = ?",
      [first.id]
    )
    await execute(
      `UPDATE tasks SET workspace_mode = 'strict_branch', project_path = ?,
       source_project_path = NULL, worktree_path = NULL, base_commit = NULL WHERE id = ?`,
      [repository, first.id]
    )
    const recovered = await recoverTaskWorktrees()
    assert.ok(recovered.ready >= 2)
    assert.equal((await getTaskWorktree(first.id))?.state, 'ready')
    const recoveredTask = await manager.getTask(first.id)
    assert.equal(recoveredTask?.workspaceMode, 'worktree')
    assert.equal(recoveredTask?.projectPath, firstWorktree.worktreePath)
    assert.equal(recoveredTask?.sourceProjectPath, repository)
    assert.equal(recoveredTask?.worktreePath, firstWorktree.worktreePath)
    assert.equal(recoveredTask?.baseCommit, firstWorktree.baseCommit)

    // Cleanup and execute/commit admission share the exact same project-operation lock. The
    // losing cleanup must fail before touching the filesystem.
    const entered = deferred()
    const release = deferred()
    const boundary = manager.withProjectOperationBoundary(
      first.id,
      {
        operation: 'rollback',
        requestId: 'it:cleanup-race:owner',
        actorLabel: 'worktree-test'
      },
      async () => {
        entered.resolve()
        await release.promise
      }
    )
    await entered.promise
    await assert.rejects(
      cleanupTaskWorktree({
        taskId: first.id,
        requestId: 'it:cleanup-race:loser',
        force: true
      }),
      /Could not acquire database lock/
    )
    assert.equal(existsSync(firstWorktree.worktreePath), true)
    release.resolve()
    await boundary

    await assert.rejects(
      cleanupTaskWorktree({
        taskId: first.id,
        requestId: 'it:cleanup:block',
        force: false
      }),
      /explicit force confirmation/
    )
    await cleanupTaskWorktree({
      taskId: first.id,
      requestId: 'it:cleanup:force',
      force: true
    })
    assert.equal(existsSync(firstWorktree.worktreePath), false)
    const hydrated = await manager.getTask(first.id)
    assert.equal(hydrated?.workspaceMode, 'strict_branch')
    assert.equal(hydrated?.projectPath, repository)

    // Reproduce the cleanup crash window exactly: Git removed the managed directory, but the DB
    // transaction that marks it removed never committed. A live run and a valid durable lease
    // each independently keep recovery fail-closed; once both are gone, recovery must normalize
    // every prior non-removed state and clear the dangling task binding.
    git(
      repository,
      'worktree',
      'remove',
      '--force',
      secondWorktree.worktreePath
    )
    assert.equal(existsSync(secondWorktree.worktreePath), false)
    const run = await execute(
      "INSERT INTO task_runs (task_id, run_type, status, agent_role) VALUES (?, 'execute', 'running', 'A')",
      [second.id]
    )
    const taskLeaseResource = `task:${second.id}`
    await execute(
      `INSERT INTO control_plane_leases
       (resource_type, resource_key_sha256, canonical_resource, holder_id, fencing_token,
        run_id, acquired_at, heartbeat_at, expires_at)
       VALUES ('task', SHA2(?, 256), ?, 'worktree-crash-test', 1, ?,
        UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE))`,
      [taskLeaseResource, taskLeaseResource, run.insertId]
    )

    const writerBlocked = await recoverTaskWorktrees()
    assert.ok(writerBlocked.recoveryRequired >= 1)
    assert.equal((await getTaskWorktree(second.id))?.state, 'recovery_required')
    const stillBound = await manager.getTask(second.id)
    assert.equal(stillBound?.workspaceMode, 'worktree')
    assert.equal(stillBound?.projectPath, secondWorktree.worktreePath)

    await execute(
      "UPDATE task_runs SET status = 'completed', completed_at = UTC_TIMESTAMP(3) WHERE id = ?",
      [run.insertId]
    )
    const leaseBlocked = await recoverTaskWorktrees()
    assert.ok(leaseBlocked.recoveryRequired >= 1)
    assert.equal((await getTaskWorktree(second.id))?.state, 'recovery_required')

    await execute(
      `UPDATE control_plane_leases SET holder_id = NULL, run_id = NULL,
       heartbeat_at = UTC_TIMESTAMP(3), expires_at = UTC_TIMESTAMP(3)
       WHERE resource_type = 'task' AND canonical_resource = ?`,
      [taskLeaseResource]
    )
    const crashRecovered = await recoverTaskWorktrees()
    assert.ok(crashRecovered.removed >= 1)
    const removedWorktree = await getTaskWorktree(second.id)
    assert.equal(removedWorktree?.state, 'removed')
    assert.equal(removedWorktree?.lastObservedBytes, 0)
    const recoveredBinding = await manager.getTask(second.id)
    assert.equal(recoveredBinding?.workspaceMode, 'strict_branch')
    assert.equal(recoveredBinding?.projectPath, repository)
    assert.equal(recoveredBinding?.sourceProjectPath, undefined)
    assert.equal(recoveredBinding?.worktreePath, undefined)

    // Exercise the production startup order, including a lease that was still live during the
    // first worktree scan. Once run recovery observes expiry, the second scan in the same startup
    // must clear the missing worktree binding; no second process restart is allowed to be needed.
    const startupTask = await manager.createTask(
      'startup cleanup crash',
      'recover in one startup',
      undefined,
      false,
      false,
      false,
      'repo',
      repository,
      'main'
    )
    const startupWorktree = await createTaskWorktree({
      taskId: startupTask.id,
      sourceProjectPath: repository,
      branch: 'main',
      requestId: 'it:startup-cleanup-crash'
    })
    git(repository, 'worktree', 'remove', '--force', startupWorktree.worktreePath)
    const startupRun = await execute(
      "INSERT INTO task_runs (task_id, run_type, status, agent_role) VALUES (?, 'execute', 'running', 'A')",
      [startupTask.id]
    )
    const startupLeaseResource = `task:${startupTask.id}`
    await execute(
      `INSERT INTO control_plane_leases
       (resource_type, resource_key_sha256, canonical_resource, holder_id, fencing_token,
        run_id, acquired_at, heartbeat_at, expires_at)
       VALUES ('task', SHA2(?, 256), ?, 'startup-crash-test', 1, ?,
        UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE))`,
      [startupLeaseResource, startupLeaseResource, startupRun.insertId]
    )

    const startupPreRun = await recoverTaskWorktrees()
    assert.ok(startupPreRun.recoveryRequired >= 1)
    assert.equal((await getTaskWorktree(startupTask.id))?.state, 'recovery_required')
    await execute(
      `UPDATE control_plane_leases SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND)
       WHERE resource_type = 'task' AND canonical_resource = ?`,
      [startupLeaseResource]
    )
    assert.equal(await recoverInterruptedTasks(), 1)
    const startupPostRun = await recoverTaskWorktrees()
    assert.ok(startupPostRun.removed >= 1)
    assert.equal((await getTaskWorktree(startupTask.id))?.state, 'removed')
    const startupRecoveredTask = await manager.getTask(startupTask.id)
    assert.equal(startupRecoveredTask?.status, 'failed')
    assert.equal(startupRecoveredTask?.workspaceMode, 'strict_branch')
    assert.equal(startupRecoveredTask?.projectPath, repository)
    assert.equal(startupRecoveredTask?.worktreePath, undefined)
  })

  it('rejects a new worktree before touching an existing scene when disk budget is insufficient', async () => {
    const prior = process.env.AI_FACTORY_WORKTREE_MAX_BYTES
    process.env.AI_FACTORY_WORKTREE_MAX_BYTES = '1'
    try {
      const task = await manager.createTask(
        'budgeted worktree',
        'must reject',
        undefined,
        false,
        false,
        false,
        'repo',
        repository,
        'main'
      )
      await assert.rejects(
        createTaskWorktree({
          taskId: task.id,
          sourceProjectPath: repository,
          branch: 'main',
          requestId: 'it:budget'
        }),
        WorktreeBudgetExceededError
      )
      assert.equal(await getTaskWorktree(task.id), null)
      assert.equal(existsSync(join(repository, 'base.txt')), true)
    } finally {
      if (prior === undefined) delete process.env.AI_FACTORY_WORKTREE_MAX_BYTES
      else process.env.AI_FACTORY_WORKTREE_MAX_BYTES = prior
    }
  })
})
