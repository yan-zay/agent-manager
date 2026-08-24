import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import DraftDeliveryPanel from './DraftDeliveryPanel.vue'

const apiMocks = vi.hoisted(() => ({
  loading: { value: false },
  getCapabilities: vi.fn(),
  preview: vi.fn(),
  prepare: vi.fn(),
  listRequests: vi.fn(),
  authorize: vi.fn()
}))

const messageMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))

vi.mock('../composables/useDeliveryApi.js', () => ({
  useDeliveryApi: () => apiMocks
}))
vi.mock('element-plus', () => ({ ElMessage: messageMocks }))

const HASH = (character: string) => character.repeat(64)

const capabilities = {
  policyVersion: 'draft-only-v1',
  providers: ['github', 'gitlab'],
  operations: {
    preview: true,
    prepare: true,
    authorize: true,
    publish: false,
    merge: false,
    commit: false,
    forcePush: false,
    deleteBranch: false
  },
  registeredExternalAdapters: [],
  stages: ['preview', 'prepared', 'authorized'],
  note: 'No external adapter.'
}

const preview = {
  state: 'preview',
  externalWritePerformed: false,
  target: {
    provider: 'github',
    repository: 'example/project',
    baseBranch: 'main'
  },
  title: '[AI-Factory] task',
  body: 'Evidence',
  evidenceSha256: HASH('a'),
  publishability: { ready: true, blockers: [] },
  evidence: {
    binding: {
      task: {
        id: '13',
        status: 'awaiting_acceptance',
        updatedAt: '2026-08-20T00:00:00.000Z'
      },
      source: {
        branch: 'ai-task/13',
        headCommit: HASH('b').slice(0, 40),
        snapshotId: `sha256:${HASH('c')}`,
        executionVersion: 2
      },
      verification: { profileSha256: HASH('d'), profileVersion: 'v1' },
      publishability: { ready: true, blockers: [] }
    },
    integrity: { algorithm: 'sha256', evidenceSha256: HASH('a') },
    attestation: {
      status: 'unsigned',
      authenticity: 'not_authenticated',
      warning: '证据尚无外部签名。'
    }
  }
}

const preparedRequest = {
  id: '21',
  taskId: '13',
  runId: '9',
  target: preview.target,
  mode: 'draft',
  sourceBranch: 'ai-task/13',
  sourceHeadCommit: HASH('b').slice(0, 40),
  sourceSnapshotId: `sha256:${HASH('c')}`,
  executionVersion: 2,
  title: preview.title,
  body: preview.body,
  evidence: preview.evidence,
  evidenceSha256: preview.evidenceSha256,
  state: 'prepared',
  createdAt: '2026-08-20T00:00:00.000Z',
  updatedAt: '2026-08-20T00:00:00.000Z'
}

const InputStub = defineComponent({
  props: {
    modelValue: { type: String, default: '' },
    type: { type: String, default: 'text' }
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h(props.type === 'textarea' ? 'textarea' : 'input', {
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value)
      })
  }
})

const SelectStub = defineComponent({
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'select',
        {
          value: props.modelValue,
          onChange: (event: Event) =>
            emit('update:modelValue', (event.target as HTMLSelectElement).value)
        },
        slots.default?.()
      )
  }
})

const CheckboxStub = defineComponent({
  props: { modelValue: { type: Boolean, default: false } },
  emits: ['update:modelValue'],
  setup(props, { emit, slots }) {
    return () =>
      h('label', [
        h('input', {
          class: 'risk-checkbox',
          type: 'checkbox',
          checked: props.modelValue,
          onChange: () => emit('update:modelValue', !props.modelValue)
        }),
        slots.default?.()
      ])
  }
})

function mountPanel(
  taskStatus: 'awaiting_acceptance' | 'executing' = 'awaiting_acceptance',
  taskId = '13'
) {
  return mount(DraftDeliveryPanel, {
    props: { taskId, taskStatus },
    global: {
      stubs: {
        'el-button': {
          template:
            '<button type="button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
          props: ['disabled'],
          emits: ['click']
        },
        'el-alert': {
          template:
            '<div class="alert-stub">{{ title }} {{ description }}</div>',
          props: ['title', 'description']
        },
        'el-tag': { template: '<span><slot /></span>' },
        'el-input': InputStub,
        'el-select': SelectStub,
        'el-option': {
          template: '<option :value="value">{{ label }}</option>',
          props: ['label', 'value']
        },
        'el-checkbox': CheckboxStub
      }
    }
  })
}

