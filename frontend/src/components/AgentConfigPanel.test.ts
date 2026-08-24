import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import AgentConfigPanel from './AgentConfigPanel.vue'
import type {
  ProviderCapabilityManifest,
  ProviderInventory
} from '../types/provider.js'

const apiMocks = vi.hoisted(() => ({
  updateTaskAgentConfig: vi.fn(),
  getProviderCapabilities: vi.fn()
}))

const messageMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn()
}))

vi.mock('../composables/useTaskApi.js', () => ({
  useTaskApi: () => apiMocks
}))

vi.mock('../composables/useApi.js', () => ({
  useApi: () => apiMocks
}))

vi.mock('element-plus', () => ({
  ElMessage: messageMocks
}))

const SwitchStub = defineComponent({
  props: {
    modelValue: { type: Boolean, default: false }
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    return () =>
      h(
        'button',
        {
          class: 'switch-stub',
          onClick: () => {
            const next = !props.modelValue
            emit('update:modelValue', next)
            emit('change', next)
          }
        },
        String(props.modelValue)
      )
  }
})

const SelectStub = defineComponent({
  props: {
    modelValue: { type: String, default: undefined },
    disabled: { type: Boolean, default: false }
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'select',
        {
          'data-model-value': props.modelValue,
          disabled: props.disabled,
          onChange: (event: Event) => {
            const value = (event.target as HTMLSelectElement).value
            emit('update:modelValue', value)
            emit('change', value)
          }
        },
        slots.default?.()
      )
  }
})

const OptionStub = defineComponent({
  props: {
    label: { type: String, required: true },
    value: { type: String, required: true },
    disabled: { type: Boolean, default: false }
  },
  setup(props) {
    return () =>
      h(
        'option',
        {
          value: props.value,
          disabled: props.disabled,
          'data-label': props.label
        },
        props.label
      )
  }
})

function manifest(
  providerId: string,
  supportedRoles: Array<'A' | 'B' | 'C'> = ['A', 'B', 'C']
): ProviderCapabilityManifest {
  return {
    schemaVersion: 1,
    contract: 'ai-factory.agent-harness/v1',
    providerId,
    displayName: providerId === 'codex' ? 'Codex' : 'Writer Only',
    adapterVersion: '1.0.0',
    origin: 'builtin',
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
      configuration: {
        model: true,
        reasoningEffort: providerId === 'codex',
        serviceTier: providerId === 'codex'
      },
      probes: { executableVersion: true, inference: true }
    }
  }
}

const providerInventory: ProviderInventory = {
  schemaVersion: 1,
  providers: [manifest('codex'), manifest('writer-only', ['A'])],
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
      contractGaps: ['No verified reviewer evidence contract']
    }
  ]
}

function mountPanel(provider = 'codex') {
  return mount(AgentConfigPanel, {
    props: {
      taskId: '13',
      agentConfig: [
        {
          role: 'B',
          name: 'Codex',
          provider,
          cliPath: 'task-codex',
          model: 'task-model',
          reasoningEffort: 'high',
          serviceTier: 'priority',
          enabled: true,
          inheritGlobal: false
        }
      ]
    },
    global: {
      stubs: {
        'el-button': {
          template: '<button @click="$emit(\'click\')"><slot /></button>',
          emits: ['click']
        },
        'el-switch': SwitchStub,
        'el-input': {
          template: '<input :value="modelValue" />',
          props: ['modelValue']
        },
        'el-select': SelectStub,
        'el-option': OptionStub,
        'el-alert': {
          props: ['title', 'description'],
          template:
            '<div class="alert-stub">{{ title }} {{ description }}</div>'
        }
      }
    }
  })
}

describe('AgentConfigPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.updateTaskAgentConfig.mockResolvedValue(undefined)
    apiMocks.getProviderCapabilities.mockResolvedValue({
      success: true,
      data: providerInventory
    })
  })

  it('clears task overrides when switching back to global inheritance', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const expandButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '展开')
    if (!expandButton) throw new Error('Expand button not found')
    await expandButton.trigger('click')

    const inputs = wrapper.findAll('input')
    const selects = wrapper.findAll('select')
    expect((inputs[1].element as HTMLInputElement).value).toBe('task-codex')
    expect((inputs[2].element as HTMLInputElement).value).toBe('task-model')
    expect(selects[1].attributes('data-model-value')).toBe('high')
    expect(selects[2].attributes('data-model-value')).toBe('priority')

    await wrapper.find('.switch-stub').trigger('click')
    expect((inputs[1].element as HTMLInputElement).value).toBe('')
    expect((inputs[2].element as HTMLInputElement).value).toBe('')
    expect(selects[1].attributes('data-model-value')).toBeUndefined()
    expect(selects[2].attributes('data-model-value')).toBeUndefined()

    const saveButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '保存配置')
    if (!saveButton) throw new Error('Save button not found')
    await saveButton.trigger('click')
    await flushPromises()

    expect(apiMocks.updateTaskAgentConfig).toHaveBeenCalledOnce()
    const [, configs] = apiMocks.updateTaskAgentConfig.mock.calls[0]
    const payload = configs[0]
    expect(payload.inheritGlobal).toBe(true)
    expect(payload).not.toHaveProperty('cliPath')
    expect(payload).not.toHaveProperty('model')
    expect(payload).not.toHaveProperty('reasoningEffort')
    expect(payload).not.toHaveProperty('serviceTier')
  })

  it('offers only registered providers that satisfy the reviewer contract', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const expandButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '展开')
    if (!expandButton) throw new Error('Expand button not found')
    await expandButton.trigger('click')

    const values = wrapper
      .findAll('option')
      .map((option) => option.attributes('value'))
    expect(values).toContain('codex')
    expect(values).not.toContain('writer-only')
    expect(values).not.toContain('deepseek-harness')
  })

  it('retains and marks a configured provider that is no longer registered', async () => {
    const wrapper = mountPanel('removed-provider')
    await flushPromises()
    const expandButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '展开')
    if (!expandButton) throw new Error('Expand button not found')
    await expandButton.trigger('click')

    const retained = wrapper.find('option[value="removed-provider"]')
    expect(retained.exists()).toBe(true)
    expect(retained.attributes()).toHaveProperty('disabled')
    expect(wrapper.text()).toContain('Provider removed-provider 当前未注册')

    const saveButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '保存配置')
    expect(saveButton?.attributes()).toHaveProperty('disabled')
    expect(apiMocks.updateTaskAgentConfig).not.toHaveBeenCalled()
  })
})
