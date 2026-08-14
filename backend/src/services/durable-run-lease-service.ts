import { createHash, randomUUID } from 'node:crypto'
import { canonicalizeProjectPath } from '../utils/paths.js'
import { query, withTransaction, type DbClient } from '../db.js'

export type LeaseResourceType = 'task' | 'project'

export interface LeaseResource {
  type: LeaseResourceType
  keySha256: string
  canonicalResource: string
}

interface LeaseRow {
  resource_type: LeaseResourceType
  resource_key_sha256: string
  canonical_resource: string
  holder_id: string | null
  fencing_token: string | number
  run_id: string | number | null
  expires_at: Date | string
}

export interface RunLeaseAdmission {
  holderId: string
  taskFencingToken: string
  projectFencingToken?: string
  expiresAt: Date
  resources: LeaseResource[]
  supersededRunIds: string[]
}

export interface RunWriterFence {
  taskId: string
  runType: 'plan' | 'execute'
  status: string
  holderId: string
  taskFencingToken: string
  projectFencingToken?: string
  writerVersion: string
}

export interface DurableRunLeaseOptions {
  instanceId?: string
  leaseTtlMs?: number
  heartbeatIntervalMs?: number
}

export class DurableLeaseConflictError extends Error {
  constructor(
    readonly resourceType: LeaseResourceType,
    readonly canonicalResource: string,
    readonly activeRunId?: string
  ) {
    super(
      `${resourceType} is already leased${activeRunId ? ` by active run ${activeRunId}` : ''}`
    )
    this.name = 'DurableLeaseConflictError'
  }
}

export class StaleRunWriterError extends Error {
  constructor(readonly runId: string, detail: string = 'lease is missing, expired, or fenced') {
    super(`Run ${runId} is not the current durable writer: ${detail}`)
    this.name = 'StaleRunWriterError'
  }
}

