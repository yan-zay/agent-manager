import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import VerificationProfileEditor from './VerificationProfileEditor.vue'

const apiMocks = vi.hoisted(() => ({
  getVerificationProfile: vi.fn(),
  saveVerificationProfile: vi.fn()
}))
const messageMocks = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }))

vi.mock('../composables/useTaskApi.js', () => ({ useTaskApi: () => apiMocks }))
vi.mock('element-plus', () => ({ ElMessage: messageMocks }))

const InputStub = defineComponent({
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        class: 'text-input',
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value)
      })
  }
})

function mountEditor(projectPath = 'D:/repo') {
  return mount(VerificationProfileEditor, {
    props: { projectPath },
    global: {
      stubs: {
        'el-card': { template: '<section><slot name="header" /><slot /></section>' },
        'el-tag': { template: '<span><slot /></span>' },
        'el-skeleton': { template: '<div />' },
        'el-alert': {
          template: '<div>{{ title }} {{ description }}</div>',
          props: ['title', 'description']
        },
        'el-form': { template: '<form><slot /></form>' },
        'el-form-item': { template: '<label><slot /></label>' },
        'el-input': InputStub,
        'el-input-number': {
          template: '<input class="number-input" :value="modelValue" />',
          props: ['modelValue']
        },
        'el-checkbox': { template: '<span><slot /></span>' },
        'el-button': {
          template: '<button type="button" @click="$emit(\'click\')"><slot /></button>',
          emits: ['click']
        }
      }
    }
  })
}

describe('VerificationProfileEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.getVerificationProfile.mockResolvedValue({
      projectPath: 'D:/repo',
      name: 'Strict',
      commands: [
        { name: 'unit tests', command: 'npm test', required: true, timeout: 120000 }
      ]
    })
    apiMocks.saveVerificationProfile.mockImplementation(
      async (projectPath: string, name: string, commands: unknown[]) => ({
        projectPath,
        name,
        commands
      })
    )
  })

  it('loads and saves name, command, required and timeout fields', async () => {
    const wrapper = mountEditor()
    await flushPromises()

    expect(apiMocks.getVerificationProfile).toHaveBeenCalledWith('D:/repo')
    expect(wrapper.text()).toContain('自定义配置')
    expect(wrapper.text()).toContain('required gate')
    const inputs = wrapper.findAll('.text-input')
    expect((inputs[0].element as HTMLInputElement).value).toBe('Strict')
    expect((inputs[1].element as HTMLInputElement).value).toBe('unit tests')
    expect((inputs[2].element as HTMLInputElement).value).toBe('npm test')
    expect((wrapper.find('.number-input').element as HTMLInputElement).value).toBe('120000')

    const save = wrapper.findAll('button').find(button => button.text() === '保存配置')
    if (!save) throw new Error('Save button not found')
    await save.trigger('click')
    await flushPromises()

    expect(apiMocks.saveVerificationProfile).toHaveBeenCalledWith('D:/repo', 'Strict', [
      { name: 'unit tests', command: 'npm test', required: true, timeout: 120000 }
    ])
    expect(messageMocks.success).toHaveBeenCalledWith('Verification Profile 已保存')
  })

  it('uses the source repository prop for both profile reads and writes', async () => {
    const sourceProjectPath = 'D:/source-repo'
    const wrapper = mountEditor(sourceProjectPath)
    await flushPromises()

    expect(apiMocks.getVerificationProfile).toHaveBeenCalledWith(sourceProjectPath)
    expect(apiMocks.getVerificationProfile).not.toHaveBeenCalledWith(
      'D:/managed-worktrees/task-42'
    )

    const save = wrapper.findAll('button').find(button => button.text() === '保存配置')
    if (!save) throw new Error('Save button not found')
    await save.trigger('click')
    await flushPromises()

    expect(apiMocks.saveVerificationProfile).toHaveBeenCalledWith(
      sourceProjectPath,
      'Strict',
      [{ name: 'unit tests', command: 'npm test', required: true, timeout: 120000 }]
    )
    expect(apiMocks.saveVerificationProfile).not.toHaveBeenCalledWith(
      'D:/managed-worktrees/task-42',
      expect.anything(),
      expect.anything()
    )
  })
})
