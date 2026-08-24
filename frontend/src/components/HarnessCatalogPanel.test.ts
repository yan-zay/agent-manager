import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import HarnessCatalogPanel from './HarnessCatalogPanel.vue'
import type { ProviderInventory } from '../types/provider.js'

const inventory: ProviderInventory = {
  schemaVersion: 1,
  providers: [
    {
      schemaVersion: 1,
      contract: 'ai-factory.agent-harness/v1',
      providerId: 'codex',
      displayName: 'Codex',
      adapterVersion: '1.0.0',
      origin: 'builtin',
      defaultExecutable: 'codex',
      supportedRoles: ['A', 'B', 'C'],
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
        configuration: {
          model: true,
          reasoningEffort: true,
          serviceTier: true
        },
        probes: { executableVersion: true, inference: true }
      }
    }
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
      contractGaps: ['No verified workspace-write contract']
    }
  ]
}

describe('HarnessCatalogPanel', () => {
  it('shows DeepSeek Harness as a non-actionable experimental candidate', () => {
    const wrapper = mount(HarnessCatalogPanel, {
      props: { inventory },
      global: {
        stubs: {
          'el-card': {
            template: '<section><slot name="header" /><slot /></section>'
          },
          'el-tag': { template: '<span><slot /></span>' },
          'el-alert': { template: '<div />' },
          'el-skeleton': { template: '<div />' },
          'el-empty': { template: '<div />' },
          'el-link': { template: '<a><slot /></a>' }
        }
      }
    })

    expect(wrapper.text()).toContain('DeepSeek Harness')
    expect(wrapper.text()).toContain('实验候选 · 不可选择')
    expect(wrapper.text()).toContain('上游 0.1.1-rc.2 · 评估于 2026-08-24')
    expect(wrapper.text()).toContain('不提供安装或启用入口')
    expect(wrapper.findAll('button')).toHaveLength(0)
  })
})
