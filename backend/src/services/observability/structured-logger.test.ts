import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildStructuredLog, writeStructuredLog } from './structured-logger.js'

describe('secret-safe structured logger', () => {
  it('keeps all correlation ids while dropping prompt and secret fields', () => {
    const secret = 'provider-token-do-not-log-this'
    const entry = buildStructuredLog(
      {
        level: 'error',
        eventType: 'agent.invocation_failed',
        requestId: 'request-1',
        taskId: '12',
        runId: '34',
        invocationId: '56',
        provider: 'codex',
        model: secret,
        phase: 'execute',
        error: new Error(`provider rejected ${secret}`),
        attributes: {
          prompt: 'private prompt',
          apiToken: secret,
          authorization: `Bearer ${secret}`,
          reason: `token=${secret}`,
          statusCode: 502,
          retryable: true
        }
      },
      new Date('2026-08-13T00:00:00.000Z')
    )

    assert.equal(entry.requestId, 'request-1')
    assert.equal(entry.taskId, '12')
    assert.equal(entry.runId, '34')
    assert.equal(entry.invocationId, '56')
    assert.equal(entry.model, undefined)
    assert.deepEqual(entry.attributes, { statusCode: 502, retryable: true })
    const serialized = JSON.stringify(entry)
    assert.equal(serialized.includes(secret), false)
    assert.equal(serialized.includes('private prompt'), false)
    assert.match(entry.errorSha256 ?? '', /^[a-f0-9]{64}$/)
  })

  it('drops secret-looking values even when supplied as correlation or labels', () => {
    const serialized = JSON.stringify(
      buildStructuredLog({
        eventType: 'safe.event',
        requestId: 'token=abcdef123456',
        model: 'token=private-model-value',
        attributes: { reason: 'Bearer abcdef123456' }
      })
    )
    assert.equal(serialized.includes('abcdef123456'), false)
    assert.equal(serialized.includes('private-model-value'), false)
  })

  it('writes exactly one JSON object to an injected sink', () => {
    const lines: string[] = []
    writeStructuredLog(
      {
        eventType: 'task.state_changed',
        taskId: '7',
        attributes: { status: 'completed' }
      },
      (line) => lines.push(line)
    )
    assert.equal(lines.length, 1)
    assert.equal(JSON.parse(lines[0]).taskId, '7')
  })
})
