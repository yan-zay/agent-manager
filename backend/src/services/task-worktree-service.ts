import { createHash } from 'crypto'
import { execFileSync } from 'child_process'
import { existsSync, lstatSync, mkdirSync, realpathSync, readdirSync } from 'fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import {
  query,
  queryOne,
  withNamedDatabaseLock,
  withTransaction,
  type DbClient
} from '../db.js'
import { appendTaskAuditEventWithClient } from './task-audit-service.js'
import { canonicalizeProjectLeasePath } from './durable-run-lease-service.js'
import { buildRepositoryToolEnvironment } from './child-environment-policy.js'

export type TaskWorktreeState =
  | 'creating'
  | 'ready'
  | 'recovery_required'
  | 'cleanup_required'
  | 'removed'
  | 'failed'

export interface TaskWorktreeRecord {
  taskId: string
  sourceProjectPath: string
  worktreePath: string
  branchName: string
  baseCommit: string
  state: TaskWorktreeState
  estimatedBytes: number
  lastObservedBytes: number
  createdRequestId: string
  lastError?: string
  createdAt: Date
  updatedAt: Date
  removedAt?: Date
}

interface WorktreeRow {
  task_id: string | number
  source_project_path: string
  worktree_path: string
  branch_name: string
  base_commit: string
  state: TaskWorktreeState
  estimated_bytes: string | number
  last_observed_bytes: string | number
  created_request_id: string
  last_error: string | null
  created_at: Date | string
  updated_at: Date | string
  removed_at: Date | string | null
}

export interface TaskWorktreeLimits {
  perWorktreeBytes: number
  totalManagedBytes: number
}

export class WorktreeBudgetExceededError extends Error {
  readonly statusCode = 409

  constructor(message: string) {
    super(message)
    this.name = 'WorktreeBudgetExceededError'
  }
}

export class UnsafeWorktreeCleanupError extends Error {
  readonly statusCode = 409

  constructor(message: string) {
    super(message)
    this.name = 'UnsafeWorktreeCleanupError'
  }
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined) return fallback
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed <= 0)
    throw new Error(`${name} must be a positive integer`)
  return parsed
}

export function getTaskWorktreeLimits(): TaskWorktreeLimits {
  return {
    perWorktreeBytes: positiveInteger(
      'AI_FACTORY_WORKTREE_MAX_BYTES',
      2 * 1024 ** 3
    ),
    totalManagedBytes: positiveInteger(
      'AI_FACTORY_WORKTREE_TOTAL_MAX_BYTES',
      10 * 1024 ** 3
    )
  }
}

function git(cwd: string, args: string[], timeout = 120_000): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout,
    stdio: 'pipe',
    windowsHide: true,
    env: buildRepositoryToolEnvironment()
  }).trim()
}

function toRecord(row: WorktreeRow): TaskWorktreeRecord {
  return {
    taskId: String(row.task_id),
    sourceProjectPath: row.source_project_path,
    worktreePath: row.worktree_path,
    branchName: row.branch_name,
    baseCommit: row.base_commit,
    state: row.state,
    estimatedBytes: Number(row.estimated_bytes),
    lastObservedBytes: Number(row.last_observed_bytes),
    createdRequestId: row.created_request_id,
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    ...(row.removed_at ? { removedAt: new Date(row.removed_at) } : {})
  }
}

function repositoryHash(source: string): string {
  const normalized =
    process.platform === 'win32' ? source.toLowerCase() : source
  return createHash('sha256')
    .update(normalized, 'utf8')
    .digest('hex')
    .slice(0, 16)
}

function projectOperationLock(projectPath: string): string {
  return createHash('sha256')
    .update(
      `project-operation:${canonicalizeProjectLeasePath(projectPath)}`,
      'utf8'
    )
    .digest('hex')
}

export function getManagedWorktreeRoot(sourceProjectPath: string): string {
  const configured = process.env.AI_FACTORY_WORKTREE_ROOT?.trim()
  const base = configured
    ? resolve(configured)
    : join(dirname(sourceProjectPath), '.ai-factory-worktrees')
  return resolve(base, repositoryHash(sourceProjectPath))
}

