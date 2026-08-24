import { describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import request from 'supertest'
import {
  type AgentConfigEntry,
  AGENT_DEFAULTS_VERSION,
  DEFAULT_AGENT_CONFIG,
  getAgentConfigValidationError,
  isAgentDefaultsMigrationApplied,
  isExpectedAgentProbeResponse,
  normalizeAgentConfig,
  settingsRouter
} from './settings.js'
import {
  DEFAULT_CONTENT_LIMITS,
  getContentLimitValidationError
} from '../services/content-limit-service.js'
import { DEFAULT_ITERATION_CONFIG } from '../services/iteration-config-service.js'
import { orchestrator } from '../services/session/agent-orchestrator.js'
import { registerBuiltinProviders } from '../services/agent/provider-registry.js'

const validConfig: AgentConfigEntry[] = [
  {
    role: 'A',
    name: 'Claude',
    provider: 'claude-code',
    cliPath: 'claude',
    enabled: true
  },
  {
    role: 'B',
    name: 'Codex',
    provider: 'codex',
    cliPath: 'codex',
    enabled: true
  },
  {
    role: 'C',
    name: 'Whale',
    provider: 'codewhale',
    cliPath: 'codewhale',
    enabled: false
  }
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
        { ...validConfig[2], role: 'B' }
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
    assert.match(
      getAgentConfigValidationError(
        validConfig.map(entry =>
          entry.role === 'B' ? { ...entry, reasoningEffort: 'extreme' } : entry
        )
      ) || '',
      /reasoningEffort/
    )
    assert.match(
      getAgentConfigValidationError(
        validConfig.map(entry =>
          entry.role === 'B' ? { ...entry, serviceTier: 'standard' } : entry
        )
      ) || '',
      /serviceTier/
    )
    assert.match(
      getAgentConfigValidationError(
        validConfig.map(entry =>
          entry.role === 'B' ? { ...entry, provider: 'deepseek-harness' } : entry
        )
      ) || '',
      /not registered/
    )
    assert.match(
      getAgentConfigValidationError(
        validConfig.map(entry =>
          entry.role === 'A' ? { ...entry, reasoningEffort: 'high' } : entry
        )
      ) || '',
      /does not support reasoningEffort/
    )
  })
})

