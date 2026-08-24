import { query, withTransaction, type DbClient } from '../db.js'
import type { TaskStatus } from '../types/session.js'
import { appendTaskAuditEventWithClient } from './task-audit-service.js'
import { isCanonicalPositiveBigIntId } from '../utils/positive-bigint-id.js'

export const MAX_TASK_DEPENDENCIES = 100

export interface TaskDependencyEdge {
  taskId: string
  dependsOnTaskId: string
}

export interface TaskDependencyReference {
  taskId: string
  name: string
  status: TaskStatus
  projectName?: string
  projectPath?: string
  createdAt: Date
  updatedAt: Date
}

export interface TaskDependencyState {
  taskId: string
  ready: boolean
  dependencyCount: number
  completedCount: number
  blockedReason: 'dependency_not_completed' | null
  dependencies: TaskDependencyReference[]
  blockedBy: TaskDependencyReference[]
}

export interface TaskDependencyAdmissionProjection {
  dependencyTaskIds: string[]
  completedCount: number
  admittedReady: boolean
}

export class TaskDependencyConflictError extends Error {
  readonly statusCode = 409

  constructor(message: string) {
    super(message)
    this.name = 'TaskDependencyConflictError'
  }
}

export class TaskDependenciesBlockedError extends TaskDependencyConflictError {
  constructor(
    public readonly taskId: string,
    public readonly blockers: Array<{ taskId: string; status: TaskStatus }>
  ) {
    super(
      `Task ${taskId} is blocked by incomplete dependencies: ${blockers
        .map(blocker => `${blocker.taskId} (${blocker.status})`)
        .join(', ')}`
    )
    this.name = 'TaskDependenciesBlockedError'
  }
}

function compareTaskIds(left: string, right: string): number {
  const leftId = BigInt(left)
  const rightId = BigInt(right)
  return leftId < rightId ? -1 : leftId > rightId ? 1 : 0
}

function assertCanonicalDependencyIds(taskId: string, dependencyTaskIds: readonly string[]): void {
  if (!isCanonicalPositiveBigIntId(taskId)) {
    throw new TaskDependencyConflictError('Task ID must be a canonical positive BIGINT string')
  }
  if (!dependencyTaskIds.every(isCanonicalPositiveBigIntId)) {
    throw new TaskDependencyConflictError(
      'Dependency task IDs must be canonical positive BIGINT strings'
    )
  }
}

/**
 * Return one stable cycle, including its repeated starting node, or null for a valid DAG.
 * This helper is intentionally independent of storage so the exact admission invariant is easy
 * to exercise with dense and disconnected graphs.
 */
export function findTaskDependencyCycle(edges: readonly TaskDependencyEdge[]): string[] | null {
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    const dependencies = adjacency.get(edge.taskId) || []
    dependencies.push(edge.dependsOnTaskId)
    adjacency.set(edge.taskId, dependencies)
    if (!adjacency.has(edge.dependsOnTaskId)) adjacency.set(edge.dependsOnTaskId, [])
  }
  for (const dependencies of adjacency.values()) dependencies.sort(compareTaskIds)

  const visiting = new Set<string>()
  const visited = new Set<string>()
  const path: string[] = []
  const pathIndex = new Map<string, number>()

  const visit = (taskId: string): string[] | null => {
    if (visiting.has(taskId)) {
      const start = pathIndex.get(taskId)
      return start === undefined ? [taskId, taskId] : [...path.slice(start), taskId]
    }
    if (visited.has(taskId)) return null
    visiting.add(taskId)
    pathIndex.set(taskId, path.length)
    path.push(taskId)
    for (const dependencyId of adjacency.get(taskId) || []) {
      const cycle = visit(dependencyId)
      if (cycle) return cycle
    }
    path.pop()
    pathIndex.delete(taskId)
    visiting.delete(taskId)
    visited.add(taskId)
    return null
  }

  for (const taskId of [...adjacency.keys()].sort(compareTaskIds)) {
    const cycle = visit(taskId)
    if (cycle) return cycle
  }
  return null
}

interface DependencyRow {
  id: string | number
  name: string
  status: TaskStatus
  project_name: string | null
  project_path: string | null
  created_at: Date | string
  updated_at: Date | string
}

function toReference(row: DependencyRow): TaskDependencyReference {
  return {
    taskId: String(row.id),
    name: row.name,
    status: row.status,
    ...(row.project_name ? { projectName: row.project_name } : {}),
    ...(row.project_path ? { projectPath: row.project_path } : {}),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at)
  }
}

