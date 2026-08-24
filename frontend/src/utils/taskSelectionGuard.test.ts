import { describe, expect, it } from 'vitest'
import { createTaskSelectionGuard } from './taskSelectionGuard.js'

describe('task selection guard', () => {
  it('rejects a late A response and stale callbacks after B becomes current', () => {
    const guard = createTaskSelectionGuard()
    const taskA = guard.begin('13')
    const taskB = guard.begin('14')

    expect(guard.isCurrent(taskB)).toBe(true)
    expect(guard.isCurrent(taskA)).toBe(false)

    guard.clear()
    expect(guard.isCurrent(taskB)).toBe(false)
  })
})