function isPathInside(root: string, target: string): boolean {
  const rel = relative(
    canonicalizeManagedPath(root),
    canonicalizeManagedPath(target)
  )
  return Boolean(
    rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  )
}

/**
 * Resolve filesystem aliases for an exact cleanup boundary, including when the final target
 * does not exist yet. Windows runners can expose an 8.3 short path through `tmpdir()` while
 * `realpathSync.native()` returns the long spelling after Git creates the worktree. Resolving
 * the nearest existing ancestor keeps both spellings on one filesystem identity without
 * weakening the exact-child check below.
 */
function canonicalizeManagedPath(path: string): string {
  const absolute = resolve(path)
  let existingAncestor = absolute
  while (!existsSync(existingAncestor)) {
    const parent = dirname(existingAncestor)
    if (parent === existingAncestor) break
    existingAncestor = parent
  }

  let canonicalAncestor = existingAncestor
  try {
    canonicalAncestor = realpathSync.native(existingAncestor)
  } catch {
    // A deterministic absolute fallback is sufficient if even the filesystem root vanished.
  }
  const suffix = relative(existingAncestor, absolute)
  const canonical = resolve(canonicalAncestor, suffix)
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

function validateManagedTarget(
  source: string,
  target: string,
  taskId: string
): string {
  const root = getManagedWorktreeRoot(source)
  const expected = resolve(root, taskId)
  if (
    canonicalizeManagedPath(target) !== canonicalizeManagedPath(expected) ||
    !isPathInside(root, target)
  ) {
    throw new UnsafeWorktreeCleanupError(
      'Worktree target is outside the exact managed task path'
    )
  }
  return root
}

function directoryBytes(path: string): number {
  if (!existsSync(path)) return 0
  let total = 0
  const pending = [path]
  while (pending.length) {
    const current = pending.pop()
    if (!current) continue
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const candidate = join(current, entry.name)
      const stats = lstatSync(candidate)
      if (stats.isSymbolicLink()) total += Buffer.byteLength(entry.name, 'utf8')
      else if (stats.isDirectory()) pending.push(candidate)
      else total += stats.size
    }
  }
  return total
}

function estimateCheckoutBytes(source: string, baseCommit: string): number {
  const output = git(source, ['ls-tree', '-r', '-l', baseCommit])
  return output.split(/\r?\n/).reduce((sum, line) => {
    if (!line) return sum
    const tab = line.indexOf('\t')
    const header = tab >= 0 ? line.slice(0, tab) : line
    const fields = header.trim().split(/\s+/)
    const size = Number(fields[3])
    return sum + (Number.isSafeInteger(size) && size > 0 ? size : 0)
  }, 0)
}

async function appendEvent(
  client: DbClient,
  taskId: string,
  requestId: string,
  eventType: string,
  payload: Record<string, unknown>
): Promise<void> {
  await appendTaskAuditEventWithClient(client, {
    taskId,
    eventType,
    actorType: eventType.includes('clean') ? 'human' : 'system',
    requestId,
    payload
  })
}