export async function getTaskDependencyState(
  taskId: string,
  client?: Pick<DbClient, 'query'>
): Promise<TaskDependencyState> {
  assertCanonicalDependencyIds(taskId, [])
  const runQuery = client?.query.bind(client) || query
  const rows = await runQuery<DependencyRow>(
    `SELECT dependency.id, dependency.name, dependency.status,
            dependency.project_name, dependency.project_path,
            dependency.created_at, dependency.updated_at
       FROM task_dependencies edge
       INNER JOIN tasks dependency ON dependency.id = edge.depends_on_task_id
      WHERE edge.task_id = ?
      ORDER BY CASE WHEN dependency.status = 'completed' THEN 1 ELSE 0 END,
               dependency.updated_at ASC, dependency.id ASC`,
    [taskId]
  )
  const dependencies = rows.map(toReference)
  const blockedBy = dependencies.filter(dependency => dependency.status !== 'completed')
  return {
    taskId,
    ready: blockedBy.length === 0,
    dependencyCount: dependencies.length,
    completedCount: dependencies.length - blockedBy.length,
    blockedReason: blockedBy.length > 0 ? 'dependency_not_completed' : null,
    dependencies,
    blockedBy
  }
}

/**
 * Canonical immutable dependency set copied into run admission. The UI ordering intentionally
 * remains readiness/update based, while the security binding is numeric-ID ordered so harmless
 * presentation changes cannot alter it.
 */
export function getTaskDependencyAdmissionProjection(
  state: TaskDependencyState
): TaskDependencyAdmissionProjection {
  const dependencyTaskIds = state.dependencies
    .map(dependency => dependency.taskId)
    .sort(compareTaskIds)
  assertCanonicalDependencyIds(state.taskId, dependencyTaskIds)
  return {
    dependencyTaskIds,
    completedCount: state.completedCount,
    admittedReady: state.ready
  }
}

/**
 * Admission gate used inside the run transaction. `FOR SHARE` keeps completed upstream tasks from
 * being deleted until the downstream run, authorization and leases have committed together.
 */
export async function assertTaskDependenciesCompletedWithClient(
  client: DbClient,
  taskId: string
): Promise<void> {
  assertCanonicalDependencyIds(taskId, [])
  const blockers = await client.query<{ id: string | number; status: TaskStatus }>(
    `SELECT dependency.id, dependency.status
       FROM task_dependencies edge
       INNER JOIN tasks dependency ON dependency.id = edge.depends_on_task_id
      WHERE edge.task_id = ?
      ORDER BY dependency.id ASC
      FOR SHARE`,
    [taskId]
  )
  const incomplete = blockers.filter(blocker => blocker.status !== 'completed')
  if (incomplete.length > 0) {
    throw new TaskDependenciesBlockedError(
      taskId,
      incomplete.map(blocker => ({ taskId: String(blocker.id), status: blocker.status }))
    )
  }
}

export interface ReplaceTaskDependenciesInput {
  taskId: string
  dependencyTaskIds: string[]
  actorLabel: string
  requestId: string
}

export interface InitializeTaskDependenciesInput extends ReplaceTaskDependenciesInput {
  actorType: 'human' | 'system'
}

/**
 * Initialize edges for a newly inserted, still-invisible task inside its creation transaction.
 * A fresh auto-increment task cannot yet have incoming edges, so validating referenced rows and
 * rejecting self edges is sufficient to prove this initialization cannot introduce a cycle.
 */
export async function initializeTaskDependenciesWithClient(
  client: DbClient,
  input: InitializeTaskDependenciesInput
): Promise<void> {
  assertCanonicalDependencyIds(input.taskId, input.dependencyTaskIds)
  const dependencyTaskIds = [...new Set(input.dependencyTaskIds)].sort(compareTaskIds)
  if (dependencyTaskIds.length > MAX_TASK_DEPENDENCIES) {
    throw new TaskDependencyConflictError(
      `A task may declare at most ${MAX_TASK_DEPENDENCIES} dependencies`
    )
  }
  if (dependencyTaskIds.includes(input.taskId)) {
    throw new TaskDependencyConflictError('A task cannot depend on itself')
  }
  if (dependencyTaskIds.length > 0) {
    const placeholders = dependencyTaskIds.map(() => '?').join(', ')
    const dependencies = await client.query<{ id: string | number }>(
      `SELECT id FROM tasks WHERE id IN (${placeholders}) ORDER BY id ASC FOR SHARE`,
      dependencyTaskIds
    )
    const existingIds = new Set(dependencies.map(row => String(row.id)))
    const missingIds = dependencyTaskIds.filter(taskId => !existingIds.has(taskId))
    if (missingIds.length > 0) {
      throw new TaskDependencyConflictError(`Dependency task(s) not found: ${missingIds.join(', ')}`)
    }
    for (const dependencyTaskId of dependencyTaskIds) {
      await client.execute(
        `INSERT INTO task_dependencies
         (task_id, depends_on_task_id, created_by, request_id)
         VALUES (?, ?, ?, ?)`,
        [input.taskId, dependencyTaskId, input.actorLabel, input.requestId]
      )
    }
  }
  await appendTaskAuditEventWithClient(client, {
    taskId: input.taskId,
    eventType: 'task.dependencies_initialized',
    actorType: input.actorType,
    requestId: input.requestId,
    payload: {
      dependencyTaskIds,
      dependencyCount: dependencyTaskIds.length,
      atomicWithTaskCreation: true,
      graphValidatedAcyclic: true
    }
  })
}

