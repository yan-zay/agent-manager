import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DbClient } from '../db.js'
import {
  TaskDependenciesBlockedError,
  assertTaskDependenciesCompletedWithClient,
  findTaskDependencyCycle,
  getTaskDependencyAdmissionProjection,
  initializeTaskDependenciesWithClient
} from './task-dependency-service.js'

describe('task dependency graph', () => {
  it('accepts disconnected DAGs and reports a stable multi-hop cycle', () => {
    assert.equal(
      findTaskDependencyCycle([
        { taskId: '4', dependsOnTaskId: '2' },
        { taskId: '4', dependsOnTaskId: '3' },
        { taskId: '2', dependsOnTaskId: '1' },
        { taskId: '8', dependsOnTaskId: '7' }
      ]),
      null
    )
    assert.deepEqual(
      findTaskDependencyCycle([
        { taskId: '3', dependsOnTaskId: '1' },
        { taskId: '1', dependsOnTaskId: '2' },
        { taskId: '2', dependsOnTaskId: '3' }
      ]),
      ['1', '2', '3', '1']
    )
  })

  it('detects a self-loop even when other components are valid', () => {
    assert.deepEqual(
      findTaskDependencyCycle([
        { taskId: '1', dependsOnTaskId: '9' },
        { taskId: '5', dependsOnTaskId: '5' }
      ]),
      ['5', '5']
    )
  })

  it('binds the admission gate to a canonical numeric dependency set', () => {
    assert.deepEqual(
      getTaskDependencyAdmissionProjection({
        taskId: '13',
        ready: true,
        dependencyCount: 3,
        completedCount: 3,
        blockedReason: null,
        dependencies: ['10', '2', '9007199254740993'].map(taskId => ({
          taskId,
          name: `task-${taskId}`,
          status: 'completed' as const,
          createdAt: new Date(0),
          updatedAt: new Date(0)
        })),
        blockedBy: []
      }),
      {
        dependencyTaskIds: ['2', '10', '9007199254740993'],
        completedCount: 3,
        admittedReady: true
      }
    )
  })

  it('rejects non-canonical BIGINT aliases at the service boundary', async () => {
    const unexpectedClient = {
      async query() {
        throw new Error('unexpected query')
      },
      async queryOne() {
        throw new Error('unexpected queryOne')
      },
      async execute() {
        throw new Error('unexpected execute')
      }
    } as DbClient
    await assert.rejects(
      initializeTaskDependenciesWithClient(unexpectedClient, {
        taskId: '13',
        dependencyTaskIds: ['01'],
        actorLabel: 'unit-test',
        actorType: 'human',
        requestId: 'canonical-id-test'
      }),
      /canonical positive BIGINT strings/
    )
  })
})

describe('task dependency admission gate', () => {
  function clientWithDependencies(
    rows: Array<{ id: string; status: 'planning' | 'completed' | 'failed' }>
  ): DbClient {
    return {
      async query<T>(sql: string): Promise<T[]> {
        assert.match(sql, /FOR SHARE/)
        assert.doesNotMatch(sql, /status <> 'completed'/)
        return rows as T[]
      },
      async queryOne() {
        throw new Error('unexpected queryOne')
      },
      async execute() {
        throw new Error('unexpected execute')
      }
    }
  }

  it('share-locks every upstream row and allows only all-completed dependencies', async () => {
    await assert.doesNotReject(
      assertTaskDependenciesCompletedWithClient(
        clientWithDependencies([
          { id: '1', status: 'completed' },
          { id: '2', status: 'completed' }
        ]),
        '3'
      )
    )
  })

  it('rejects a non-canonical target before querying dependency rows', async () => {
    await assert.rejects(
      assertTaskDependenciesCompletedWithClient(clientWithDependencies([]), '03'),
      /canonical positive BIGINT string/
    )
  })

  it('fails closed with structured blocker identities and statuses', async () => {
    await assert.rejects(
      assertTaskDependenciesCompletedWithClient(
        clientWithDependencies([
          { id: '1', status: 'completed' },
          { id: '2', status: 'planning' },
          { id: '4', status: 'failed' }
        ]),
        '3'
      ),
      (error: unknown) => {
        assert.ok(error instanceof TaskDependenciesBlockedError)
        assert.equal(error.statusCode, 409)
        assert.deepEqual(error.blockers, [
          { taskId: '2', status: 'planning' },
          { taskId: '4', status: 'failed' }
        ])
        return true
      }
    )
  })
})
