import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  countCharacters,
  DEFAULT_CONTENT_LIMITS,
  getContentLimitValidationError,
  getTextLimitError,
  MAX_CONTENT_LIMIT,
} from './content-limit-service.js'

describe('content limit configuration', () => {
  it('accepts the lossless large-limit defaults', () => {
    assert.equal(getContentLimitValidationError(DEFAULT_CONTENT_LIMITS), null)
    assert.equal(DEFAULT_CONTENT_LIMITS.agents.A.inputChars, 2_000_000)
    assert.equal(DEFAULT_CONTENT_LIMITS.taskFields.requirementChars, 500_000)
  })

  it('validates every role and numeric boundary', () => {
    assert.match(getContentLimitValidationError(null) || '', /object/)
    assert.match(
      getContentLimitValidationError({
        ...DEFAULT_CONTENT_LIMITS,
        agents: {
          ...DEFAULT_CONTENT_LIMITS.agents,
          C: { inputChars: MAX_CONTENT_LIMIT + 1, outputChars: 1000 },
        },
      }) || '',
      /agents\.C\.inputChars/
    )
  })

  it('counts Unicode code points and reports explicit overflow without truncating', () => {
    assert.equal(countCharacters('中文A😀'), 4)
    assert.equal(getTextLimitError('message', '完整内容', 4), null)
    assert.match(getTextLimitError('message', '完整内容', 3) || '', /received 4/)
  })
})
