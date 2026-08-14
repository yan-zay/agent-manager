import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import GovernancePolicyPanel from './GovernancePolicyPanel.vue'

const apiMocks = vi.hoisted(() => ({
  getRiskPolicy: vi.fn(),
  updateRiskPolicy: vi.fn(),
  getTaskTemplates: vi.fn(),
  createTaskTemplate: vi.fn(),
  getTaskTemplateMetrics: vi.fn()
}))

const messageMocks = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn()
}))

vi.mock('../composables/useApi.js', () => ({ useApi: () => apiMocks }))
vi.mock('element-plus', () => ({ ElMessage: messageMocks }))

const InputStub = defineComponent({
  props: { modelValue: { type: String, default: '' }, type: { type: String, default: 'text' } },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () => h(props.type === 'textarea' ? 'textarea' : 'input', {
      value: props.modelValue,
      onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value)
    })
  }
})

const NumberStub = defineComponent({
  props: { modelValue: { type: Number, default: 0 } },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () => h('input', {
      class: 'number-stub',
      type: 'number',
      value: props.modelValue,
      onInput: (event: Event) => emit('update:modelValue', Number((event.target as HTMLInputElement).value))
    })
  }
})

const loadedPolicy = {
  repositoryAllow: [],
  repositoryDeny: ['D:/blocked/**'],
  protectedPaths: ['.github/**', 'backend/schema/**'],
  maxDirectChangedFiles: 50,
  maxDirectChangedBytes: 2 * 1024 * 1024,
  minVerificationCommands: 1,
  disallowVerificationWaiver: true,
  requireScopedPaths: true,
  maxEstimatedCostUsd: 25,
  maxWallClockMs: 2 * 60 * 60 * 1000,
  maxArtifactBytes: 100 * 1024 * 1024
}

function mountPanel() {
  return mount(GovernancePolicyPanel, {
    global: {
      stubs: {
        'el-card': { template: '<section><slot name="header" /><slot /></section>' },
        'el-button': {
          template: '<button type="button" @click="$emit(\'click\')"><slot /></button>',
          emits: ['click']
        },
        'el-alert': { template: '<div>{{ title }}</div>', props: ['title'] },
        'el-input': InputStub,
        'el-input-number': NumberStub,
        'el-switch': { template: '<button class="switch-stub">{{ modelValue }}</button>', props: ['modelValue'] },
        'el-divider': { template: '<div><slot /></div>' },
        'el-row': { template: '<div><slot /></div>' },
        'el-col': { template: '<div><slot /></div>' },
        'el-statistic': { template: '<span>{{ title }} {{ value }}</span>', props: ['title', 'value'] },
        'el-table': { template: '<div><slot /></div>' },
        'el-table-column': { template: '<span />' },
        'el-tag': { template: '<span><slot /></span>' }
      }
    }
  })
}

describe('GovernancePolicyPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.getRiskPolicy.mockResolvedValue({
      success: true,
      data: { version: 5, policySha256: 'a'.repeat(64), policy: structuredClone(loadedPolicy) }
    })
    apiMocks.getTaskTemplates.mockResolvedValue({
      success: true,
      data: [{ id: '1', name: '安全缺陷修复', version: 1, enabled: true, builtIn: true }]
    })
    apiMocks.getTaskTemplateMetrics.mockResolvedValue({
      success: true,
      data: { templatedSamples: 0, manualSamples: 0, reductionRate: null }
    })
    apiMocks.updateRiskPolicy.mockResolvedValue({
      success: true,
      data: { version: 6, policySha256: 'b'.repeat(64), policy: structuredClone(loadedPolicy) }
    })
    apiMocks.createTaskTemplate.mockResolvedValue({ success: true, data: {} })
  })

  it('loads the policy, templates and metrics while stating that real samples are insufficient', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(apiMocks.getRiskPolicy).toHaveBeenCalledOnce()
    expect(apiMocks.getTaskTemplates).toHaveBeenCalledOnce()
    expect(apiMocks.getTaskTemplateMetrics).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('策略 v5')
    expect(wrapper.text()).toContain('aaaaaaaaaaaa…')
    expect(wrapper.text()).toContain('需要模板与手工创建两组真实样本后才能量化下降比例')
    expect(wrapper.text()).toContain('模板样本 0')
  })

  it('saves a cloned editable policy as a new version and refreshes its version evidence', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const fileLimit = wrapper.findAll('.number-stub')[0]
    await fileLimit.setValue(24)

    const save = wrapper.findAll('button').find(button => button.text() === '保存新版本')
    if (!save) throw new Error('Save policy button not found')
    await save.trigger('click')
    await flushPromises()

    expect(apiMocks.updateRiskPolicy).toHaveBeenCalledOnce()
    expect(apiMocks.updateRiskPolicy.mock.calls[0][0]).toMatchObject({
      maxDirectChangedFiles: 24,
      protectedPaths: ['.github/**', 'backend/schema/**'],
      disallowVerificationWaiver: true
    })
    expect(wrapper.text()).toContain('策略 v6')
    expect(messageMocks.success).toHaveBeenCalledWith('风险策略 v6 已生效')
  })
})