export async function createTaskWorktree(input: {
  taskId: string
  sourceProjectPath: string
  branch: string
  requestId: string
}): Promise<TaskWorktreeRecord> {
  await refreshManagedUsage()
  const sourceProjectPath = realpathSync.native(input.sourceProjectPath)
  const baseCommit = git(sourceProjectPath, [
    'rev-parse',
    `${input.branch}^{commit}`
  ])
  if (!/^[a-f0-9]{40}$/i.test(baseCommit))
    throw new Error('Base branch did not resolve to a full commit')
  const branchName = `ai-task/${input.taskId}`
  const worktreePath = resolve(
    getManagedWorktreeRoot(sourceProjectPath),
    input.taskId
  )
  validateManagedTarget(sourceProjectPath, worktreePath, input.taskId)
  const estimatedBytes = estimateCheckoutBytes(sourceProjectPath, baseCommit)
  const worktreePathSha256 = createHash('sha256')
    .update(
      process.platform === 'win32' ? worktreePath.toLowerCase() : worktreePath,
      'utf8'
    )
    .digest('hex')
  const limits = getTaskWorktreeLimits()
  if (estimatedBytes > limits.perWorktreeBytes) {
    throw new WorktreeBudgetExceededError(
      `预计 worktree ${estimatedBytes} bytes 超过单任务上限 ${limits.perWorktreeBytes}`
    )
  }

  await withTransaction(async (client) => {
    const total = await client.queryOne<{ total_bytes: string | number }>(
      `SELECT COALESCE(SUM(GREATEST(estimated_bytes, last_observed_bytes)), 0) AS total_bytes
       FROM task_worktrees WHERE state <> 'removed' FOR UPDATE`
    )
    if (
      Number(total?.total_bytes || 0) + estimatedBytes >
      limits.totalManagedBytes
    ) {
      throw new WorktreeBudgetExceededError(
        '托管 worktree 总磁盘预算不足，拒绝创建新现场'
      )
    }
    await client.execute(
      `INSERT INTO task_worktrees
       (task_id, source_project_path, worktree_path, worktree_path_sha256, branch_name, base_commit, state,
        estimated_bytes, created_request_id)
       VALUES (?, ?, ?, ?, ?, ?, 'creating', ?, ?)`,
      [
        input.taskId,
        sourceProjectPath,
        worktreePath,
        worktreePathSha256,
        branchName,
        baseCommit,
        estimatedBytes,
        input.requestId
      ]
    )
    await appendEvent(
      client,
      input.taskId,
      input.requestId,
      'worktree.creation_started',
      {
        sourceProjectPath,
        worktreePath,
        branchName,
        baseCommit,
        estimatedBytes,
        limits
      }
    )
  })

  try {
    mkdirSync(dirname(worktreePath), { recursive: true })
    if (existsSync(worktreePath)) {
      throw new Error(
        'Managed worktree target already exists; refusing to overwrite it'
      )
    }
    git(sourceProjectPath, [
      'worktree',
      'add',
      '-b',
      branchName,
      worktreePath,
      baseCommit
    ])
    const canonicalWorktree = realpathSync.native(worktreePath)
    validateManagedTarget(sourceProjectPath, canonicalWorktree, input.taskId)
    const observedBytes = directoryBytes(canonicalWorktree)
    if (observedBytes > limits.perWorktreeBytes) {
      git(sourceProjectPath, [
        'worktree',
        'remove',
        '--force',
        canonicalWorktree
      ])
      throw new WorktreeBudgetExceededError(
        '创建后的 worktree 超出磁盘上限，已安全移除'
      )
    }
    await withTransaction(async (client) => {
      await client.execute(
        `UPDATE task_worktrees SET state = 'ready', worktree_path = ?,
         last_observed_bytes = ?, last_error = NULL WHERE task_id = ? AND state = 'creating'`,
        [canonicalWorktree, observedBytes, input.taskId]
      )
      await client.execute(
        `UPDATE tasks SET workspace_mode = 'worktree', source_project_path = ?,
         worktree_path = ?, project_path = ?, base_commit = ?, updated_at = UTC_TIMESTAMP(3)
         WHERE id = ?`,
        [
          sourceProjectPath,
          canonicalWorktree,
          canonicalWorktree,
          baseCommit,
          input.taskId
        ]
      )
      await appendEvent(
        client,
        input.taskId,
        input.requestId,
        'worktree.ready',
        {
          worktreePath: canonicalWorktree,
          observedBytes,
          branchName,
          baseCommit
        }
      )
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await withTransaction(async (client) => {
      await client.execute(
        "UPDATE task_worktrees SET state = 'failed', last_error = ? WHERE task_id = ?",
        [message.slice(0, 2000), input.taskId]
      )
      await appendEvent(
        client,
        input.taskId,
        input.requestId,
        'worktree.creation_failed',
        {
          error: message
        }
      )
    })
    throw error
  }

  const record = await getTaskWorktree(input.taskId)
  if (!record) throw new Error('Created worktree record could not be loaded')
  return record
}

export async function getTaskWorktree(
  taskId: string
): Promise<TaskWorktreeRecord | null> {
  const row = await queryOne<WorktreeRow>(
    'SELECT * FROM task_worktrees WHERE task_id = ?',
    [taskId]
  )
  return row ? toRecord(row) : null
}

export async function assertTaskWorktreeReadyWithClient(
  client: DbClient,
  taskId: string
): Promise<TaskWorktreeRecord> {
  const row = await client.queryOne<WorktreeRow>(
    'SELECT * FROM task_worktrees WHERE task_id = ? FOR UPDATE',
    [taskId]
  )
  if (!row) throw new UnsafeWorktreeCleanupError('Worktree metadata is missing')
  const record = toRecord(row)
  if (record.state !== 'ready') {
    throw new UnsafeWorktreeCleanupError(
      `Worktree is not ready: ${record.state}`
    )
  }
  const validation = validateTaskWorktreeOnDisk(record)
  const limits = getTaskWorktreeLimits()
  if (!validation.ok) {
    await client.execute(
      "UPDATE task_worktrees SET state = 'recovery_required', last_observed_bytes = ?, last_error = ? WHERE task_id = ?",
      [
        validation.observedBytes,
        validation.error || 'worktree validation failed',
        taskId
      ]
    )
    throw new UnsafeWorktreeCleanupError(
      validation.error || 'Worktree validation failed'
    )
  }
  if (validation.observedBytes > limits.perWorktreeBytes) {
    await client.execute(
      "UPDATE task_worktrees SET state = 'cleanup_required', last_observed_bytes = ?, last_error = 'worktree disk budget exceeded' WHERE task_id = ?",
      [validation.observedBytes, taskId]
    )
    throw new WorktreeBudgetExceededError(
      'Worktree exceeds its current disk budget'
    )
  }
  await client.execute(
    'UPDATE task_worktrees SET last_observed_bytes = ?, last_error = NULL WHERE task_id = ?',
    [validation.observedBytes, taskId]
  )
  return { ...record, lastObservedBytes: validation.observedBytes }
}

async function refreshManagedUsage(): Promise<void> {
  const records = await listActiveTaskWorktrees()
  for (const record of records) {
    const validation = validateTaskWorktreeOnDisk(record)
    await withTransaction(async (client) => {
      await client.execute(
        `UPDATE task_worktrees SET last_observed_bytes = ?,
         state = CASE WHEN ? = 1 THEN state ELSE 'recovery_required' END,
         last_error = ? WHERE task_id = ? AND state <> 'removed'`,
        [
          validation.observedBytes,
          validation.ok ? 1 : 0,
          validation.error || null,
          record.taskId
        ]
      )
    })
  }
}

export async function listActiveTaskWorktrees(): Promise<TaskWorktreeRecord[]> {
  const rows = await query<WorktreeRow>(
    "SELECT * FROM task_worktrees WHERE state <> 'removed' ORDER BY created_at ASC"
  )
  return rows.map(toRecord)
}

export function validateTaskWorktreeOnDisk(record: TaskWorktreeRecord): {
  ok: boolean
  observedBytes: number
  error?: string
} {
  try {
    validateManagedTarget(
      record.sourceProjectPath,
      record.worktreePath,
      record.taskId
    )
    if (!existsSync(record.worktreePath))
      return { ok: false, observedBytes: 0, error: 'worktree path is missing' }
    const canonical = realpathSync.native(record.worktreePath)
    validateManagedTarget(record.sourceProjectPath, canonical, record.taskId)
    const branch = git(canonical, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const head = git(canonical, ['rev-parse', 'HEAD'])
    if (branch !== record.branchName) {
      return {
        ok: false,
        observedBytes: directoryBytes(canonical),
        error: `branch is ${branch}`
      }
    }
    try {
      git(canonical, ['merge-base', '--is-ancestor', record.baseCommit, head])
    } catch {
      return {
        ok: false,
        observedBytes: directoryBytes(canonical),
        error: 'HEAD does not contain base commit'
      }
    }
    return { ok: true, observedBytes: directoryBytes(canonical) }
  } catch (error) {
    return {
      ok: false,
      observedBytes: 0,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function recoverTaskWorktrees(): Promise<{
  ready: number
  recoveryRequired: number
  removed: number
}> {
  const records = await listActiveTaskWorktrees()
  const limits = getTaskWorktreeLimits()
  let ready = 0
  let recoveryRequired = 0
  let removed = 0
  for (const candidate of records) {
    // Recovery and cleanup/admission must observe the same filesystem/DB boundary. In
    // particular, cleanup removes the Git worktree before its metadata transaction commits.
    const nextState = await withNamedDatabaseLock(
      projectOperationLock(candidate.worktreePath),
      0,
      () =>
        withTransaction(async (client) => {
          const task = await client.queryOne<{ id: string | number }>(
            'SELECT id FROM tasks WHERE id = ? FOR UPDATE',
            [candidate.taskId]
          )
          if (!task)
            throw new Error(
              `Worktree task ${candidate.taskId} disappeared during recovery`
            )
          const lockedRow = await client.queryOne<WorktreeRow>(
            'SELECT * FROM task_worktrees WHERE task_id = ? FOR UPDATE',
            [candidate.taskId]
          )
          if (!lockedRow)
            throw new Error(
              `Worktree metadata ${candidate.taskId} disappeared during recovery`
            )
          const record = toRecord(lockedRow)
          if (record.state === 'removed') return 'removed' as TaskWorktreeState

          let exactManagedPath = true
          try {
            validateManagedTarget(
              record.sourceProjectPath,
              record.worktreePath,
              record.taskId
            )
          } catch {
            exactManagedPath = false
          }
          const pathMissing =
            exactManagedPath && !existsSync(record.worktreePath)
          const validation = validateTaskWorktreeOnDisk(record)

          // A missing exact managed directory may mean Git removal committed while the metadata
          // transaction did not. Never resurrect that path. First prove under row locks that no
          // run or unexpired lease can still write through the old binding.
          const activeRun = pathMissing
            ? await client.queryOne<{ id: string | number }>(
                `SELECT id FROM task_runs
               WHERE task_id = ? AND status IN ('running', 'paused')
               ORDER BY id DESC LIMIT 1 FOR UPDATE`,
                [record.taskId]
              )
            : null
          const activeLease = pathMissing
            ? await client.queryOne<{ resource_key_sha256: string }>(
                `SELECT lease.resource_key_sha256
               FROM control_plane_leases lease
               LEFT JOIN task_runs run ON run.id = lease.run_id
               WHERE lease.holder_id IS NOT NULL
                 AND lease.expires_at > UTC_TIMESTAMP(3)
                 AND (run.task_id = ? OR
                   (lease.resource_type = 'task' AND lease.canonical_resource = ?))
               LIMIT 1 FOR UPDATE`,
                [record.taskId, `task:${record.taskId}`]
              )
            : null
          const activeWriter = Boolean(activeRun || activeLease)
          const resolvedState: TaskWorktreeState = validation.ok
            ? validation.observedBytes <= limits.perWorktreeBytes
              ? 'ready'
              : 'cleanup_required'
            : pathMissing && !activeWriter
              ? 'removed'
              : 'recovery_required'
          const recoveryError =
            activeWriter && pathMissing
              ? 'worktree path is missing; active writer prevents automatic removal'
              : validation.error ||
                (resolvedState === 'cleanup_required'
                  ? 'worktree disk budget exceeded'
                  : null)

          await client.execute(
            `UPDATE task_worktrees SET state = ?, last_observed_bytes = ?, last_error = ?,
           removed_at = CASE WHEN ? = 'removed' THEN UTC_TIMESTAMP(3) ELSE removed_at END
           WHERE task_id = ?`,
            [
              resolvedState,
              validation.observedBytes,
              recoveryError,
              resolvedState,
              record.taskId
            ]
          )
          if (resolvedState === 'removed') {
            await client.execute(
              `UPDATE tasks SET workspace_mode = 'strict_branch', project_path = ?,
             source_project_path = NULL, worktree_path = NULL, updated_at = UTC_TIMESTAMP(3)
             WHERE id = ?`,
              [record.sourceProjectPath, record.taskId]
            )
          } else if (validation.ok) {
            // This closes the creation crash window only after the on-disk identity was proven.
            // Invalid or missing paths remain fail-closed and are never rebound onto the task.
            await client.execute(
              `UPDATE tasks SET workspace_mode = 'worktree', source_project_path = ?,
             worktree_path = ?, project_path = ?, base_commit = ?, updated_at = UTC_TIMESTAMP(3)
             WHERE id = ?`,
              [
                record.sourceProjectPath,
                record.worktreePath,
                record.worktreePath,
                record.baseCommit,
                record.taskId
              ]
            )
          }
          if (record.state !== resolvedState || !validation.ok) {
            await appendEvent(
              client,
              record.taskId,
              `recovery:worktree:${record.taskId}`,
              'worktree.recovered',
              {
                priorState: record.state,
                nextState: resolvedState,
                error: recoveryError,
                activeRunId: activeRun ? String(activeRun.id) : null,
                activeLease: Boolean(activeLease),
                taskBindingReconciled:
                  resolvedState === 'removed' || validation.ok
              }
            )
          }
          return resolvedState
        })
    )
    if (nextState === 'ready') ready += 1
    else if (nextState === 'removed') removed += 1
    else recoveryRequired += 1
    if (nextState === 'removed') {
      try {
        git(candidate.sourceProjectPath, ['worktree', 'prune'])
      } catch {
        // Metadata becomes removed only after proving that the exact managed directory is absent
        // and no writer is active. Stale Git administrative metadata is best-effort cleanup.
      }
    }
  }
  return { ready, recoveryRequired, removed }
}

export async function cleanupTaskWorktree(input: {
  taskId: string
  requestId: string
  force: boolean
}): Promise<TaskWorktreeRecord> {
  const initial = await getTaskWorktree(input.taskId)
  if (!initial) throw new Error('Task has no managed worktree')
  return withNamedDatabaseLock(
    projectOperationLock(initial.worktreePath),
    0,
    () => cleanupTaskWorktreeWithinBoundary(input)
  )
}

async function cleanupTaskWorktreeWithinBoundary(input: {
  taskId: string
  requestId: string
  force: boolean
}): Promise<TaskWorktreeRecord> {
  const record = await getTaskWorktree(input.taskId)
  if (!record) throw new Error('Task has no managed worktree')
  if (record.state === 'removed') return record
  validateManagedTarget(
    record.sourceProjectPath,
    record.worktreePath,
    record.taskId
  )
  const active = await queryOne<{ id: string | number }>(
    "SELECT id FROM task_runs WHERE task_id = ? AND status IN ('running','paused') LIMIT 1",
    [input.taskId]
  )
  if (active)
    throw new UnsafeWorktreeCleanupError(
      'Active or paused run must be stopped before worktree cleanup'
    )
  if (existsSync(record.worktreePath)) {
    const canonical = realpathSync.native(record.worktreePath)
    validateManagedTarget(record.sourceProjectPath, canonical, record.taskId)
    const dirty = git(canonical, ['status', '--porcelain'])
    if (dirty && !input.force) {
      await withTransaction(async (client) => {
        await client.execute(
          "UPDATE task_worktrees SET state = 'cleanup_required', last_error = 'dirty worktree requires explicit force' WHERE task_id = ?",
          [input.taskId]
        )
        await appendEvent(
          client,
          input.taskId,
          input.requestId,
          'worktree.cleanup_blocked',
          {
            reason: 'dirty_worktree',
            dirtyPathCount: dirty.split(/\r?\n/).filter(Boolean).length
          }
        )
      })
      throw new UnsafeWorktreeCleanupError(
        'Worktree contains changes; explicit force confirmation is required'
      )
    }
    git(record.sourceProjectPath, [
      'worktree',
      'remove',
      ...(input.force ? ['--force'] : []),
      canonical
    ])
  } else {
    git(record.sourceProjectPath, ['worktree', 'prune'])
  }
  await withTransaction(async (client) => {
    await client.execute(
      `UPDATE task_worktrees SET state = 'removed', last_observed_bytes = 0,
       last_error = NULL, removed_at = UTC_TIMESTAMP(3) WHERE task_id = ?`,
      [input.taskId]
    )
    await client.execute(
      `UPDATE tasks SET workspace_mode = 'strict_branch', project_path = source_project_path,
       source_project_path = NULL, worktree_path = NULL, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
      [input.taskId]
    )
    await appendEvent(
      client,
      input.taskId,
      input.requestId,
      'worktree.cleaned',
      {
        worktreePath: record.worktreePath,
        force: input.force
      }
    )
  })
  const removed = await getTaskWorktree(input.taskId)
  if (!removed)
    throw new Error('Worktree cleanup record disappeared after commit')
  return removed
}

export const taskWorktreeInternals = {
  directoryBytes,
  estimateCheckoutBytes,
  isPathInside,
  validateManagedTarget
}
