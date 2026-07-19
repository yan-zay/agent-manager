import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { recoverInterruptedTasks, type StartupRecoveryStore } from './startup-recovery.js'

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
  })

  it('cancels an interrupted planning run without destroying the planning state', async () => {
    const writes: Array<{ sql: string; params?: unknown[] }> = []
    let queryCount = 0
    const store: StartupRecoveryStore = {
      query: async <T>() => {
        queryCount++
        if (queryCount === 1) {
          return [{ id: 4, name: 'plan task', status: 'planning', final_plan: null }] as T[]
        }
        return [{ id: 9, run_type: 'plan' }] as T[]
      },
      execute: async (sql, params) => {
        writes.push({ sql, params })
        return { affectedRows: 1, insertId: 0 }
      },
    }

    assert.equal(await recoverInterruptedTasks(store), 1)
    assert.match(writes[0].sql, /agent_invocations/)
    assert.match(writes[1].sql, /status = 'cancelled'/)
    assert.deepEqual(writes[1].params, [9])
    assert.deepEqual(writes[2].params, ['planning', 4])
  })

  it('marks a malformed reviewing task without a pause record as failed', async () => {
    const writes: Array<{ sql: string; params?: unknown[] }> = []
    let queryCount = 0
    const store: StartupRecoveryStore = {
      query: async <T>() => {
        queryCount++
        if (queryCount === 1) {
          return [{ id: 5, name: 'broken review', status: 'reviewing', final_plan: '{}' }] as T[]
        }
        return [] as T[]
      },
      execute: async (sql, params) => {
        writes.push({ sql, params })
        return { affectedRows: 1, insertId: 0 }
      },
    }

    assert.equal(await recoverInterruptedTasks(store), 1)
    assert.equal(writes.length, 2)
    assert.match(writes[0].sql, /agent_invocations/)
    assert.deepEqual(writes[1].params, ['failed', 5])
  })
})
