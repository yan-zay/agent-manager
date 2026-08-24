import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isCanonicalPositiveBigIntId } from './positive-bigint-id.js'

describe('canonical positive BIGINT IDs', () => {
  it('accepts the signed BIGINT range without numeric coercion', () => {
    assert.equal(isCanonicalPositiveBigIntId('1'), true)
    assert.equal(isCanonicalPositiveBigIntId('9007199254740993'), true)
    assert.equal(isCanonicalPositiveBigIntId('9223372036854775807'), true)
  })

  it('rejects aliases, malformed values, and overflow', () => {
    for (const value of ['0', '00', '01', '+1', ' 1', '1 ', '-1', '1.0', '9223372036854775808']) {
      assert.equal(isCanonicalPositiveBigIntId(value), false, value)
    }
    assert.equal(isCanonicalPositiveBigIntId(1), false)
  })
})
