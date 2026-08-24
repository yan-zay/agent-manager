import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import CreateTaskDialog from './CreateTaskDialog.vue'
import TaskDependencySelector from './TaskDependencySelector.vue'

const apiMocks = vi.hoisted(() => ({
  getBranches: vi.fn(),
  getResourceSettings: vi.fn(),
  listTaskTemplates: vi.fn(),
  assessTaskRisk: vi.fn()
}))

const messageMocks = vi.hoisted(() => ({
  warning: vi.fn(),
  error: vi.fn()
}))

vi.mock('../composables/useTaskApi.js', () => ({
  useTaskApi: () => apiMocks
}))

vi.mock('../composables/useApi.js', () => ({
  useApi: () => ({ getResourceSettings: apiMocks.getResourceSettings })
}))

vi.mock('element-plus', () => ({
  ElMessage: messageMocks
}))

const InputStub = defineComponent({
  props: {
    modelValue: { type: String, default: '' },
    type: { type: String, default: 'text' }
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h(props.type === 'textarea' ? 'textarea' : 'input', {
        class: 'input-stub',
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value)
      })
  }
})

const SelectStub = defineComponent({
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'select',
        {
          class: 'select-stub',
          value: props.modelValue,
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

const SwitchStub = defineComponent({
  props: {
    modelValue: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false }
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h(
        'button',
        {
          class: 'switch-stub',
          disabled: props.disabled,
          onClick: () => emit('update:modelValue', !props.modelValue)
        },
        String(props.modelValue)
      )
  }
})

const CheckboxStub = defineComponent({
  props: {
    modelValue: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false }
  },
  emits: ['update:modelValue'],
  setup(props, { emit, slots, attrs }) {
    return () =>
      h(
        'button',
        {
          ...attrs,
          class: ['checkbox-stub', attrs.class],
          disabled: props.disabled,
          onClick: () => emit('update:modelValue', !props.modelValue)
        },
        slots.default?.()
      )
  }
})

function mountDialog(options: { withDependencies?: boolean } = {}) {
  return mount(CreateTaskDialog, {
    props: {
      modelValue: true,
      projects: [
        {
          name: 'demo',
          path: 'D:/projects/demo',
          isGitRepo: true,
          currentBranch: 'main'
        }
      ],
      dependencyCandidates: options.withDependencies
        ? [
            {
              id: '9223372036854775807',
              name: '上游 BIGINT 任务',
              status: 'completed'
            }
          ]
        : []
    },
    global: {
      stubs: {
        'el-dialog': {
          template: '<div><slot /><slot name="footer" /></div>',
          props: ['modelValue']
        },
        'el-form': { template: '<form><slot /></form>' },
        'el-form-item': { template: '<div><slot /></div>' },
        'el-divider': { template: '<div><slot /></div>' },
        'el-input': InputStub,
        'el-select': SelectStub,
        'el-option': {
          template: '<option :value="value"><slot />{{ label }}</option>',
          props: ['value', 'label']
        },
        'el-option-group': { template: '<optgroup><slot /></optgroup>' },
        'el-switch': SwitchStub,
        'el-checkbox': CheckboxStub,
        'el-alert': {
          template:
            '<div class="alert-stub">{{ title }} {{ description }}</div>',
          props: ['title', 'description']
        },
        'el-tag': { template: '<span><slot /></span>' },
        'el-button': {
          template:
            '<button type="button" @click="$emit(\'click\')"><slot /></button>',
          emits: ['click']
        }
      }
    }
  })
}

describe('CreateTaskDialog unattended execution', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.getBranches.mockResolvedValue({
      current: 'main',
      local: ['main'],
      remote: []
    })
    apiMocks.listTaskTemplates.mockResolvedValue([])
    apiMocks.assessTaskRisk.mockResolvedValue({
      policyVersion: 1,
      policySha256: 'f'.repeat(64),
      inputSha256: 'e'.repeat(64),
      riskLevel: 'low',
      requestedDirectExecution: true,
      directExecutionAllowed: true,
      reasons: ['低风险任务满足直接执行策略']
    })
    apiMocks.getResourceSettings.mockResolvedValue({
      success: true,
      data: {
        taskBudgetDefaults: {
          tokens: 1_000_000,
          estimatedCostUsd: 25,
          wallClockMs: 3_600_000,
          artifactBytes: 104_857_600,
          outputBytes: 10_485_760,
          processRssBytes: 2_147_483_648
        }
      }
    })
  })

  it('defaults off and requires an explicit risk acknowledgement before creation', async () => {
    const wrapper = mountDialog()
    expect(wrapper.find('.switch-stub').text()).toBe('false')
    expect(wrapper.find('.alert-stub').exists()).toBe(false)

    const inputs = wrapper.findAll('.input-stub')
    await inputs[0].setValue('无人值守任务')
    await inputs[1].setValue('实现并验证需求')
    await wrapper.findAll('.select-stub')[1].setValue('D:/projects/demo')
    await flushPromises()

    await wrapper.find('.switch-stub').trigger('click')
    await flushPromises()
    expect(wrapper.find('.alert-stub').text()).toContain('高风险')
    expect(wrapper.text()).toContain('即使方案达到最大迭代次数仍未收敛')
    expect(wrapper.text()).toContain('D:/projects/demo')
    expect(wrapper.text()).toContain('1,000,000 Token')
    expect(wrapper.text()).toContain('预估费用')
    expect(wrapper.text()).toContain('不会自动 commit、push、merge')
    expect(apiMocks.getResourceSettings).toHaveBeenCalledTimes(1)

    const createButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '创建')
    if (!createButton) throw new Error('Create button not found')
    await createButton.trigger('click')
    expect(wrapper.emitted('create')).toBeUndefined()
    expect(messageMocks.warning).toHaveBeenCalledWith(
      '请先确认无人值守执行的高风险提示'
    )

    await wrapper.find('.unattended-risk-confirmation').trigger('click')
    await createButton.trigger('click')

    expect(wrapper.emitted('create')).toHaveLength(1)
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
      name: '无人值守任务',
      requirement: '实现并验证需求',
      autoExecute: true,
      directExecutionRiskAccepted: true,
      projectPath: 'D:/projects/demo',
      pathPolicy: { allow: [], deny: [] }
    })
  })

  it('emits task-level allow/deny rules and a reasoned verification waiver', async () => {
    const wrapper = mountDialog()
    const inputs = wrapper.findAll('.input-stub')
    await inputs[0].setValue('策略任务')
    await inputs[1].setValue('只修改源代码')
    await inputs[2].setValue('src/**\nsrc/**')
    await inputs[3].setValue('src/secrets/**')

    const waiverToggle = wrapper
      .findAll('.checkbox-stub')
      .find((button) => button.text().includes('申请显式 waiver'))
    if (!waiverToggle) throw new Error('Verification waiver toggle not found')
    await waiverToggle.trigger('click')
    const updatedInputs = wrapper.findAll('.input-stub')
    await updatedInputs[4].setValue(
      '该任务仅修改规范文档，由人工逐页核对内容。'
    )

    const createButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '创建')
    if (!createButton) throw new Error('Create button not found')
    await createButton.trigger('click')

    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
      pathPolicy: { allow: ['src/**'], deny: ['src/secrets/**'] },
      verificationWaiver: {
        reason: '该任务仅修改规范文档，由人工逐页核对内容。',
        expiresAt: expect.any(String)
      }
    })
  })

  it('invalidates an acknowledged assessment when a risk-bearing input changes', async () => {
    const wrapper = mountDialog()
    const inputs = wrapper.findAll('.input-stub')
    await inputs[0].setValue('风险输入漂移任务')
    await inputs[1].setValue('实现受控范围内的需求')
    await wrapper.findAll('.select-stub')[1].setValue('D:/projects/demo')
    await wrapper.find('.switch-stub').trigger('click')
    await flushPromises()

    const confirmation = wrapper.find('.unattended-risk-confirmation')
    expect(confirmation.attributes('disabled')).toBeUndefined()
    await confirmation.trigger('click')

    await wrapper.findAll('.input-stub')[2].setValue('src/**')
    await flushPromises()
    expect(
      wrapper.find('.unattended-risk-confirmation').attributes('disabled')
    ).toBeDefined()

    const createButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '创建')
    if (!createButton) throw new Error('Create button not found')
    await createButton.trigger('click')
    expect(wrapper.emitted('create')).toBeUndefined()
    expect(messageMocks.warning).toHaveBeenCalledWith(
      '请先确认无人值守执行的高风险提示'
    )

    wrapper.unmount()
  })

  it('mounts the dependency selector and emits exact dependency IDs in the create payload', async () => {
    const wrapper = mountDialog({ withDependencies: true })
    const selector = wrapper.findComponent(TaskDependencySelector)
    expect(selector.exists()).toBe(true)
    await selector.vm.$emit('update:modelValue', ['9223372036854775807'])

    const inputs = wrapper.findAll('.input-stub')
    await inputs[0].setValue('复合任务')
    await inputs[1].setValue('等待上游完成后执行')

    const createButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '创建')
    if (!createButton) throw new Error('Create button not found')
    await createButton.trigger('click')

    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
      dependencyTaskIds: ['9223372036854775807']
    })
  })
})
