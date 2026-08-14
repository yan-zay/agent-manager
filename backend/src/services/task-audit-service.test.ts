import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildAuditEventHash, canonicalJson, sha256 } from './task-audit-service.js'

describe('task audit evidence', () => {
  it('canonicalizes object keys recursively for reproducible evidence hashes', () => {
    const left = canonicalJson({ z: 1, nested: { b: 2, a: 1 }, list: [{ y: 2, x: 1 }] })
    const right = canonicalJson({ list: [{ x: 1, y: 2 }], nested: { a: 1, b: 2 }, z: 1 })
    assert.equal(left, right)
    assert.equal(sha256(left), sha256(right))
  })

  it('binds each audit hash to the preceding event', () => {
    const payloadHash = sha256('{}')
    const first = buildAuditEventHash('12', 'task.created', 'request-1', payloadHash)
    const second = buildAuditEventHash('12', 'task.started', 'request-2', payloadHash, first)
    const tampered = buildAuditEventHash('12', 'task.started', 'request-2', payloadHash, '0'.repeat(64))
    assert.notEqual(second, tampered)
  })
})
