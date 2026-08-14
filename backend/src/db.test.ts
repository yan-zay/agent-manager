import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { acquireWithDeadline, DbPoolSaturatedError } from './db.js'

describe('database pool acquisition boundary', () => {
  it('fails with 503 semantics and releases a connection granted after timeout', async () => {
    let resolvePending!: (value: { release(): void }) => void
    let releases = 0
    const pending = new Promise<{ release(): void }>(resolve => {
      resolvePending = resolve
    })
    await assert.rejects(acquireWithDeadline(pending, 10), error => {
      assert.ok(error instanceof DbPoolSaturatedError)
      assert.equal(error.statusCode, 503)
      return true
    })
    resolvePending({ release: () => releases++ })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(releases, 1)
  })

  it('returns an available connection without releasing ownership', async () => {
    let releases = 0
    const connection = { release: () => releases++ }
    assert.equal(await acquireWithDeadline(Promise.resolve(connection), 100), connection)
    assert.equal(releases, 0)
  })
})
