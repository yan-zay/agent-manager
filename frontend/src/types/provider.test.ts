import { describe, expect, it } from 'vitest'
import type {
  ProviderCapabilityManifest,
  ProviderInventory
} from './provider.js'
import {
  getConfiguredProviderIssue,
  getProviderRoleContractError,
  getProviderSelectOptions
} from './provider.js'

function provider(
  providerId: string,
  supportedRoles: Array<'A' | 'B' | 'C'>
): ProviderCapabilityManifest {
  return {
    schemaVersion: 1,
    contract: 'ai-factory.agent-harness/v1',
    providerId,
    displayName: providerId,
    adapterVersion: '1.0.0',
    origin: 'compiled',
    defaultExecutable: providerId,
    supportedRoles,
    activation: { automatic: false, requiresExplicitConfiguration: true },
    capabilities: {
      operations: {
        generatePlan: true,
        reviewPlan: true,
        executeDevelopment: true,
        reviewCode: true
      },
      sandbox: { readOnly: true, workspaceWrite: true },
      evidence: {
        resultTransport: 'jsonl',
        exactTokenUsage: true,
        structuredErrors: true
      },
      lifecycle: { taskScopedCancellation: true, disposableProcess: true },
      configuration: { model: true, reasoningEffort: true, serviceTier: true },
      probes: { executableVersion: true, inference: true }
    }
  }
}

const inventory: ProviderInventory = {
  schemaVersion: 1,
  providers: [
    provider('all-roles', ['A', 'B', 'C']),
    provider('writer-only', ['A'])
  ],
  candidates: [
    {
      schemaVersion: 1,
      providerId: 'deepseek-harness',
      displayName: 'DeepSeek Harness',
      upstreamVersion: '0.1.1-rc.2',
      assessedAt: '2026-08-24',
      status: 'contract-incomplete-preview',
      registered: false,
      selectable: false,
      source: 'https://github.com/deepseek-ai/deepseek-harness',
      contractGaps: ['No task-scoped cancellation contract']
    }
  ]
}

describe('provider role selection', () => {
  it('excludes candidates and providers that do not satisfy the requested role', () => {
    const options = getProviderSelectOptions(inventory, 'B', 'all-roles')
    expect(options.map((option) => option.providerId)).toEqual(['all-roles'])
    expect(
      options.some((option) => option.providerId === 'deepseek-harness')
    ).toBe(false)
  })

  it('retains an unavailable configured id as a disabled red-state option', () => {
    const options = getProviderSelectOptions(inventory, 'C', 'removed-provider')
    expect(options[0]).toMatchObject({
      providerId: 'removed-provider',
      disabled: true,
      configuredUnavailable: true
    })
    expect(
      getConfiguredProviderIssue(inventory, 'C', 'removed-provider')
    ).toContain('已保留原值')
  })

  it('requires read-only review capabilities for B and C', () => {
    const unsafeReviewer = provider('unsafe-reviewer', ['B'])
    unsafeReviewer.capabilities.sandbox.readOnly = false
    expect(getProviderRoleContractError(unsafeReviewer, 'B')).toContain(
      '只读沙箱'
    )
  })
})
