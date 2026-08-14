import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  recoverInterruptedTasks,
  startInterruptedTaskRecoverySweeper,
  type StartupRecoveryStore
} from './startup-recovery.js'

function createRecoveryStore(
  task: { id: number; name: string; status: string; final_plan: string | null },
  runs: Array<{ id: number; run_type: string }>,
  writes: Array<{ sql: string; params?: unknown[] }>,
  options: { activeLease?: boolean; pausedRun?: boolean } = {}
): StartupRecoveryStore {
  return {
    query: async <T>(sql: string) => {
      if (sql.includes('SELECT DISTINCT')) return [task] as T[]
      if (sql.includes('FROM tasks WHERE id = ? FOR UPDATE')) return [task] as T[]
      if (sql.includes('SELECT active_lease.run_id')) {
        return (options.activeLease ? [{ run_id: 'live-run' }] : []) as T[]
      }
      if (sql.includes("status = 'paused'")) {
        return (options.pausedRun ? [{ id: 'paused-run' }] : []) as T[]
      }
      if (sql.includes('SELECT run.id')) return runs as T[]
      return [] as T[]
    },
    execute: async (sql, params) => {
      writes.push({ sql, params })
      return { affectedRows: 1, insertId: 0 }
    }
  }
}

describe('startup recovery', () => {
  it('excludes valid reviewing tasks that have a paused execute run', async () => {
    let selectionSql = ''
    const store: StartupRecoveryStore = {
      query: async <T>(sql: string) => {
        selectionSql = sql
        return [] as T[]
      },
      execute: async () => ({ affectedRows: 0, insertId: 0 }),
    }

    assert.equal(await recoverInterruptedTasks(store), 0)
    assert.match(selectionSql, /paused_run\.status = 'paused'/)
    assert.match(selectionSql, /t\.status = 'reviewing' AND paused_run\.id IS NULL/)
    assert.match(selectionSql, /active_lease\.expires_at > UTC_TIMESTAMP\(3\)/)
  })

  it('cancels an interrupted planning run without destroying the planning state', async () => {
    const writes: Array<{ sql: string; params?: unknown[] }> = []
    const store = createRecoveryStore(
      { id: 4, name: 'plan task', status: 'planning', final_plan: null },
      [{ id: 9, run_type: 'plan' }],
      writes
    )

    assert.equal(await recoverInterruptedTasks(store), 1)
    assert.match(writes[0].sql, /agent_invocations/)
    assert.deepEqual(writes[0].params, [9])
    assert.match(writes[1].sql, /status = 'cancelled'/)
    assert.deepEqual(writes[1].params, [9])
    assert.match(writes[2].sql, /control_plane_leases/)
    assert.deepEqual(writes[2].params, [9])
    assert.deepEqual(writes[3].params, ['planning', 4])
  })

  it('marks a malformed reviewing task without a pause record as failed', async () => {
    const writes: Array<{ sql: string; params?: unknown[] }> = []
    const store = createRecoveryStore(
      { id: 5, name: 'broken review', status: 'reviewing', final_plan: '{}' },
      [],
      writes
    )

    assert.equal(await recoverInterruptedTasks(store), 1)
    assert.equal(writes.length, 1)
    assert.deepEqual(writes[0].params, ['failed', 5])
  })

  it('rolls back the run/task boundary on injected failure and recovers cleanly after restart', async () => {
    const state = { run: 'running', task: 'planning', leaseReleased: false }
    let injectFailure = true
    const createStore = (): StartupRecoveryStore => ({
      query: async <T>(sql: string) => {
        if (sql.includes('SELECT DISTINCT')) {
          return (state.run === 'running'
            ? [{ id: 8, name: 'restart invariant', status: state.task, final_plan: null }]
            : []) as T[]
        }
        if (sql.includes('FROM tasks WHERE id = ? FOR UPDATE')) {
          return [{ id: 8, name: 'restart invariant', status: state.task, final_plan: null }] as T[]
        }
        if (sql.includes('SELECT active_lease.run_id') || sql.includes("status = 'paused'")) {
          return [] as T[]
        }
        return (state.run === 'running' ? [{ id: 18, run_type: 'plan' }] : []) as T[]
      },
      execute: async (sql, params) => {
        if (sql.includes('UPDATE agent_invocations')) return { affectedRows: 1, insertId: 0 }
        if (sql.includes('UPDATE task_runs')) state.run = 'cancelled'
        if (sql.includes('UPDATE control_plane_leases')) {
          if (injectFailure) throw new Error('injected recovery failure')
          state.leaseReleased = true
        }
        if (sql.includes('UPDATE tasks SET status')) state.task = String(params?.[0])
        return { affectedRows: 1, insertId: 0 }
      },
      transaction: async operation => {
        const snapshot = { ...state }
        try {
          return await operation(createStore())
        } catch (error) {
          Object.assign(state, snapshot)
          throw error
        }
      }
    })

    await assert.rejects(recoverInterruptedTasks(createStore()), /injected recovery failure/)
    assert.deepEqual(state, { run: 'running', task: 'planning', leaseReleased: false })

    injectFailure = false
    assert.equal(await recoverInterruptedTasks(createStore()), 1)
    assert.deepEqual(state, { run: 'cancelled', task: 'planning', leaseReleased: true })
  })

  it('rechecks the lease while holding the task lock and never preempts a live instance', async () => {
    const writes: Array<{ sql: string; params?: unknown[] }> = []
    const store = createRecoveryStore(
      { id: 10, name: 'live peer', status: 'executing', final_plan: '{}' },
      [{ id: 20, run_type: 'execute' }],
      writes,
      { activeLease: true }
    )

    assert.equal(await recoverInterruptedTasks(store), 0)
    assert.equal(writes.length, 0)
  })

  it('rolls back invocation, run, task, lease and audit together when recovery audit fails', async () => {
    const state = { run: 'running', task: 'executing', leaseReleased: false }
    const audits: string[] = []
    let failAudit = true
    const createStore = (): StartupRecoveryStore => ({
      query: async <T>(sql: string) => {
        if (sql.includes('SELECT DISTINCT')) {
          return (state.run === 'running'
            ? [{ id: 11, name: 'audit crash', status: state.task, final_plan: '{}' }]
            : []) as T[]
        }
        if (sql.includes('FROM tasks WHERE id = ? FOR UPDATE')) {
          return [{ id: 11, name: 'audit crash', status: state.task, final_plan: '{}' }] as T[]
        }
        if (sql.includes('SELECT active_lease.run_id') || sql.includes("status = 'paused'")) {
          return [] as T[]
        }
        return (state.run === 'running' ? [{ id: 21, run_type: 'execute' }] : []) as T[]
      },
      execute: async (sql, params) => {
        if (sql.includes('UPDATE task_runs')) state.run = 'cancelled'
        if (sql.includes('UPDATE control_plane_leases')) state.leaseReleased = true
        if (sql.includes('UPDATE tasks SET status')) state.task = String(params?.[0])
        return { affectedRows: 1, insertId: 0 }
      },
      appendAuditEvent: async input => {
        if (failAudit) throw new Error('injected audit persistence failure')
        audits.push(input.eventType)
        return String(audits.length)
      },
      transaction: async operation => {
        const snapshot = { ...state }
        const auditLength = audits.length
        try {
          return await operation(createStore())
        } catch (error) {
          Object.assign(state, snapshot)
          audits.splice(auditLength)
          throw error
        }
      }
    })

    await assert.rejects(recoverInterruptedTasks(createStore()), /audit persistence failure/)
    assert.deepEqual(state, { run: 'running', task: 'executing', leaseReleased: false })
    assert.deepEqual(audits, [])

    failAudit = false
    assert.equal(await recoverInterruptedTasks(createStore()), 1)
    assert.deepEqual(state, { run: 'cancelled', task: 'failed', leaseReleased: true })
    assert.deepEqual(audits, [
      'run.recovered_after_lease_expiry',
      'task.recovered_after_lease_expiry'
    ])
  })

  it('periodically recovers a crash after the lease TTL boundary instead of leaving executing forever', async () => {
    let leaseAlive = true
    const state = { run: 'running', task: 'executing' }
    const createStore = (): StartupRecoveryStore => ({
      query: async <T>(sql: string) => {
        if (sql.includes('SELECT DISTINCT')) {
          return (!leaseAlive && state.run === 'running'
            ? [{ id: 12, name: 'crashed run', status: state.task, final_plan: '{}' }]
            : []) as T[]
        }
        if (sql.includes('FROM tasks WHERE id = ? FOR UPDATE')) {
          return [{ id: 12, name: 'crashed run', status: state.task, final_plan: '{}' }] as T[]
        }
        if (sql.includes('SELECT active_lease.run_id')) {
          return (leaseAlive ? [{ run_id: '22' }] : []) as T[]
        }
        if (sql.includes("status = 'paused'")) return [] as T[]
        if (sql.includes('SELECT run.id')) {
          return (state.run === 'running' ? [{ id: 22, run_type: 'execute' }] : []) as T[]
        }
        return [] as T[]
      },
      execute: async (sql, params) => {
        if (sql.includes('UPDATE task_runs')) state.run = 'cancelled'
        if (sql.includes('UPDATE tasks SET status')) state.task = String(params?.[0])
        return { affectedRows: 1, insertId: 0 }
      },
      transaction: async operation => {
        const snapshot = { ...state }
        try {
          return await operation(createStore())
        } catch (error) {
          Object.assign(state, snapshot)
          throw error
        }
      }
    })
    let scheduled: (() => void) | undefined
    let cancelled = false
    const sweeper = startInterruptedTaskRecoverySweeper({
      intervalMs: 25,
      store: createStore(),
      schedule: callback => {
        scheduled = callback
        return {}
      },
      cancel: () => {
        cancelled = true
      }
    })

    assert.equal(await sweeper.sweepNow(), 0)
    assert.deepEqual(state, { run: 'running', task: 'executing' })

    leaseAlive = false
    scheduled?.()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(state, { run: 'cancelled', task: 'failed' })

    sweeper.stop()
    assert.equal(cancelled, true)
  })
})
