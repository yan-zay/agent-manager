import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { governanceInternals } from './governance.js'

describe('governance pack route identifiers', () => {
  it('accepts only canonical positive signed BIGINT pack ids', () => {
    assert.equal(governanceInternals.requirePackId('1'), '1')
    assert.equal(
      governanceInternals.requirePackId('9223372036854775807'),
      '9223372036854775807'
    )
    for (const invalid of ['0', '01', '+1', '1.0', '9223372036854775808']) {
      assert.throws(
        () => governanceInternals.requirePackId(invalid),
        /canonical signed BIGINT/
      )
    }
  })
})
