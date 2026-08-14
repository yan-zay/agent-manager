import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  aggregateTaskMonitoring,
  estimateModelCostUsd,
  invocationMonitoringInternals,
  type AgentInvocationRecord,
  type TaskMonitoringRunRow
} from './agent-invocation-service.js'

function invocation(
  id: string,
  role: 'A' | 'B' | 'C',
  runId: string,
  iteration: number,
  inputChars: number,
  outputChars: number,
  status: AgentInvocationRecord['status'] = 'completed'
): AgentInvocationRecord {
  return {
    id,
    taskId: '7',
    runId,
    agentRole: role,
    sourceRoles: role === 'A' ? ['B', 'C'] : ['A'],
    phase: role === 'A' ? 'plan_decision' : 'plan_review',
    iteration,
    provider: 'test',
    readOnly: true,
    status,
    inputChars,
    inputBytes: inputChars * 3,
    outputChars,
    outputBytes: outputChars * 3,
    rawOutputBytes: outputChars * 3,
    peakProcessRssBytes: 0,
    inputTokens: inputChars / 2,
    outputTokens: outputChars / 2,
    estimatedCost: 0.01,
    duration: 100,
    promptSha256: id.padEnd(64, '0'),
    startedAt: new Date()
  }
}

describe('Agent invocation monitoring aggregation', () => {
  it('stores only allowlisted error codes and a diagnostic hash', () => {
    const raw = 'SECRET raw provider diagnostic with provider-token-not-for-storage'
    const reference = invocationMonitoringInternals.safeErrorReference(raw)
    assert.match(reference ?? '', /^UNCLASSIFIED_ERROR sha256:[a-f0-9]{64}$/)
    assert.equal(reference?.includes(raw), false)
    assert.equal(invocationMonitoringInternals.safeErrorCode(raw), undefined)
    assert.equal(
      invocationMonitoringInternals.safeErrorCode('ETIMEDOUT after deadline'),
      'ETIMEDOUT'
    )
  })

  it('uses the dated model pricing snapshot and leaves custom models explicitly unknown', () => {
    assert.equal(estimateModelCostUsd('gpt-5.6-sol', 1_000_000, 1_000_000), 35)
    assert.equal(
      estimateModelCostUsd('gpt-5.6-terra', 1_000_000, 1_000_000),
      14
    )
    assert.equal(estimateModelCostUsd('custom-model', 1_000_000, 1_000_000), 0)
  })

  it('summarizes task loops and per-role character/token traffic', () => {
    const invocations = [
      invocation('1', 'A', '10', 1, 1000, 500),
      invocation('2', 'B', '10', 1, 2000, 600),
      invocation('3', 'C', '10', 2, 2500, 700, 'failed'),
      invocation('4', 'A', '11', 1, 3000, 900)
    ]
    const runs: TaskMonitoringRunRow[] = [
      {
        id: '10',
        run_type: 'plan',
        status: 'completed',
        result: { iterations: 2, converged: true },
        started_at: new Date(),
        completed_at: new Date()
      },
      {
        id: '11',
        run_type: 'execute',
        status: 'running',
        result: null,
        started_at: new Date(),
        completed_at: null
      }
    ]

    const result = aggregateTaskMonitoring(invocations, runs)
    assert.equal(result.summary.planIterations, 2)
    assert.equal(result.summary.executionIterations, 1)
    assert.equal(result.summary.totalInvocations, 4)
    assert.equal(result.summary.failedInvocations, 1)
    assert.equal(result.summary.inputChars, 8500)
    assert.equal(result.summary.estimatedCost, 0.04)
    assert.equal(result.roles.find((role) => role.role === 'A')?.invocations, 2)
    assert.equal(result.roles.find((role) => role.role === 'C')?.failures, 1)
    assert.equal(result.rounds.length, 3)
  })
})
