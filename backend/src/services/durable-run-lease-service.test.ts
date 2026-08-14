import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { DbClient } from '../db.js'
import {
  DurableLeaseConflictError,
  DurableRunLeaseService,
  StaleRunWriterError,
  canonicalizeProjectLeasePath,
  type RunLeaseAdmission
} from './durable-run-lease-service.js'

interface MemoryLease {
  resource_type: 'task' | 'project'
  resource_key_sha256: string
  canonical_resource: string
  holder_id: string | null
  fencing_token: string
  run_id: string | null
  acquired_at: Date | null
  heartbeat_at: Date | null
  expires_at: Date
}

interface MemoryRun {
  task_id: string
  run_type: 'plan' | 'execute'
  status: string
  lease_holder_id: string
  task_fencing_token: string
  project_fencing_token: string | null
  writer_version: string
}

function cloneLease(row: MemoryLease): MemoryLease {
  return {
    ...row,
    acquired_at: row.acquired_at ? new Date(row.acquired_at) : null,
    heartbeat_at: row.heartbeat_at ? new Date(row.heartbeat_at) : null,
    expires_at: new Date(row.expires_at)
  }
}

class MemoryLeaseDatabase {
  now = new Date('2026-08-13T00:00:00.000Z')
  leases = new Map<string, MemoryLease>()
  runs = new Map<string, MemoryRun>()
  failNextLeaseUpdateType?: 'task' | 'project'
  private queue: Promise<void> = Promise.resolve()

  private key(type: string, hash: string): string {
    return `${type}:${hash}`
  }

  async transaction<T>(operation: (client: DbClient) => Promise<T>): Promise<T> {
    let release!: () => void
    const previous = this.queue
    this.queue = new Promise<void>(resolve => {
      release = resolve
    })
    await previous
    const leaseSnapshot = new Map(
      [...this.leases].map(([key, value]) => [key, cloneLease(value)])
    )
    const runSnapshot = new Map([...this.runs].map(([key, value]) => [key, { ...value }]))
    try {
      return await operation(this.client())
    } catch (error) {
      this.leases = leaseSnapshot
      this.runs = runSnapshot
      throw error
    } finally {
      release()
    }
  }

  bindRun(runId: string, taskId: string, runType: 'plan' | 'execute', lease: RunLeaseAdmission) {
    this.runs.set(runId, {
      task_id: taskId,
      run_type: runType,
      status: 'running',
      lease_holder_id: lease.holderId,
      task_fencing_token: lease.taskFencingToken,
      project_fencing_token: lease.projectFencingToken || null,
      writer_version: '0'
    })
  }