describe('agent configuration defaults', () => {
  it('defines Codex defaults for all three switchable roles', () => {
    assert.deepEqual(DEFAULT_AGENT_CONFIG, [
      {
        role: 'A',
        name: 'Codex',
        provider: 'codex',
        cliPath: 'codex',
        model: 'gpt-5.6-sol',
        reasoningEffort: 'xhigh',
        serviceTier: 'fast',
        enabled: true
      },
      {
        role: 'B',
        name: 'Codex',
        provider: 'codex',
        cliPath: 'codex',
        model: 'gpt-5.6-terra',
        reasoningEffort: 'xhigh',
        serviceTier: 'default',
        enabled: true
      },
      {
        role: 'C',
        name: 'Codex',
        provider: 'codex',
        cliPath: 'codex',
        model: 'gpt-5.6-terra',
        reasoningEffort: 'xhigh',
        serviceTier: 'default',
        enabled: true
      }
    ])
  })

  it('upgrades only legacy built-in defaults during database load', () => {
    const stored = validConfig.map(entry => {
      if (entry.role === 'B') return { ...entry, model: 'gpt-5.5' }
      if (entry.role === 'C') return { ...entry, model: 'deepseek-v4-pro' }
      return entry
    })

    const normalized = normalizeAgentConfig(stored, true)
    assert.deepEqual(normalized, DEFAULT_AGENT_CONFIG.map(entry => ({
      ...entry,
      enabled: stored.find(candidate => candidate.role === entry.role)?.enabled ?? entry.enabled
    })))

    const versionTwoDefaults = [
      validConfig[0],
      {
        ...validConfig[1],
        model: 'gpt-5.6-sol',
        reasoningEffort: 'medium',
        serviceTier: 'default'
      },
      { ...validConfig[2], model: 'deepseek-v4-flash' }
    ]
    assert.deepEqual(
      normalizeAgentConfig(versionTwoDefaults, true),
      DEFAULT_AGENT_CONFIG.map(entry => ({
        ...entry,
        enabled:
          versionTwoDefaults.find(candidate => candidate.role === entry.role)?.enabled ??
          entry.enabled
      }))
    )
  })

  it('preserves explicit PUT values and non-default providers', () => {
    const explicitOldModel = normalizeAgentConfig(
      validConfig.map(entry =>
        entry.role === 'B'
          ? {
              ...entry,
              model: 'gpt-5.5',
              reasoningEffort: 'high',
              serviceTier: 'flex'
            }
          : entry
      )
    ).find(entry => entry.role === 'B')
    assert.equal(explicitOldModel?.model, 'gpt-5.5')
    assert.equal(explicitOldModel?.reasoningEffort, 'high')
    assert.equal(explicitOldModel?.serviceTier, 'flex')

    const switchedProvider = normalizeAgentConfig(
      validConfig.map(entry =>
        entry.role === 'B' ? { ...entry, provider: 'codewhale' as const } : entry
      ),
      true
    ).find(entry => entry.role === 'B')
    assert.equal(switchedProvider?.model, undefined)
    assert.equal(switchedProvider?.reasoningEffort, undefined)
    assert.equal(switchedProvider?.serviceTier, undefined)

    const customLegacyProvider = normalizeAgentConfig(
      validConfig.map(entry =>
        entry.role === 'A' ? { ...entry, model: 'custom-claude-model' } : entry
      ),
      true
    ).find(entry => entry.role === 'A')
    assert.equal(customLegacyProvider?.provider, 'claude-code')
    assert.equal(customLegacyProvider?.model, 'custom-claude-model')
  })

  it('runs legacy default upgrades only before the persisted version marker', () => {
    assert.equal(isAgentDefaultsMigrationApplied(null), false)
    assert.equal(isAgentDefaultsMigrationApplied('not-json'), false)
    assert.equal(isAgentDefaultsMigrationApplied(JSON.stringify(AGENT_DEFAULTS_VERSION)), true)

    const explicitlySaved = validConfig.map(entry =>
      entry.role === 'B' ? { ...entry, model: 'gpt-5.5' } : entry
    )
    const reloaded = normalizeAgentConfig(
      explicitlySaved,
      !isAgentDefaultsMigrationApplied(JSON.stringify(AGENT_DEFAULTS_VERSION))
    )
    assert.equal(reloaded.find(entry => entry.role === 'B')?.model, 'gpt-5.5')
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

describe('provider capability inventory', () => {
  it('exposes registered manifests and keeps preview candidates non-selectable', async () => {
    registerBuiltinProviders()
    const app = express()
    app.use(express.json())
    app.use('/api/v1/settings', settingsRouter)

    const response = await request(app).get('/api/v1/settings/providers').expect(200)
    assert.equal(response.body.success, true)
    assert.equal(response.body.data.schemaVersion, 1)
    const codex = response.body.data.providers.find(
      (provider: { providerId: string }) => provider.providerId === 'codex'
    )
    assert.ok(codex)
    assert.deepEqual(codex.activation, {
      automatic: false,
      requiresExplicitConfiguration: true
    })
    const deepSeek = response.body.data.candidates.find(
      (candidate: { providerId: string }) => candidate.providerId === 'deepseek-harness'
    )
    assert.ok(deepSeek)
    assert.equal(deepSeek.upstreamVersion, '0.1.1-rc.2')
    assert.equal(deepSeek.assessedAt, '2026-08-24')
    assert.equal(deepSeek.registered, false)
    assert.equal(deepSeek.selectable, false)
  })
})

describe('content limit settings validation', () => {
  it('accepts the complete configurable limit snapshot', () => {
    assert.equal(getContentLimitValidationError(DEFAULT_CONTENT_LIMITS), null)
  })
})

describe('iteration settings routes', () => {
  function createApp() {
    const app = express()
    app.use(express.json())
    app.use('/api/v1/settings', settingsRouter)
    return app
  }

  it('returns the complete global iteration snapshot', async () => {
    const response = await request(createApp()).get('/api/v1/settings/iterations').expect(200)

    assert.deepEqual(response.body, {
      success: true,
      data: DEFAULT_ITERATION_CONFIG
    })
  })

  it('rejects an invalid iteration snapshot before persistence', async () => {
    const response = await request(createApp())
      .put('/api/v1/settings/iterations')
      .send({ maxPlanIterations: 1, maxExecutionIterations: 3 })
      .expect(400)

    assert.equal(response.body.success, false)
    assert.match(response.body.error, /maxPlanIterations/)
  })

  it('rejects changes while an orchestration run is active', async () => {
    const configurationLease = mock.method(
      orchestrator,
      'tryAcquireGlobalConfigurationUpdate',
      () => undefined
    )
    try {
      const response = await request(createApp())
        .put('/api/v1/settings/iterations')
        .send(DEFAULT_ITERATION_CONFIG)
        .expect(409)

      assert.deepEqual(response.body, {
        success: false,
        error: 'Iteration configuration cannot change while a task is active'
      })
    } finally {
      configurationLease.mock.restore()
    }
  })
})
