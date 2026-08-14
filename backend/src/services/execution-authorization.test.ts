import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  isExecutionAuthorizationCompatible,
  isTerminalTaskRunStatus,
  type TaskRunStatus
} from './session/session-manager.js'

const PLAN = 'plan-sha256'

function authorization(
  authorizationType: string,
  overrides: Record<string, unknown> = {}
) {
  return {
    authorization_type: authorizationType,
    risk_acknowledged: false,
    plan_sha256: PLAN,
    parent_authorization_type: null,
    parent_risk_acknowledged: null,
    parent_plan_sha256: null,
    ...overrides
  }
}

describe('execution authorization policy matrix', () => {
  it('never admits missing or stale-plan authorization', () => {
    assert.equal(isExecutionAuthorizationCompatible(false, undefined, PLAN), false)
    assert.equal(isExecutionAuthorizationCompatible(true, undefined, PLAN), false)
    for (const direct of [false, true]) {
      assert.equal(
        isExecutionAuthorizationCompatible(
          direct,
          authorization('plan_approval', { plan_sha256: 'different-plan' }),
          PLAN
        ),
        false
      )
    }
  })

  it('admits manual execution only through an exact plan approval or continuation record', () => {
    for (const type of ['plan_approval', 'continue_execution', 'retry_execution']) {
      assert.equal(isExecutionAuthorizationCompatible(false, authorization(type), PLAN), true, type)
    }
    for (const type of ['direct_execution_consent', 'direct_execution_plan_grant', 'unknown']) {
      assert.equal(isExecutionAuthorizationCompatible(false, authorization(type), PLAN), false, type)
    }
  })

  it('admits direct execution only through a risk-bearing exact plan grant', () => {
    assert.equal(
      isExecutionAuthorizationCompatible(
        true,
        authorization('direct_execution_plan_grant', { risk_acknowledged: true }),
        PLAN
      ),
      true
    )
    assert.equal(
      isExecutionAuthorizationCompatible(
        true,
        authorization('direct_execution_plan_grant', { risk_acknowledged: false }),
        PLAN
      ),
      false
    )
    assert.equal(
      isExecutionAuthorizationCompatible(true, authorization('plan_approval'), PLAN),
      false
    )
  })

  it('requires direct continuation and retry records to chain to the same risk-bearing grant', () => {
    for (const type of ['continue_execution', 'retry_execution']) {
      const valid = authorization(type, {
        parent_authorization_type: 'direct_execution_plan_grant',
        parent_risk_acknowledged: true,
        parent_plan_sha256: PLAN
      })
      assert.equal(isExecutionAuthorizationCompatible(true, valid, PLAN), true, type)
      for (const invalid of [
        { parent_authorization_type: 'plan_approval' },
        { parent_risk_acknowledged: false },
        { parent_plan_sha256: 'different-plan' }
      ]) {
        assert.equal(
          isExecutionAuthorizationCompatible(true, { ...valid, ...invalid }, PLAN),
          false,
          `${type}: ${JSON.stringify(invalid)}`
        )
      }
    }
  })

  it('classifies every task run status without treating paused as terminal', () => {
    const statuses: TaskRunStatus[] = ['running', 'paused', 'completed', 'failed', 'cancelled']
    for (const status of statuses) {
      assert.equal(
        isTerminalTaskRunStatus(status),
        ['completed', 'failed', 'cancelled'].includes(status),
        status
      )
    }
  })
})