  private client(): DbClient {
    return {
      query: async <T>() => [] as T[],
      queryOne: async <T>(sql: string, params: unknown[] = []) => {
        if (sql.includes('UTC_TIMESTAMP(3) AS now')) return { now: new Date(this.now) } as T
        if (sql.includes('FROM task_runs WHERE id = ?')) {
          const run = this.runs.get(String(params[0]))
          return (run ? { ...run } : null) as T | null
        }
        if (sql.includes('FROM control_plane_leases') && sql.includes('WHERE run_id = ?')) {
          const runId = String(params[0])
          const type = String(params[1])
          const lease = [...this.leases.values()].find(
            value => value.run_id === runId && value.resource_type === type
          )
          return (lease ? cloneLease(lease) : null) as T | null
        }
        if (sql.includes('FROM control_plane_leases')) {
          const lease = this.leases.get(this.key(String(params[0]), String(params[1])))
          return (lease ? cloneLease(lease) : null) as T | null
        }
        throw new Error(`Unsupported queryOne SQL: ${sql}`)
      },
      execute: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('INSERT INTO control_plane_leases')) {
          const type = params[0] as 'task' | 'project'
          const hash = String(params[1])
          const key = this.key(type, hash)
          if (!this.leases.has(key)) {
            this.leases.set(key, {
              resource_type: type,
              resource_key_sha256: hash,
              canonical_resource: String(params[2]),
              holder_id: null,
              fencing_token: '0',
              run_id: null,
              acquired_at: null,
              heartbeat_at: null,
              expires_at: new Date('1970-01-01T00:00:00.000Z')
            })
          }
          return { affectedRows: 1, insertId: '0' }
        }
        if (sql.includes('SET holder_id = ?, fencing_token = ?')) {
          const type = params[5] as 'task' | 'project'
          if (this.failNextLeaseUpdateType === type) {
            this.failNextLeaseUpdateType = undefined
            throw new Error('injected lease update failure')
          }
          const lease = this.leases.get(this.key(type, String(params[6])))
          if (!lease || lease.fencing_token !== String(params[7])) {
            return { affectedRows: 0, insertId: '0' }
          }
          Object.assign(lease, {
            holder_id: String(params[0]),
            fencing_token: String(params[1]),
            run_id: null,
            acquired_at: new Date(params[2] as Date),
            heartbeat_at: new Date(params[3] as Date),
            expires_at: new Date(params[4] as Date)
          })
          return { affectedRows: 1, insertId: '0' }
        }
        if (sql.includes('SET run_id = ?')) {
          const lease = this.leases.get(this.key(String(params[1]), String(params[2])))
          if (
            !lease ||
            lease.holder_id !== String(params[3]) ||
            lease.fencing_token !== String(params[4]) ||
            lease.run_id !== null
          ) {
            return { affectedRows: 0, insertId: '0' }
          }
          lease.run_id = String(params[0])
          return { affectedRows: 1, insertId: '0' }
        }
        if (sql.includes('SET heartbeat_at = ?, expires_at = ?')) {
          const lease = [...this.leases.values()].find(
            value => value.run_id === String(params[2]) && value.resource_type === params[3]
          )
          if (
            !lease ||
            lease.holder_id !== String(params[4]) ||
            lease.fencing_token !== String(params[5]) ||
            lease.expires_at.getTime() <= (params[6] as Date).getTime()
          ) {
            return { affectedRows: 0, insertId: '0' }
          }
          lease.heartbeat_at = new Date(params[0] as Date)
          lease.expires_at = new Date(params[1] as Date)
          return { affectedRows: 1, insertId: '0' }
        }
        if (sql.includes('SET holder_id = NULL, run_id = NULL')) {
          const lease = [...this.leases.values()].find(
            value => value.run_id === String(params[2]) && value.resource_type === params[3]
          )
          if (
            !lease ||
            lease.holder_id !== String(params[4]) ||
            lease.fencing_token !== String(params[5])
          ) {
            return { affectedRows: 0, insertId: '0' }
          }
          lease.holder_id = null
          lease.run_id = null
          lease.heartbeat_at = new Date(params[0] as Date)
          lease.expires_at = new Date(params[1] as Date)
          return { affectedRows: 1, insertId: '0' }
        }
        throw new Error(`Unsupported execute SQL: ${sql}`)
      }
    }
  }
}

async function admit(
  database: MemoryLeaseDatabase,
  service: DurableRunLeaseService,
  input: { taskId: string; projectPath?: string; runId: string }
): Promise<RunLeaseAdmission> {
  return database.transaction(async client => {
    const admission = await service.acquireWithClient(client, {
      taskId: input.taskId,
      ...(input.projectPath ? { projectPath: input.projectPath } : {}),
      holderId: service.createHolderId()
    })
    database.bindRun(
      input.runId,
      input.taskId,
      input.projectPath ? 'execute' : 'plan',
      admission
    )
    await service.bindRunWithClient(client, input.runId, admission)
    return admission
  })
}

