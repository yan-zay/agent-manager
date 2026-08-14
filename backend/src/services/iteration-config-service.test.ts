import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_ITERATION_CONFIG,
  getIterationConfigSnapshot,
  getIterationConfigValidationError,
  MAX_ITERATIONS,
  MIN_EXECUTION_ITERATIONS,
  MIN_PLAN_ITERATIONS
} from './iteration-config-service.js'

describe('iteration configuration', () => {
  it('uses the existing plan and execution loop defaults', () => {
    assert.deepEqual(DEFAULT_ITERATION_CONFIG, {
      maxPlanIterations: 5,
      maxExecutionIterations: 3
    })
    assert.equal(getIterationConfigValidationError(DEFAULT_ITERATION_CONFIG), null)
  })

  it('requires a complete integer snapshot within the supported ranges', () => {
    assert.match(getIterationConfigValidationError(null) || '', /object/)
    assert.match(
      getIterationConfigValidationError({ maxExecutionIterations: 3 }) || '',
      /maxPlanIterations/
    )
    assert.match(
      getIterationConfigValidationError({
        maxPlanIterations: MIN_PLAN_ITERATIONS - 1,
        maxExecutionIterations: 3
      }) || '',
      /maxPlanIterations/
    )
    assert.match(
      getIterationConfigValidationError({
        maxPlanIterations: 5,
        maxExecutionIterations: MIN_EXECUTION_ITERATIONS - 1
      }) || '',
      /maxExecutionIterations/
    )
    assert.match(
      getIterationConfigValidationError({
        maxPlanIterations: MAX_ITERATIONS + 1,
        maxExecutionIterations: 3
      }) || '',
      /maxPlanIterations/
    )
    assert.match(
      getIterationConfigValidationError({
        maxPlanIterations: 5.5,
        maxExecutionIterations: 3
      }) || '',
      /maxPlanIterations/
    )
  })

  it('returns defensive snapshots', () => {
    const snapshot = getIterationConfigSnapshot()
    snapshot.maxPlanIterations = MAX_ITERATIONS

    assert.deepEqual(getIterationConfigSnapshot(), DEFAULT_ITERATION_CONFIG)
  })
})
