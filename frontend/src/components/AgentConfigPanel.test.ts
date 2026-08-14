import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import AgentConfigPanel from './AgentConfigPanel.vue'

const apiMocks = vi.hoisted(() => ({
  updateTaskAgentConfig: vi.fn()
}))

const messageMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn()
}))

vi.mock('../composables/useTaskApi.js', () => ({
  useTaskApi: () => apiMocks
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

function mountPanel() {
  return mount(AgentConfigPanel, {
    props: {
      taskId: '13',
      agentConfig: [
        {
          role: 'B',
          name: 'Codex',
          provider: 'codex',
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
        'el-input': { template: '<input :value="modelValue" />', props: ['modelValue'] },
        'el-select': {
          template: '<select :data-model-value="modelValue"><slot /></select>',
          props: ['modelValue']
        },
        'el-option': { template: '<option />' },
        'el-alert': { template: '<div />' }
      }
    }
  })
}

describe('AgentConfigPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.updateTaskAgentConfig.mockResolvedValue(undefined)
  })

  it('clears task overrides when switching back to global inheritance', async () => {
    const wrapper = mountPanel()
    const expandButton = wrapper.findAll('button').find(button => button.text() === '展开')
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

    const saveButton = wrapper.findAll('button').find(button => button.text() === '保存配置')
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
})
