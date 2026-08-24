import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import type { TaskSession } from '../types/task.js'
import TaskConsoleView from './TaskConsoleView.vue'

const apiMocks = vi.hoisted(() => ({
  loading: { __v_isRef: true, value: false },
  listTasks: vi.fn(),
  getTask: vi.fn(),
  createTask: vi.fn(),
  deleteTask: vi.fn(),
  generatePlan: vi.fn(),
  stopTask: vi.fn(),
  approvePlan: vi.fn(),
  startExecution: vi.fn(),
  addExecutionGuidance: vi.fn(),
  completeTask: vi.fn(),
  chatWithA: vi.fn(),
  getProjects: vi.fn(),
  commitTask: vi.fn(),
  rollbackTask: vi.fn(),
  cleanupTaskWorktree: vi.fn()
}))

const websocketMocks = vi.hoisted(() => ({
  connected: { __v_isRef: true, value: true },
  error: { __v_isRef: true, value: null },
  reconnect: vi.fn(),
  subscribeTask: vi.fn(),
  unsubscribeTask: vi.fn()
}))

vi.mock('../composables/useTaskApi.js', () => ({
  useTaskApi: () => apiMocks,
  ApiError: class ApiError extends Error {}
}))
vi.mock('../composables/useTaskWebSocket.js', () => ({
  useTaskWebSocket: () => websocketMocks
}))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn() },
  ElMessageBox: { confirm: vi.fn() }
}))

function task(id: string, name: string): TaskSession {
  return {
    id,
    name,
    requirement: `requirement-${id}`,
    status: 'awaiting_acceptance',
    autoExecute: false,
    ultracode: false,
    workflow: false,
    pathPolicy: { allow: [], deny: [] },
    verificationWaiver: null,
    createdAt: new Date('2026-08-20T00:00:00.000Z'),
    updatedAt: new Date('2026-08-20T00:00:00.000Z'),
    currentIteration: 1,
    currentAgent: null,
    isExecuting: false,
    agentConfig: [],
    tokenUsage: [],
    messages: [],
    planVersions: [],
    finalPlan: null,
    humanApproval: null,
    executionVersions: [],
    codeReviews: []
  }
}

const TaskListStub = defineComponent({
  props: { tasks: { type: Array as () => TaskSession[], default: () => [] } },
  emits: ['select'],
  setup(props, { emit }) {
    return () =>
      h(
        'nav',
        props.tasks.map((item) =>
          h(
            'button',
            {
              class: `select-${item.id}`,
              onClick: () => emit('select', item)
            },
            item.name
          )
        )
      )
  }
})

const TaskHeaderStub = defineComponent({
  props: { task: { type: Object as () => TaskSession, required: true } },
  setup(props) {
    return () =>
      h(
        'div',
        { class: 'selected-task' },
        `${props.task.id}:${props.task.name}`
      )
  }
})

const MessageListStub = defineComponent({
  setup(_, { expose }) {
    expose({ scrollToBottom: vi.fn(), scrollToTop: vi.fn() })
    return () => h('div')
  }
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('TaskConsoleView task selection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.listTasks.mockResolvedValue({
      tasks: [task('13', 'Task A'), task('14', 'Task B')],
      total: 2,
      page: 1,
      limit: 50,
      totalPages: 1
    })
    apiMocks.getProjects.mockResolvedValue([])
  })

  it('ignores a late A detail response after B is selected and subscribes only to B', async () => {
    const detailA = deferred<TaskSession>()
    const detailB = deferred<TaskSession>()
    apiMocks.getTask.mockImplementation((taskId: string) =>
      taskId === '13' ? detailA.promise : detailB.promise
    )

    const wrapper = shallowMount(TaskConsoleView, {
      global: {
        stubs: {
          TaskList: TaskListStub,
          TaskHeader: TaskHeaderStub,
          MessageList: MessageListStub,
          ExecutionProcessPanel: true,
          TaskDependencyPanel: true,
          EvidenceReferencePanel: true,
          DraftDeliveryPanel: true,
          VerificationProfileEditor: true,
          TaskRecommendationPanel: true,
          ChatInput: true,
          CreateTaskDialog: true,
          ApproveDialog: true,
          ReviewPanel: true,
          TaskTimeline: true,
          PlanDiff: true,
          TokenCostTrend: true,
          AgentConfigPanel: true,
          RunDetailDialog: true
        }
      }
    })
    await flushPromises()

    expect(
      wrapper
        .findComponent({ name: 'CreateTaskDialog' })
        .props('dependencyCandidates')
    ).toEqual([
      { id: '13', name: 'Task A', status: 'awaiting_acceptance' },
      { id: '14', name: 'Task B', status: 'awaiting_acceptance' }
    ])

    await wrapper.find('.select-13').trigger('click')
    await wrapper.find('.select-14').trigger('click')
    detailB.resolve(task('14', 'Task B detail'))
    await flushPromises()
    expect(wrapper.find('.selected-task').text()).toBe('14:Task B detail')
    expect(websocketMocks.subscribeTask).toHaveBeenCalledTimes(1)
    expect(websocketMocks.subscribeTask.mock.calls[0][0]).toBe('14')

    detailA.resolve(task('13', 'Task A stale detail'))
    await flushPromises()
    expect(wrapper.find('.selected-task').text()).toBe('14:Task B detail')
    expect(websocketMocks.subscribeTask).toHaveBeenCalledTimes(1)
  })

  it('ignores the previous task WebSocket callback while the next detail is loading', async () => {
    const detailB = deferred<TaskSession>()
    apiMocks.getTask.mockImplementation((taskId: string) =>
      taskId === '13'
        ? Promise.resolve(task('13', 'Task A detail'))
        : detailB.promise
    )
    const wrapper = shallowMount(TaskConsoleView, {
      global: {
        stubs: {
          TaskList: TaskListStub,
          TaskHeader: TaskHeaderStub,
          MessageList: MessageListStub,
          ExecutionProcessPanel: true,
          TaskDependencyPanel: true,
          EvidenceReferencePanel: true,
          DraftDeliveryPanel: true,
          VerificationProfileEditor: true,
          TaskRecommendationPanel: true,
          ChatInput: true,
          CreateTaskDialog: true,
          ApproveDialog: true,
          ReviewPanel: true,
          TaskTimeline: true,
          PlanDiff: true,
          TokenCostTrend: true,
          AgentConfigPanel: true,
          RunDetailDialog: true
        }
      }
    })
    await flushPromises()
    await wrapper.find('.select-13').trigger('click')
    await flushPromises()
    const staleUpdate = websocketMocks.subscribeTask.mock.calls[0][1] as (
      value: TaskSession
    ) => void

    await wrapper.find('.select-14').trigger('click')
    staleUpdate(task('13', 'Task A stale socket update'))
    await flushPromises()
    expect(wrapper.find('.selected-task').exists()).toBe(false)

    detailB.resolve(task('14', 'Task B detail'))
    await flushPromises()
    expect(wrapper.find('.selected-task').text()).toBe('14:Task B detail')
    expect(websocketMocks.unsubscribeTask).toHaveBeenCalled()
  })
})
