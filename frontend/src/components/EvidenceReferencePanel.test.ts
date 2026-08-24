import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import EvidenceReferencePanel from './EvidenceReferencePanel.vue'
import type {
  EvidenceReferenceCapabilities,
  TaskEvidenceReference,
  TaskEvidenceReferenceState
} from '../types/evidence-reference.js'
import type { TaskDependencyState, TaskStatus } from '../types/task.js'

const apiMocks = vi.hoisted(() => ({
  loading: { value: false },
  getCapabilities: vi.fn(),
  getReferences: vi.fn(),
  replaceReferences: vi.fn()
}))

const taskApiMocks = vi.hoisted(() => ({
  getTaskDependencies: vi.fn()
}))

const messageMocks = vi.hoisted(() => ({ success: vi.fn() }))

vi.mock('../composables/useEvidenceReferenceApi.js', () => ({
  useEvidenceReferenceApi: () => apiMocks
}))
vi.mock('../composables/useTaskApi.js', () => ({
  useTaskApi: () => taskApiMocks
}))
vi.mock('element-plus', () => ({ ElMessage: messageMocks }))

const TASK_ID = '9223372036854775807'
const COMPLETED_ID = '9223372036854775806'
const INCOMPLETE_ID = '9007199254740993'
const HASH = (character: string) => character.repeat(64)

const capabilities: EvidenceReferenceCapabilities = {
  policyVersion: 'local-accepted-evidence-v1',
  trustSources: ['local_control'],
  acceptedAttestations: ['unsigned_internal'],
  usageScope: 'context_only',
  maxReferencesPerTask: 100,
  requirements: {
    declaredTaskDependency: true,
    upstreamCompleted: true,
    localHumanAcceptanceAudit: true,
    completedExecuteRun: true,
    localNormalizedExecutionHistory: true,
    verifiedWorkspaceManifestAndCas: true
  },
  inheritedAuthorities: {
    executionAuthorization: false,
    verificationWaiver: false,
    reviewerApproval: false,
    humanAcceptance: false
  },
  importedUntrustedAccepted: false,
  externalUnsignedAccepted: false
}

function dependencyState(taskId = TASK_ID): TaskDependencyState {
  return {
    taskId,
    ready: false,
    dependencyCount: 2,
    completedCount: 1,
    blockedReason: 'dependency_not_completed',
    dependencies: [
      {
        taskId: COMPLETED_ID,
        name: '已人工验收的上游',
        status: 'completed',
        createdAt: '2026-08-20T00:00:00.000Z',
        updatedAt: '2026-08-20T01:00:00.000Z'
      },
      {
        taskId: INCOMPLETE_ID,
        name: '仍在执行的上游',
        status: 'executing',
        createdAt: '2026-08-20T00:00:00.000Z',
        updatedAt: '2026-08-20T01:00:00.000Z'
      }
    ],
    blockedBy: []
  }
}

function reference(upstreamTaskId = COMPLETED_ID): TaskEvidenceReference {
  return {
    id: '23',
    taskId: TASK_ID,
    upstreamTaskId,
    upstreamRunId: '17',
    upstreamExecutionVersion: 3,
    executionHistoryRecordId: '41',
    executionArtifactSha256: HASH('1'),
    workspaceSnapshotId: `sha256:${HASH('2')}`,
    evidenceRootSha256: HASH('3'),
    acceptanceAuditEventId: '43',
    acceptanceEventSha256: HASH('4'),
    executionPayloadSha256: HASH('5'),
    workspaceManifestSha256: HASH('6'),
    workspaceArtifactCount: 2,
    bindingSha256: HASH('7'),
    trustSource: 'local_control',
    attestation: 'unsigned_internal',
    usageScope: 'context_only',
    createdBy: 'human:test',
    requestId: 'request-1',
    createdAt: '2026-08-20T02:00:00.000Z'
  }
}

function referenceState(
  references: TaskEvidenceReference[] = [],
  taskId = TASK_ID
): TaskEvidenceReferenceState {
  return {
    taskId,
    references,
    referenceCount: references.length,
    validated: true,
    validationPolicy: 'local-accepted-evidence-v1',
    usageScope: 'context_only',
    inheritedAuthorities: {
      executionAuthorization: false,
      verificationWaiver: false,
      reviewerApproval: false,
      humanAcceptance: false
    }
  }
}

function mountPanel(
  overrides: Partial<{
    taskId: string
    taskStatus: TaskStatus
    autoExecute: boolean
    isExecuting: boolean
  }> = {}
) {
  return mount(EvidenceReferencePanel, {
    props: {
      taskId: TASK_ID,
      taskStatus: 'planning',
      autoExecute: false,
      isExecuting: false,
      ...overrides
    },
    global: {
      stubs: {
        'el-alert': {
          props: ['title', 'description', 'type'],
          template:
            '<div class="alert-stub" :data-type="type">{{ title }} {{ description }}</div>'
        },
        'el-tag': { template: '<span class="tag-stub"><slot /></span>' },
        'el-button': {
          props: ['disabled', 'loading'],
          emits: ['click'],
          template:
            '<button type="button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>'
        }
      }
    }
  })
}

