import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AgentAdapter, AgentResult } from '../../types/agent.js'
import {
  PROVIDER_HARNESS_CONTRACT,
  PROVIDER_MANIFEST_SCHEMA_VERSION,
  ProviderContractError,
  type HarnessRole,
  type ProviderCapabilityManifest
} from './provider-contract.js'
import {
  BUILTIN_PROVIDER_MANIFESTS,
  PROVIDER_CANDIDATE_ASSESSMENTS,
  ProviderRegistry,
  getProviderContractBinding,
  getProviderManifest,
  getProviderSelectionContractError
} from './provider-registry.js'

const successResult: AgentResult = {
  success: true,
  content: 'OK',
  duration: 1,
  usage: { inputTokens: 1, outputTokens: 1 }
}

function createFakeAdapter(provider: string, role: HarnessRole): AgentAdapter {
  return {
    role,
    name: provider,
    provider,
    cliPath: provider,
    isAvailable: async () => true,
    stopByTaskId: () => undefined,
    execute: async () => successResult,
    generatePlan: async () => successResult,
    reviewPlan: async () => successResult,
    executeDevelopment: async () => successResult,
    reviewCode: async () => successResult
  }
}

function compiledManifest(
  providerId: string,
  roles: HarnessRole[] = ['A', 'B', 'C']
): ProviderCapabilityManifest {
  const manifest = structuredClone(BUILTIN_PROVIDER_MANIFESTS[1])
  return {
    ...manifest,
    providerId,
    displayName: providerId,
    origin: 'compiled',
    supportedRoles: roles
  }
}

describe('compiled provider registry', () => {
  it('publishes versioned, explicit-only manifests for every builtin', () => {
    assert.deepEqual(
      BUILTIN_PROVIDER_MANIFESTS.map(manifest => manifest.providerId),
      ['claude-code', 'codex', 'codewhale']
    )
    for (const manifest of BUILTIN_PROVIDER_MANIFESTS) {
      assert.equal(manifest.schemaVersion, PROVIDER_MANIFEST_SCHEMA_VERSION)
      assert.equal(manifest.contract, PROVIDER_HARNESS_CONTRACT)
      assert.deepEqual(manifest.activation, {
        automatic: false,
        requiresExplicitConfiguration: true
      })
      const binding = getProviderContractBinding(manifest.providerId)
      assert.equal(binding?.adapterVersion, manifest.adapterVersion)
      assert.match(binding?.manifestSha256 || '', /^[a-f0-9]{64}$/)
    }
  })

  it('registers a compiled factory and returns immutable manifest snapshots', () => {
    const registry = new ProviderRegistry()
    const manifest = compiledManifest('example-harness')
    registry.register(manifest, (role) => createFakeAdapter('example-harness', role))

    const snapshot = registry.getManifest('example-harness')
    assert.ok(snapshot)
    snapshot.displayName = 'mutated by caller'
    assert.equal(registry.getManifest('example-harness')?.displayName, 'example-harness')
    assert.equal(
      registry.createAdapter('example-harness', 'B', 'example')?.provider,
      'example-harness'
    )
  })

  it('rejects automatic activation, incomplete role capabilities, and duplicate ids', () => {
    const registry = new ProviderRegistry()
    assert.throws(
      () =>
        registry.register({} as ProviderCapabilityManifest, role =>
          createFakeAdapter('malformed-harness', role)
        ),
      /activation must be an object/
    )
    const automatic = compiledManifest('automatic-harness')
    ;(automatic.activation as { automatic: boolean }).automatic = true
    assert.throws(
      () => registry.register(automatic, role => createFakeAdapter('automatic-harness', role)),
      ProviderContractError
    )

    const incomplete = compiledManifest('incomplete-harness', ['B'])
    incomplete.capabilities.sandbox.readOnly = false
    assert.throws(
      () => registry.register(incomplete, role => createFakeAdapter('incomplete-harness', role)),
      /sandbox\.readOnly/
    )

    const valid = compiledManifest('duplicate-harness')
    registry.register(valid, role => createFakeAdapter('duplicate-harness', role))
    assert.throws(
      () => registry.register(valid, role => createFakeAdapter('duplicate-harness', role)),
      /already registered/
    )
  })

  it('fails closed for unsupported roles and a factory that returns the wrong identity', () => {
    const registry = new ProviderRegistry()
    const reviewerOnly = compiledManifest('reviewer-harness', ['B', 'C'])
    let factoryCalls = 0
    registry.register(reviewerOnly, role => {
      factoryCalls += 1
      return createFakeAdapter('reviewer-harness', role)
    })
    assert.match(registry.getRoleContractError('reviewer-harness', 'A') || '', /does not support/)
    assert.equal(registry.createAdapter('reviewer-harness', 'A', 'reviewer'), undefined)
    assert.equal(factoryCalls, 0)

    const lying = compiledManifest('lying-harness')
    registry.register(lying, role => createFakeAdapter('different-provider', role))
    assert.equal(registry.createAdapter('lying-harness', 'A', 'lying'), undefined)
  })

  it('keeps DeepSeek Harness research visible but outside all selection paths', () => {
    const candidate = PROVIDER_CANDIDATE_ASSESSMENTS.find(
      assessment => assessment.providerId === 'deepseek-harness'
    )
    assert.ok(candidate)
    assert.equal(candidate.upstreamVersion, '0.1.1-rc.2')
    assert.equal(candidate.assessedAt, '2026-08-24')
    assert.equal(candidate.registered, false)
    assert.equal(candidate.selectable, false)
    assert.equal(getProviderManifest('deepseek-harness'), undefined)
    assert.match(
      getProviderSelectionContractError({ providerId: 'deepseek-harness', role: 'A' }) || '',
      /not registered/
    )

    const registry = new ProviderRegistry()
    const unverifiedPreview = compiledManifest('deepseek-harness')
    unverifiedPreview.capabilities.lifecycle.taskScopedCancellation = false
    assert.throws(
      () =>
        registry.register(unverifiedPreview, role => createFakeAdapter('deepseek-harness', role)),
      /taskScopedCancellation/
    )
  })
})