describe('DurableRunLeaseService', () => {
  it('canonicalizes equivalent project spellings before hashing the lease key', () => {
    assert.equal(canonicalizeProjectLeasePath('.'), canonicalizeProjectLeasePath('./'))
  })

  it('serializes two control-plane instances competing for the same task and project', async () => {
    const database = new MemoryLeaseDatabase()
    const first = new DurableRunLeaseService({ instanceId: 'manager-a', leaseTtlMs: 30_000 })
    const second = new DurableRunLeaseService({ instanceId: 'manager-b', leaseTtlMs: 30_000 })
    const projectPath = process.cwd()

    const outcomes = await Promise.allSettled([
      admit(database, first, { taskId: '1', projectPath, runId: '101' }),
      admit(database, second, { taskId: '1', projectPath, runId: '102' })
    ])

    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
    const rejection = outcomes.find(result => result.status === 'rejected')
    assert.ok(rejection && rejection.reason instanceof DurableLeaseConflictError)
  })

  it('prevents different tasks from writing the same canonical project concurrently', async () => {
    const database = new MemoryLeaseDatabase()
    const first = new DurableRunLeaseService({ instanceId: 'manager-a', leaseTtlMs: 30_000 })
    const second = new DurableRunLeaseService({ instanceId: 'manager-b', leaseTtlMs: 30_000 })
    const projectPath = process.cwd()

    await admit(database, first, { taskId: '1', projectPath, runId: '101' })
    await assert.rejects(
      admit(database, second, { taskId: '2', projectPath, runId: '201' }),
      (error: unknown) =>
        error instanceof DurableLeaseConflictError && error.resourceType === 'project'
    )
  })

  it('allows expiry takeover, increments BIGINT tokens exactly, and rejects the stale writer', async () => {
    const database = new MemoryLeaseDatabase()
    const first = new DurableRunLeaseService({ instanceId: 'manager-a', leaseTtlMs: 10_000 })
    const second = new DurableRunLeaseService({ instanceId: 'manager-b', leaseTtlMs: 10_000 })
    const initial = await admit(database, first, { taskId: '7', runId: '701' })
    const taskLease = [...database.leases.values()].find(row => row.resource_type === 'task')
    const initialRun = database.runs.get('701')
    assert.ok(taskLease)
    assert.ok(initialRun)
    taskLease.fencing_token = '9007199254740993'
    initialRun.task_fencing_token = '9007199254740993'

    database.now = new Date(database.now.getTime() + 10_001)
    const replacement = await admit(database, second, { taskId: '7', runId: '702' })

    assert.equal(initial.taskFencingToken, '1')
    assert.equal(replacement.taskFencingToken, '9007199254740994')
    assert.deepEqual(replacement.supersededRunIds, ['701'])
    await assert.rejects(
      database.transaction(client => first.assertRunWriterWithClient(client, '701')),
      StaleRunWriterError
    )
    await database.transaction(client => second.assertRunWriterWithClient(client, '702'))
  })

  it('renews and releases both fences atomically for the current writer', async () => {
    const database = new MemoryLeaseDatabase()
    const service = new DurableRunLeaseService({ instanceId: 'manager', leaseTtlMs: 30_000 })
    await admit(database, service, {
      taskId: '3',
      projectPath: process.cwd(),
      runId: '301'
    })
    database.now = new Date(database.now.getTime() + 5_000)

    const renewedUntil = await database.transaction(client =>
      service.renewRunWithClient(client, '301')
    )
    assert.equal(renewedUntil.toISOString(), '2026-08-13T00:00:35.000Z')
    await database.transaction(client => service.releaseWithClient(client, '301'))
    assert.ok([...database.leases.values()].every(row => row.holder_id === null))
  })

  it('rolls back a partially acquired task/project set after injected persistence failure', async () => {
    const database = new MemoryLeaseDatabase()
    const failedManager = new DurableRunLeaseService({
      instanceId: 'failed-manager',
      leaseTtlMs: 30_000
    })
    database.failNextLeaseUpdateType = 'task'

    await assert.rejects(
      admit(database, failedManager, {
        taskId: '4',
        projectPath: process.cwd(),
        runId: '401'
      }),
      /injected lease update failure/
    )
    assert.equal(database.leases.size, 0)
    assert.equal(database.runs.size, 0)

    const restartedManager = new DurableRunLeaseService({
      instanceId: 'restarted-manager',
      leaseTtlMs: 30_000
    })
    const admission = await admit(database, restartedManager, {
      taskId: '4',
      projectPath: process.cwd(),
      runId: '402'
    })
    assert.equal(admission.taskFencingToken, '1')
    assert.equal(admission.projectFencingToken, '1')
  })
})