describe('DraftDeliveryPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.loading.value = false
    apiMocks.getCapabilities.mockResolvedValue(capabilities)
    apiMocks.listRequests
      .mockResolvedValueOnce([])
      .mockResolvedValue([preparedRequest])
    apiMocks.preview.mockResolvedValue(preview)
    apiMocks.prepare.mockResolvedValue({
      request: preparedRequest,
      externalWritePerformed: false,
      nextStep: 'Authorize locally.'
    })
    apiMocks.authorize.mockResolvedValue({
      authorization: {
        id: '22',
        taskId: '13',
        deliveryRequestId: '21'
      },
      externalWritePerformed: false,
      publishAvailable: false,
      note: 'No external operation.'
    })
  })

  it('enforces preview then prepared then short-lived authorization without an external action', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('外部写入能力未安装')
    expect(wrapper.text()).not.toContain('发布')
    expect(wrapper.text()).not.toContain('合并')

    const inputs = wrapper.findAll('input')
    await inputs[0].setValue('example/project')
    const previewButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('预览交付证据'))
    if (!previewButton) throw new Error('Preview button not found')
    await previewButton.trigger('click')
    await flushPromises()
    expect(apiMocks.preview).toHaveBeenCalledWith(
      '13',
      expect.objectContaining({
        repository: 'example/project',
        baseBranch: 'main'
      }),
      expect.anything()
    )
    expect(wrapper.text()).toContain('证据尚无外部签名')

    const prepareButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('持久化准备记录'))
    if (!prepareButton) throw new Error('Prepare button not found')
    await prepareButton.trigger('click')
    await flushPromises()
    expect(apiMocks.prepare).toHaveBeenCalledWith(
      '13',
      expect.objectContaining({ repository: 'example/project' }),
      HASH('a'),
      expect.anything()
    )

    await wrapper.find('.risk-checkbox').setValue(true)
    const authorizeButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('一次性授权'))
    if (!authorizeButton) throw new Error('Authorization button not found')
    await authorizeButton.trigger('click')
    await flushPromises()
    expect(apiMocks.authorize).toHaveBeenCalledOnce()
    expect(apiMocks.authorize.mock.calls[0][0]).toBe('21')
    expect(apiMocks.authorize.mock.calls[0][1]).toMatchObject({
      riskAcknowledged: true,
      reason: '供人工检查草稿交付内容'
    })
    expect(apiMocks.authorize.mock.calls[0][2]).toBeInstanceOf(AbortSignal)
  })

  it('does not expose delivery controls before the acceptance gate', async () => {
    const wrapper = mountPanel('executing')
    await flushPromises()
    expect(wrapper.text()).toContain('任务尚未进入可准备交付的状态')
    expect(apiMocks.preview).not.toHaveBeenCalled()
  })

  it('keeps a late task A request list from replacing task B state after a fast switch', async () => {
    let resolveA!: (value: (typeof preparedRequest)[]) => void
    let resolveB!: (value: (typeof preparedRequest)[]) => void
    const listA = new Promise<(typeof preparedRequest)[]>((resolve) => {
      resolveA = resolve
    })
    const listB = new Promise<(typeof preparedRequest)[]>((resolve) => {
      resolveB = resolve
    })
    const requestB = structuredClone(preparedRequest)
    requestB.id = '31'
    requestB.taskId = '14'
    requestB.target.repository = 'example/task-b'
    requestB.evidence.binding.task.id = '14'
    apiMocks.listRequests.mockReset()
    apiMocks.listRequests.mockImplementation((taskId: string) =>
      taskId === '13' ? listA : listB
    )

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.setProps({ taskId: '14' })
    resolveB([requestB])
    await flushPromises()
    expect(wrapper.text()).toContain('example/task-b')

    resolveA([preparedRequest])
    await flushPromises()
    expect(wrapper.text()).toContain('example/task-b')
    expect(wrapper.text()).not.toContain('example/project')
    expect(wrapper.find('input').element.getAttribute('value')).toBe('')
  })

  it('discards an old preview that resolves after switching to another task', async () => {
    let resolveOldPreview!: (value: typeof preview) => void
    const oldPreview = new Promise<typeof preview>((resolve) => {
      resolveOldPreview = resolve
    })
    apiMocks.preview.mockReturnValue(oldPreview)
    apiMocks.listRequests.mockReset()
    apiMocks.listRequests.mockResolvedValue([])

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.findAll('input')[0].setValue('example/project')
    const previewButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('预览交付证据'))
    if (!previewButton) throw new Error('Preview button not found')
    await previewButton.trigger('click')
    await wrapper.setProps({ taskId: '14' })

    resolveOldPreview(preview)
    await flushPromises()
    expect(wrapper.text()).not.toContain('证据尚无外部签名')
    expect(wrapper.findAll('input')[0].element.getAttribute('value')).toBe('')
    expect(apiMocks.authorize).not.toHaveBeenCalled()
  })
})
