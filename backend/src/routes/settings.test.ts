import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getAgentConfigValidationError, isExpectedAgentProbeResponse } from './settings.js'
import {
  DEFAULT_CONTENT_LIMITS,
  getContentLimitValidationError,
} from '../services/content-limit-service.js'

const validConfig = [
  { role: 'A', name: 'Claude', provider: 'claude-code', cliPath: 'claude', enabled: true },
  { role: 'B', name: 'Codex', provider: 'codex', cliPath: 'codex', enabled: true },
  { role: 'C', name: 'Whale', provider: 'codewhale', cliPath: 'codewhale', enabled: false },
]

describe('agent configuration validation', () => {
  it('accepts a complete config with A and one reviewer enabled', () => {
    assert.equal(getAgentConfigValidationError(validConfig), null)
  })

  it('rejects malformed, duplicate, and unusable configs', () => {
    assert.match(getAgentConfigValidationError(null) || '', /format/)
    assert.match(getAgentConfigValidationError(validConfig.slice(0, 2)) || '', /A, B, and C/)
    assert.match(
      getAgentConfigValidationError([
        validConfig[0],
        validConfig[1],
        { ...validConfig[2], role: 'B' },
      ]) || '',
      /Duplicate role/
    )
    assert.match(
      getAgentConfigValidationError(
        validConfig.map(entry => (entry.role === 'A' ? { ...entry, enabled: false } : entry))
      ) || '',
      /Agent A must remain enabled/
    )
    assert.match(
      getAgentConfigValidationError(
        validConfig.map(entry => (entry.role === 'B' ? { ...entry, enabled: false } : entry))
      ) || '',
      /reviewer/
    )
  })
})

describe('agent inference probe validation', () => {
  it('accepts only the requested OK response', () => {
    assert.equal(isExpectedAgentProbeResponse('OK'), true)
    assert.equal(isExpectedAgentProbeResponse(' ok \n'), true)
    assert.equal(isExpectedAgentProbeResponse('OK - ready'), false)
    assert.equal(isExpectedAgentProbeResponse('inspected the workspace'), false)
    assert.equal(isExpectedAgentProbeResponse(''), false)
  })
})

describe('content limit settings validation', () => {
  it('accepts the complete configurable limit snapshot', () => {
    assert.equal(getContentLimitValidationError(DEFAULT_CONTENT_LIMITS), null)
  })
})
