import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isTerminalTaskRunStatus, SessionManager } from './session-manager.js'

class TestableSessionManager extends SessionManager {
  testSafeJsonParse<T>(value: unknown, fallback: T): T {
    return this['safeJsonParse'](value, fallback)
  }

  testRowToSession(row: Record<string, unknown>) {
    return this['rowToSession'](row as never)
  }

  testWithTaskLock<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    return this['withTaskLock'](taskId, operation)
  }
}

function createMockRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    name: 'Test task',
    description: null,
    requirement: 'Test requirement',
    status: 'planning',
    auto_execute: 0,
    ultracode: 0,
    workflow: 0,
    project_name: null,
    project_path: null,
    branch: 'main',
    base_commit: null,
    messages: '[]',
    plan_versions: '[]',
    final_plan: null,
    human_approval: null,
    execution_versions: '[]',
    code_reviews: '[]',
    agent_config: null,
    token_usage: '[]',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    active_run_count: 0,
    ...overrides,
  }
}

describe('SessionManager production logic', () => {
  describe('task run lifecycle', () => {
    it('treats paused runs as active checkpoints, not completed runs', () => {
      assert.equal(isTerminalTaskRunStatus('running'), false)
      assert.equal(isTerminalTaskRunStatus('paused'), false)
      assert.equal(isTerminalTaskRunStatus('completed'), true)
      assert.equal(isTerminalTaskRunStatus('failed'), true)
      assert.equal(isTerminalTaskRunStatus('cancelled'), true)
    })
  })

  const manager = new TestableSessionManager()

  describe('safeJsonParse', () => {
    it('parses valid JSON strings', () => {
      assert.deepEqual(manager.testSafeJsonParse('{"a":1}', {}), { a: 1 })
    })

    it('returns fallback for malformed JSON', () => {
      assert.deepEqual(manager.testSafeJsonParse('{bad', []), [])
    })

    it('returns non-string values directly', () => {
      const value = { a: 1 }
      assert.equal(manager.testSafeJsonParse(value, {}), value)
    })

    it('returns fallback for null and undefined', () => {
      assert.equal(manager.testSafeJsonParse(null, 'fallback'), 'fallback')
      assert.equal(manager.testSafeJsonParse(undefined, 'fallback'), 'fallback')
    })

    it('preserves parsed JSON null', () => {
      assert.equal(manager.testSafeJsonParse('null', 'fallback'), null)
    })

    it('preserves parsed primitive values', () => {
      assert.equal(manager.testSafeJsonParse('0', 1), 0)
      assert.equal(manager.testSafeJsonParse('false', true), false)
    })

    it('returns fallback for an empty string', () => {
      assert.deepEqual(manager.testSafeJsonParse('', []), [])
    })
  })

  describe('rowToSession', () => {
    it('parses messages and plan versions from production row fields', () => {
      const session = manager.testRowToSession(
        createMockRow({
          messages: JSON.stringify([
            {
              id: 'm1',
              role: 'system',
              type: 'system',
              content: 'created',
              timestamp: '2026-01-01',
            },
          ]),
          plan_versions: JSON.stringify([
            { version: 1, content: 'plan', author: 'A', timestamp: '2026-01-01' },
          ]),
        })
      )

      assert.equal(session.messages[0].id, 'm1')
      assert.equal(session.planVersions[0].version, 1)
    })

    it('parses final plan and preserves null', () => {
      const final = manager.testRowToSession(
        createMockRow({
          final_plan: JSON.stringify({
            content: 'final',
            adoptedSuggestions: [],
            rejectedSuggestions: [],
          }),
        })
      )
      const empty = manager.testRowToSession(createMockRow())

      assert.equal(final.finalPlan?.content, 'final')
      assert.equal(empty.finalPlan, null)
    })

    it('preserves BIGINT IDs as strings and normalizes legacy JSON run IDs', () => {
      const session = manager.testRowToSession(
        createMockRow({
          id: '9007199254740993',
          execution_versions: JSON.stringify([
            { version: 1, runId: 12, diff: '', tests: '', report: '', author: 'A' },
          ]),
          code_reviews: JSON.stringify([
            {
              id: 'review-1',
              runId: 13,
              agent: 'B',
              version: 1,
              issues: [],
              suggestions: [],
              overallAssessment: '',
            },
          ]),
        })
      )

      assert.equal(session.id, '9007199254740993')
      assert.equal(session.executionVersions[0].runId, '12')
      assert.equal(session.codeReviews[0].runId, '13')
    })

    it('converts database booleans', () => {
      const enabled = manager.testRowToSession(
        createMockRow({ auto_execute: 1, ultracode: true, workflow: 1 })
      )
      const stringValues = manager.testRowToSession(
        createMockRow({
          auto_execute: '1',
          ultracode: '0',
          workflow: '1',
          active_run_count: '0',
        })
      )
      const disabled = manager.testRowToSession(createMockRow())

      assert.equal(enabled.autoExecute, true)
      assert.equal(enabled.ultracode, true)
      assert.equal(enabled.workflow, true)
      assert.equal(stringValues.autoExecute, true)
      assert.equal(stringValues.ultracode, false)
      assert.equal(stringValues.workflow, true)
      assert.equal(stringValues.isExecuting, false)
      assert.equal(disabled.autoExecute, false)
    })

    it('calculates iteration from real plan messages', () => {
      const messages = [
        { id: '1', role: 'A', type: 'plan', content: 'one', timestamp: '2026-01-01' },
        { id: '2', role: 'B', type: 'review', content: 'review', timestamp: '2026-01-01' },
        { id: '3', role: 'A', type: 'plan', content: 'two', timestamp: '2026-01-01' },
      ]
      const session = manager.testRowToSession(
        createMockRow({ messages: JSON.stringify(messages) })
      )

      assert.equal(session.currentIteration, 2)
    })

    it('keeps an empty task at iteration zero', () => {
      const session = manager.testRowToSession(createMockRow())
      assert.equal(session.currentIteration, 0)
    })

    it('derives execution from a running task run as well as executing status', () => {
      const planningIdle = manager.testRowToSession(createMockRow())
      const planningActive = manager.testRowToSession(createMockRow({ active_run_count: 1 }))
      const executing = manager.testRowToSession(createMockRow({ status: 'executing' }))
      const ready = manager.testRowToSession(createMockRow({ status: 'plan_ready' }))

      assert.equal(planningIdle.isExecuting, false)
      assert.equal(planningActive.isExecuting, true)
      assert.equal(executing.isExecuting, true)
      assert.equal(ready.isExecuting, false)
    })

    it('infers the current agent only for an active run', () => {
      const message = JSON.stringify([
        {
          id: '1',
          role: 'system',
          type: 'action',
          content: 'Codex 开始审查...',
          timestamp: '2026-01-01',
        },
      ])
      const active = manager.testRowToSession(
        createMockRow({ messages: message, active_run_count: 1 })
      )
      const idle = manager.testRowToSession(createMockRow({ messages: message }))

      assert.equal(active.currentAgent, 'B')
      assert.equal(idle.currentAgent, null)
    })

    it('uses global-inheriting defaults when task config is absent', () => {
      const session = manager.testRowToSession(createMockRow())

      assert.deepEqual(
        session.agentConfig.map(config => config.role),
        ['A', 'B', 'C']
      )
      assert.ok(session.agentConfig.every(config => config.inheritGlobal === true))
    })

    it('preserves persisted task-level configuration', () => {
      const session = manager.testRowToSession(
        createMockRow({
          agent_config: JSON.stringify([
            {
              role: 'B',
              name: 'Reviewer',
              provider: 'codex',
              enabled: true,
              inheritGlobal: false,
              model: 'review-model',
            },
          ]),
        })
      )

      assert.equal(session.agentConfig.length, 1)
      assert.equal(session.agentConfig[0].model, 'review-model')
      assert.equal(session.agentConfig[0].inheritGlobal, false)
    })
  })

  describe('withTaskLock', () => {
    it('serializes operations for the same task', async () => {
      const order: string[] = []
      const first = manager.testWithTaskLock('same', async () => {
        order.push('first:start')
        await new Promise(resolve => setTimeout(resolve, 20))
        order.push('first:end')
      })
      const second = manager.testWithTaskLock('same', async () => {
        order.push('second:start')
        order.push('second:end')
      })

      await Promise.all([first, second])
      assert.deepEqual(order, ['first:start', 'first:end', 'second:start', 'second:end'])
    })

    it('allows different tasks to proceed independently', async () => {
      let releaseFirst: (() => void) | undefined
      const blocker = new Promise<void>(resolve => {
        releaseFirst = resolve
      })
      let secondCompleted = false

      const first = manager.testWithTaskLock('one', () => blocker)
      await manager.testWithTaskLock('two', async () => {
        secondCompleted = true
      })

      assert.equal(secondCompleted, true)
      releaseFirst?.()
      await first
    })
  })
})