export async function listTaskLeaseEvidence(
  taskId: string
): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT DISTINCT lease.resource_type, lease.resource_key_sha256,
            lease.canonical_resource, lease.holder_id, lease.fencing_token,
            lease.run_id, lease.acquired_at, lease.heartbeat_at, lease.expires_at
     FROM control_plane_leases lease
     LEFT JOIN task_runs run ON run.id = lease.run_id
     WHERE lease.canonical_resource = ? OR run.task_id = ?
     ORDER BY lease.resource_type, lease.resource_key_sha256`,
    [`task:${taskId}`, taskId]
  )
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback
  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
  return resolved
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function canonicalizeProjectLeasePath(projectPath: string): string {
  return canonicalizeProjectPath(projectPath)
}

function resourcesFor(taskId: string, projectPath?: string): LeaseResource[] {
  const canonical: Array<{ type: LeaseResourceType; value: string }> = [
    { type: 'task', value: `task:${taskId}` },
  ]
  if (projectPath) {
    canonical.push({ type: 'project', value: `project:${canonicalizeProjectLeasePath(projectPath)}` })
  }
  return canonical
    .map(resource => ({
      type: resource.type,
      canonicalResource: resource.value,
      keySha256: sha256(resource.value),
    }))
    .sort((left, right) => {
      const leftKey = `${left.type}:${left.keySha256}`
      const rightKey = `${right.type}:${right.keySha256}`
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
    })
}

function asDate(value: Date | string): Date {
  const parsed = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(parsed.getTime())) throw new Error('Database returned an invalid lease timestamp')
  return parsed
}

/**
 * Database-backed task/project lease coordinator.
 *
 * Every acquisition locks all resource rows in deterministic order and increments their
 * monotonically increasing BIGINT token. Lease rows are retained after release, so a token is
 * never reused. Callers create/bind task_runs in the same transaction as acquireWithClient.
 */
export class DurableRunLeaseService {
  readonly instanceId: string
  readonly leaseTtlMs: number
  readonly heartbeatIntervalMs: number
  private readonly heartbeatTimers = new Map<string, NodeJS.Timeout>()

  constructor(options: DurableRunLeaseOptions = {}) {
    this.instanceId = options.instanceId ?? randomUUID()
    this.leaseTtlMs = positiveInteger(options.leaseTtlMs, 120_000, 'leaseTtlMs')
    this.heartbeatIntervalMs = positiveInteger(
      options.heartbeatIntervalMs,
      Math.max(1_000, Math.floor(this.leaseTtlMs / 3)),
      'heartbeatIntervalMs'
    )
    if (this.heartbeatIntervalMs >= this.leaseTtlMs) {
      throw new Error('heartbeatIntervalMs must be less than leaseTtlMs')
    }
  }

  createHolderId(): string {
    return `${this.instanceId}:${randomUUID()}`
  }

  private async databaseNow(client: DbClient): Promise<Date> {
    const row = await client.queryOne<{ now: Date | string }>('SELECT UTC_TIMESTAMP(3) AS now')
    if (!row) throw new Error('Database did not return UTC_TIMESTAMP')
    return asDate(row.now)
  }

  async acquireWithClient(
    client: DbClient,
    input: { taskId: string; projectPath?: string; holderId: string }
  ): Promise<RunLeaseAdmission> {
    const resources = resourcesFor(input.taskId, input.projectPath)
    const rows: LeaseRow[] = []

    // Materialize every key first, then lock in deterministic order. If any resource is busy the
    // surrounding transaction rolls back every tentative acquisition.
    for (const resource of resources) {
      await client.execute(
        `INSERT INTO control_plane_leases
         (resource_type, resource_key_sha256, canonical_resource, holder_id, fencing_token,
          run_id, expires_at)
         VALUES (?, ?, ?, NULL, 0, NULL, '1970-01-01 00:00:00.000')
         ON DUPLICATE KEY UPDATE resource_key_sha256 = VALUES(resource_key_sha256)`,
        [resource.type, resource.keySha256, resource.canonicalResource]
      )
    }
    for (const resource of resources) {
      const row = await client.queryOne<LeaseRow>(
        `SELECT resource_type, resource_key_sha256, canonical_resource, holder_id,
                fencing_token, run_id, expires_at
         FROM control_plane_leases
         WHERE resource_type = ? AND resource_key_sha256 = ? FOR UPDATE`,
        [resource.type, resource.keySha256]
      )
      if (!row) throw new Error('Durable lease row disappeared during admission')
      if (row.canonical_resource !== resource.canonicalResource) {
        throw new Error('Durable lease SHA-256 collision detected')
      }
      rows.push(row)
    }

    const now = await this.databaseNow(client)
    const expiresAt = new Date(now.getTime() + this.leaseTtlMs)
    for (const [index, resource] of resources.entries()) {
      const row = rows[index]
      if (
        row.holder_id &&
        row.holder_id !== input.holderId &&
        asDate(row.expires_at).getTime() > now.getTime()
      ) {
        throw new DurableLeaseConflictError(
          resource.type,
          resource.canonicalResource,
          row.run_id === null ? undefined : String(row.run_id)
        )
      }
    }

    const tokens = new Map<LeaseResourceType, string>()
    const supersededRunIds = new Set<string>()
    for (const [index, resource] of resources.entries()) {
      const row = rows[index]
      const nextToken = (BigInt(String(row.fencing_token)) + 1n).toString()
      if (row.run_id !== null && row.holder_id !== input.holderId) {
        supersededRunIds.add(String(row.run_id))
      }
      const result = await client.execute(
        `UPDATE control_plane_leases
         SET holder_id = ?, fencing_token = ?, run_id = NULL,
             acquired_at = ?, heartbeat_at = ?, expires_at = ?
         WHERE resource_type = ? AND resource_key_sha256 = ? AND fencing_token = ?`,
        [
          input.holderId,
          nextToken,
          now,
          now,
          expiresAt,
          resource.type,
          resource.keySha256,
          String(row.fencing_token),
        ]
      )
      if (result.affectedRows !== 1) {
        throw new StaleRunWriterError('admission', 'lease token changed during acquisition')
      }
      tokens.set(resource.type, nextToken)
    }

    const taskFencingToken = tokens.get('task')
    if (!taskFencingToken) throw new Error('Task fencing token was not allocated')
    return {
      holderId: input.holderId,
      taskFencingToken,
      ...(tokens.has('project') ? { projectFencingToken: tokens.get('project') } : {}),
      expiresAt,
      resources,
      supersededRunIds: [...supersededRunIds],
    }
  }

  async bindRunWithClient(
    client: DbClient,
    runId: string,
    admission: RunLeaseAdmission
  ): Promise<void> {
    for (const resource of admission.resources) {
      const token =
        resource.type === 'task'
          ? admission.taskFencingToken
          : admission.projectFencingToken
      const result = await client.execute(
        `UPDATE control_plane_leases SET run_id = ?
         WHERE resource_type = ? AND resource_key_sha256 = ?
           AND holder_id = ? AND fencing_token = ? AND run_id IS NULL`,
        [runId, resource.type, resource.keySha256, admission.holderId, token]
      )
      if (result.affectedRows !== 1) {
        throw new StaleRunWriterError(runId, `could not bind ${resource.type} lease`)
      }
    }
  }

  async assertRunWriterWithClient(
    client: DbClient,
    runId: string,
    requireUnexpired: boolean = true
  ): Promise<RunWriterFence> {
    const run = await client.queryOne<{
      task_id: string | number
      run_type: 'plan' | 'execute'
      status: string
      lease_holder_id: string | null
      task_fencing_token: string | number | null
      project_fencing_token: string | number | null
      writer_version: string | number
    }>(
      `SELECT task_id, run_type, status, lease_holder_id, task_fencing_token,
              project_fencing_token, writer_version
       FROM task_runs WHERE id = ? FOR UPDATE`,
      [runId]
    )
    if (!run?.lease_holder_id || run.task_fencing_token === null) {
      throw new StaleRunWriterError(runId, 'run has no durable fencing evidence')
    }
    const now = await this.databaseNow(client)
    const expected: Array<{ type: LeaseResourceType; token: string }> = [
      { type: 'task', token: String(run.task_fencing_token) },
    ]
    if (run.run_type === 'execute') {
      if (run.project_fencing_token === null) {
        throw new StaleRunWriterError(runId, 'execute run has no project fence')
      }
      expected.push({ type: 'project', token: String(run.project_fencing_token) })
    }
    for (const resource of expected) {
      const lease = await client.queryOne<LeaseRow>(
        `SELECT resource_type, resource_key_sha256, canonical_resource, holder_id,
                fencing_token, run_id, expires_at
         FROM control_plane_leases
         WHERE run_id = ? AND resource_type = ? FOR UPDATE`,
        [runId, resource.type]
      )
      const valid = Boolean(
        lease &&
          lease.holder_id === run.lease_holder_id &&
          String(lease.fencing_token) === resource.token &&
          String(lease.run_id) === runId &&
          (!requireUnexpired || asDate(lease.expires_at).getTime() > now.getTime())
      )
      if (!valid) throw new StaleRunWriterError(runId, `${resource.type} fence no longer matches`)
    }
    return {
      taskId: String(run.task_id),
      runType: run.run_type,
      status: run.status,
      holderId: run.lease_holder_id,
      taskFencingToken: String(run.task_fencing_token),
      ...(run.project_fencing_token !== null
        ? { projectFencingToken: String(run.project_fencing_token) }
        : {}),
      writerVersion: String(run.writer_version),
    }
  }

  async renewRun(runId: string): Promise<Date> {
    return withTransaction(client => this.renewRunWithClient(client, runId))
  }

  async renewRunWithClient(client: DbClient, runId: string): Promise<Date> {
    const fence = await this.assertRunWriterWithClient(client, runId, true)
    const now = await this.databaseNow(client)
    const expiresAt = new Date(now.getTime() + this.leaseTtlMs)
    const expected: Array<{ type: LeaseResourceType; token: string }> = [
      { type: 'task', token: fence.taskFencingToken },
    ]
    if (fence.projectFencingToken) {
      expected.push({ type: 'project', token: fence.projectFencingToken })
    }
    for (const resource of expected) {
      const result = await client.execute(
        `UPDATE control_plane_leases SET heartbeat_at = ?, expires_at = ?
         WHERE run_id = ? AND resource_type = ? AND holder_id = ? AND fencing_token = ?
           AND expires_at > ?`,
        [now, expiresAt, runId, resource.type, fence.holderId, resource.token, now]
      )
      if (result.affectedRows !== 1) {
        throw new StaleRunWriterError(runId, `${resource.type} heartbeat was fenced`)
      }
    }
    return expiresAt
  }

  async releaseWithClient(client: DbClient, runId: string): Promise<RunWriterFence> {
    const fence = await this.assertRunWriterWithClient(client, runId, true)
    const now = await this.databaseNow(client)
    const expected: Array<{ type: LeaseResourceType; token: string }> = [
      { type: 'task', token: fence.taskFencingToken },
    ]
    if (fence.projectFencingToken) expected.push({ type: 'project', token: fence.projectFencingToken })
    for (const resource of expected) {
      const result = await client.execute(
        `UPDATE control_plane_leases
         SET holder_id = NULL, run_id = NULL, heartbeat_at = ?, expires_at = ?
         WHERE run_id = ? AND resource_type = ? AND holder_id = ? AND fencing_token = ?`,
        [now, now, runId, resource.type, fence.holderId, resource.token]
      )
      if (result.affectedRows !== 1) {
        throw new StaleRunWriterError(runId, `${resource.type} release was fenced`)
      }
    }
    return fence
  }

  startHeartbeat(
    runId: string,
    onLeaseLost: (error: Error) => void | Promise<void>
  ): void {
    this.stopHeartbeat(runId)
    const timer = setInterval(() => {
      void this.renewRun(runId).catch(error => {
        this.stopHeartbeat(runId)
        void onLeaseLost(error instanceof Error ? error : new Error(String(error)))
      })
    }, this.heartbeatIntervalMs)
    timer.unref()
    this.heartbeatTimers.set(runId, timer)
  }

  stopHeartbeat(runId: string): void {
    const timer = this.heartbeatTimers.get(runId)
    if (timer) clearInterval(timer)
    this.heartbeatTimers.delete(runId)
  }

  stopAllHeartbeats(): void {
    for (const runId of this.heartbeatTimers.keys()) this.stopHeartbeat(runId)
  }
}