async function replaceTaskDependenciesWithClient(
  client: DbClient,
  input: ReplaceTaskDependenciesInput
): Promise<TaskDependencyState> {
  assertCanonicalDependencyIds(input.taskId, input.dependencyTaskIds)
  const dependencyTaskIds = [...new Set(input.dependencyTaskIds)].sort(compareTaskIds)
  if (dependencyTaskIds.length > MAX_TASK_DEPENDENCIES) {
    throw new TaskDependencyConflictError(
      `A task may declare at most ${MAX_TASK_DEPENDENCIES} dependencies`
    )
  }
  if (dependencyTaskIds.includes(input.taskId)) {
    throw new TaskDependencyConflictError('A task cannot depend on itself')
  }

  // Lock every endpoint in numeric order. Together with the graph-wide database lock this makes
  // concurrent writers and task deletion observe one serial order across processes.
  const taskIds = [...new Set([input.taskId, ...dependencyTaskIds])].sort(compareTaskIds)
  const placeholders = taskIds.map(() => '?').join(', ')
  const taskRows = await client.query<{ id: string | number; status: TaskStatus }>(
    `SELECT id, status FROM tasks WHERE id IN (${placeholders}) ORDER BY id ASC FOR UPDATE`,
    taskIds
  )
  const existingIds = new Set(taskRows.map(row => String(row.id)))
  const missingIds = taskIds.filter(taskId => !existingIds.has(taskId))
  if (missingIds.length > 0) {
    throw new TaskDependencyConflictError(`Dependency task(s) not found: ${missingIds.join(', ')}`)
  }
  const target = taskRows.find(row => String(row.id) === input.taskId)
  if (!target) throw new TaskDependencyConflictError(`Task ${input.taskId} not found`)
  if (target.status === 'completed' || target.status === 'cancelled') {
    throw new TaskDependencyConflictError(
      `Dependencies cannot be changed for terminal task ${input.taskId}`
    )
  }
  const activeRun = await client.queryOne<{ id: string | number }>(
    `SELECT id FROM task_runs
      WHERE task_id = ? AND status IN ('running', 'paused')
      ORDER BY id DESC LIMIT 1 FOR UPDATE`,
    [input.taskId]
  )
  if (activeRun) {
    throw new TaskDependencyConflictError('Dependencies cannot change while a task run is active')
  }
  const authorization = await client.queryOne<{ id: string | number }>(
    'SELECT id FROM task_authorizations WHERE task_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE',
    [input.taskId]
  )
  if (authorization) {
    throw new TaskDependencyConflictError(
      'Dependencies are immutable after the task receives an execution authorization'
    )
  }

  const existingEdges = await client.query<{
    task_id: string | number
    depends_on_task_id: string | number
  }>('SELECT task_id, depends_on_task_id FROM task_dependencies ORDER BY task_id, depends_on_task_id')
  const proposedEdges: TaskDependencyEdge[] = existingEdges
    .filter(edge => String(edge.task_id) !== input.taskId)
    .map(edge => ({
      taskId: String(edge.task_id),
      dependsOnTaskId: String(edge.depends_on_task_id)
    }))
  proposedEdges.push(
    ...dependencyTaskIds.map(dependsOnTaskId => ({ taskId: input.taskId, dependsOnTaskId }))
  )
  const cycle = findTaskDependencyCycle(proposedEdges)
  if (cycle) {
    throw new TaskDependencyConflictError(`Task dependency cycle detected: ${cycle.join(' -> ')}`)
  }

  await client.execute('DELETE FROM task_dependencies WHERE task_id = ?', [input.taskId])
  for (const dependencyTaskId of dependencyTaskIds) {
    await client.execute(
      `INSERT INTO task_dependencies
       (task_id, depends_on_task_id, created_by, request_id)
       VALUES (?, ?, ?, ?)`,
      [input.taskId, dependencyTaskId, input.actorLabel, input.requestId]
    )
  }
  await appendTaskAuditEventWithClient(client, {
    taskId: input.taskId,
    eventType: 'task.dependencies_replaced',
    actorType: 'human',
    requestId: input.requestId,
    payload: {
      dependencyTaskIds,
      dependencyCount: dependencyTaskIds.length,
      graphValidatedAcyclic: true
    }
  })
  return getTaskDependencyState(input.taskId, client)
}

/** Serialize graph mutations across local processes/instances, then commit the full replacement. */
export async function replaceTaskDependencies(
  input: ReplaceTaskDependenciesInput
): Promise<TaskDependencyState> {
  if (!input.actorLabel || input.actorLabel.length > 128) {
    throw new TaskDependencyConflictError('Dependency actor label is invalid')
  }
  if (!input.requestId || input.requestId.length > 128) {
    throw new TaskDependencyConflictError('Dependency request ID is invalid')
  }
  return withTransaction(async client => {
    const mutex = await client.queryOne<{ id: string | number }>(
      'SELECT id FROM task_dependency_graph_mutex WHERE id = 1 FOR UPDATE'
    )
    if (!mutex) throw new Error('Task dependency graph mutex is missing')
    return replaceTaskDependenciesWithClient(client, input)
  })
}
