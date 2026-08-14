import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { logRuntimeError, logRuntimeWarning } from './runtime-log.js'

describe('runtime log boundary', () => {
  it('does not write an Agent prompt or stderr while retaining full invocation correlation', () => {
    const secret = 'provider-token-agent-secret-123456'
    const prompt = 'implement the private payroll prompt'
    const lines: string[] = []

    logRuntimeWarning(
      {
        eventType: 'agent.process_stderr',
        taskId: '41',
        runId: '52',
        invocationId: '63',
        provider: 'codex',
        phase: 'execute',
        error: new Error(`${prompt}; stderr token=${secret}`),
        attributes: {
          stderr: `${prompt} ${secret}`,
          prompt,
          stderrBytes: 99,
          role: 'A'
        }
      },
      line => lines.push(line)
    )

    assert.equal(lines.length, 1)
    assert.equal(lines[0].includes(prompt), false)
    assert.equal(lines[0].includes(secret), false)
    const entry = JSON.parse(lines[0]) as Record<string, unknown>
    assert.equal(entry.taskId, '41')
    assert.equal(entry.runId, '52')
    assert.equal(entry.invocationId, '63')
    assert.deepEqual(entry.attributes, {
      stderrBytes: 99,
      role: 'A'
    })
    assert.match(String(entry.errorSha256), /^[a-f0-9]{64}$/)
  })

  it('does not write route input or credentials to console-compatible structured output', () => {
    const secret = 'Bearer route-secret-123456'
    const userInput = 'private human guidance'
    const lines: string[] = []

    logRuntimeError(
      {
        eventType: 'task.route_background_failed',
        requestId: 'request-7',
        taskId: '71',
        runId: '72',
        phase: 'execute',
        error: new Error(`${userInput}; ${secret}`),
        attributes: {
          authorization: secret,
          message: userInput,
          operation: 'execution_loop'
        }
      },
      line => lines.push(line)
    )

    assert.equal(lines.length, 1)
    assert.equal(lines[0].includes(secret), false)
    assert.equal(lines[0].includes(userInput), false)
    const entry = JSON.parse(lines[0]) as Record<string, unknown>
    assert.equal(entry.requestId, 'request-7')
    assert.equal(entry.taskId, '71')
    assert.equal(entry.runId, '72')
    assert.deepEqual(entry.attributes, { operation: 'execution_loop' })
  })
})