function saveButton(wrapper: ReturnType<typeof mountPanel>) {
  const button = wrapper
    .findAll('button')
    .find(candidate => candidate.text().includes('保存上下文证据引用'))
  if (!button) throw new Error('Save button not found')
  return button
}

describe('EvidenceReferencePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.loading.value = false
    apiMocks.getCapabilities.mockResolvedValue(capabilities)
    taskApiMocks.getTaskDependencies.mockResolvedValue(dependencyState())
    apiMocks.getReferences.mockResolvedValue(referenceState())
    apiMocks.replaceReferences.mockResolvedValue(
      referenceState([reference()])
    )
  })

  it('只展示已 completed 的声明依赖并告知所有不继承门禁', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(taskApiMocks.getTaskDependencies).toHaveBeenCalledWith(TASK_ID)
    expect(wrapper.text()).toContain(`#${COMPLETED_ID}`)
    expect(wrapper.text()).not.toContain(INCOMPLETE_ID)
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('unsigned_internal')
    expect(wrapper.text()).toContain('context_only')
    expect(wrapper.text()).toContain('不继承 execution authorization')
    expect(wrapper.text()).toContain('不继承 Verification waiver')
    expect(wrapper.text()).toContain('reviewer approval')
    expect(wrapper.text()).toContain('human acceptance')
    expect(wrapper.text()).toContain('required verification')
    expect(wrapper.text()).toContain('独立 reviewer')
    expect(wrapper.text()).toContain('人工验收')
    expect(wrapper.text()).not.toContain('跳过验证')
    expect(wrapper.text()).not.toContain('跳过审查')
    expect(wrapper.text()).not.toContain('自动验收')
  })

  it('以 BIGINT 字符串原子替换选中的上游引用', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.find('input[type="checkbox"]').setValue(true)
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(apiMocks.replaceReferences).toHaveBeenCalledWith(TASK_ID, [
      COMPLETED_ID
    ])
    expect(typeof apiMocks.replaceReferences.mock.calls[0][1][0]).toBe('string')
    expect(wrapper.text()).toContain(`上游 #${COMPLETED_ID}`)
    expect(messageMocks.success).toHaveBeenCalledWith(
      expect.stringContaining('验证、审查与验收门禁保持不变')
    )
  })

  it('原样展示服务端拒绝并回退未持久化的选择', async () => {
    apiMocks.replaceReferences.mockRejectedValue(
      new Error('Evidence references are immutable after authorization')
    )
    const wrapper = mountPanel()
    await flushPromises()

    const checkbox = wrapper.find<HTMLInputElement>('input[type="checkbox"]')
    await checkbox.setValue(true)
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain(
      'Evidence references are immutable after authorization'
    )
    expect(wrapper.text()).toContain('保存未获可信确认，未放宽任何门禁')
    expect(checkbox.element.checked).toBe(false)
    expect(messageMocks.success).not.toHaveBeenCalled()
  })

  it.each([
    { taskStatus: 'approved' as const, autoExecute: false, isExecuting: false },
    { taskStatus: 'planning' as const, autoExecute: true, isExecuting: false },
    { taskStatus: 'planning' as const, autoExecute: false, isExecuting: true }
  ])('授权或活跃 run 状态下禁止编辑 %#', async props => {
    const wrapper = mountPanel(props)
    await flushPromises()

    expect(wrapper.find('input[type="checkbox"]').attributes('disabled')).toBeDefined()
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('证据引用已冻结')
    expect(apiMocks.replaceReferences).not.toHaveBeenCalled()
  })

  it('能力契约出现任何权限继承时整体 fail-closed', async () => {
    apiMocks.getCapabilities.mockResolvedValue({
      ...capabilities,
      inheritedAuthorities: {
        ...capabilities.inheritedAuthorities,
        reviewerApproval: true
      }
    })
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('当前状态按不可用处理')
    expect(wrapper.text()).toContain('不是严格的本机 context_only 模式')
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(0)
    expect(apiMocks.replaceReferences).not.toHaveBeenCalled()
  })

  it('任务切换后丢弃旧任务的延迟读取结果', async () => {
    let resolveOld!: (value: TaskEvidenceReferenceState) => void
    const oldRequest = new Promise<TaskEvidenceReferenceState>(resolve => {
      resolveOld = resolve
    })
    const nextTaskId = '9223372036854775805'
    apiMocks.getReferences.mockImplementation((taskId: string) =>
      taskId === TASK_ID
        ? oldRequest
        : Promise.resolve(referenceState([], nextTaskId))
    )
    taskApiMocks.getTaskDependencies.mockImplementation((taskId: string) =>
      Promise.resolve(dependencyState(taskId))
    )

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.setProps({ taskId: nextTaskId })
    await flushPromises()
    resolveOld(referenceState([reference()]))
    await flushPromises()

    expect(apiMocks.getReferences).toHaveBeenCalledWith(nextTaskId)
    expect(wrapper.text()).not.toContain(`上游 #${COMPLETED_ID}`)
  })
})
