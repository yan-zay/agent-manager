import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  aggregateTaskMonitoring,
  type AgentInvocationRecord,
  type TaskMonitoringRunRow,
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
    inputTokens: inputChars / 2,
    outputTokens: outputChars / 2,
    duration: 100,
    promptSha256: id.padEnd(64, '0'),
    startedAt: new Date(),
  }
}

describe('Agent invocation monitoring aggregation', () => {
  it('summarizes task loops and per-role character/token traffic', () => {
    const invocations = [
      invocation('1', 'A', '10', 1, 1000, 500),
      invocation('2', 'B', '10', 1, 2000, 600),
      invocation('3', 'C', '10', 2, 2500, 700, 'failed'),
      invocation('4', 'A', '11', 1, 3000, 900),
    ]
    const runs: TaskMonitoringRunRow[] = [
      {
        id: '10',
        run_type: 'plan',
        status: 'completed',
        result: { iterations: 2, converged: true },
        started_at: new Date(),
        completed_at: new Date(),
      },
      {
        id: '11',
        run_type: 'execute',
        status: 'running',
        result: null,
        started_at: new Date(),
        completed_at: null,
      },
    ]

    const result = aggregateTaskMonitoring(invocations, runs)
    assert.equal(result.summary.planIterations, 2)
    assert.equal(result.summary.executionIterations, 1)
    assert.equal(result.summary.totalInvocations, 4)
    assert.equal(result.summary.failedInvocations, 1)
    assert.equal(result.summary.inputChars, 8500)
    assert.equal(result.roles.find(role => role.role === 'A')?.invocations, 2)
    assert.equal(result.roles.find(role => role.role === 'C')?.failures, 1)
    assert.equal(result.rounds.length, 3)
  })
})
