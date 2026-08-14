import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  assertLegalTaskTransitions,
  isLegalTaskTransition,
  listLegalTaskTransitions,
} from './task-state-machine.js'
import type { TaskStatus } from '../types/session.js'

const statuses: TaskStatus[] = [
  'planning',
  'plan_ready',
  'approved',
  'executing',
  'reviewing',
  'awaiting_acceptance',
  'completed',
  'failed',
  'cancelled'
]

const expectedEdges: Record<TaskStatus, TaskStatus[]> = {
  planning: ['plan_ready', 'executing', 'failed', 'cancelled'],
  plan_ready: ['planning', 'approved', 'executing', 'failed', 'cancelled'],
  approved: ['executing', 'failed', 'cancelled'],
  executing: ['plan_ready', 'approved', 'reviewing', 'awaiting_acceptance', 'failed', 'cancelled'],
  reviewing: ['executing', 'failed', 'cancelled'],
  awaiting_acceptance: ['executing', 'completed', 'failed', 'cancelled'],
  failed: ['planning', 'plan_ready', 'executing', 'cancelled'],
  completed: [],
  cancelled: []
}

describe('task state machine', () => {
  it('allows both explicit approval and direct-execution plan paths', () => {
    assert.equal(isLegalTaskTransition('plan_ready', 'approved'), true)
    assert.equal(isLegalTaskTransition('plan_ready', 'executing'), true)
    assert.equal(isLegalTaskTransition('awaiting_acceptance', 'completed'), true)
    assert.equal(isLegalTaskTransition('failed', 'plan_ready'), true)
  })

  it('makes completed and cancelled terminal and rejects skipped acceptance', () => {
    assert.deepEqual(listLegalTaskTransitions().completed, [])
    assert.deepEqual(listLegalTaskTransitions().cancelled, [])
    assert.equal(isLegalTaskTransition('executing', 'completed'), false)
    assert.throws(
      () => assertLegalTaskTransitions(['executing', 'reviewing'], 'completed'),
      /Illegal task state transition/
    )
  })

  it('matches the complete legal and illegal state transition matrix', () => {
    assert.deepEqual(listLegalTaskTransitions(), expectedEdges)
    for (const from of statuses) {
      for (const to of statuses) {
        const expected = from === to || expectedEdges[from].includes(to)
        assert.equal(isLegalTaskTransition(from, to), expected, `${from} -> ${to}`)
        if (expected) {
          assert.doesNotThrow(() => assertLegalTaskTransitions([from], to), `${from} -> ${to}`)
        } else {
          assert.throws(
            () => assertLegalTaskTransitions([from], to),
            /Illegal task state transition/,
            `${from} -> ${to}`
          )
        }
      }
    }
  })
})
