import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import TaskDependencyPanel from './TaskDependencyPanel.vue'
import type { TaskDependencyState } from '../types/task.js'

const apiMocks = vi.hoisted(() => ({
  getTaskDependencies: vi.fn()
}))

vi.mock('../composables/useTaskApi.js', () => ({
  useTaskApi: () => apiMocks
}))

function mountPanel(taskId = '9223372036854775807') {
  return mount(TaskDependencyPanel, {
    props: { taskId },
    global: {
      stubs: {
        'el-alert': {
          props: ['title', 'description', 'type'],
          template:
            '<div class="alert-stub" :data-type="type">{{ title }} {{ description }}</div>'
        },
        'el-tag': {
          props: ['type'],
          template: '<span class="tag-stub" :data-type="type"><slot /></span>'
        },
        'el-button': {
          props: ['loading'],
          emits: ['click'],
          template:
            '<button class="refresh-stub" @click="$emit(\'click\')"><slot /></button>'
        }
      }
    }
  })
}

function dependencyState(
  overrides: Partial<TaskDependencyState> = {}
): TaskDependencyState {
  return {
    taskId: '9223372036854775807',
    ready: false,
    dependencyCount: 2,
    completedCount: 0,
    blockedReason: 'dependency_not_completed',
    dependencies: [
      {
        taskId: '9223372036854775806',
        name: '等待中的跨项目任务',
        status: 'executing',
        projectName: '服务 A',
        createdAt: '2026-08-20T00:00:00.000Z',
        updatedAt: '2026-08-20T01:00:00.000Z'
      },
      {
        taskId: '9007199254740993',
        name: '失败的跨项目任务',
        status: 'failed',
        projectPath: 'D:/repos/service-b',
        createdAt: '2026-08-20T00:00:00.000Z',
        updatedAt: '2026-08-20T01:00:00.000Z'
      }
    ],
    blockedBy: [],
    ...overrides
  }
}

describe('TaskDependencyPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('keeps BIGINT IDs as strings and separates waiting from failed blockers', async () => {
    const state = dependencyState()
    state.blockedBy = state.dependencies
    apiMocks.getTaskDependencies.mockResolvedValue(state)

    const wrapper = mountPanel()
    await flushPromises()

    expect(apiMocks.getTaskDependencies).toHaveBeenCalledWith(
      '9223372036854775807'
    )
    expect(wrapper.text()).toContain('#9223372036854775806')
    expect(wrapper.text()).toContain('#9007199254740993')
    expect(wrapper.text()).toContain('等待 1 个上游任务完成')
    expect(wrapper.text()).toContain('1 个上游任务失败或已取消')
    expect(wrapper.text()).toContain('上游完成后不会自动启动本任务')
    expect(wrapper.text()).toContain('依赖阻断')
  })

  it('states that satisfied dependencies do not auto-dispatch the task', async () => {
    const completed = dependencyState({
      ready: true,
      dependencyCount: 1,
      completedCount: 1,
      blockedReason: null,
      dependencies: [
        {
          taskId: '9223372036854775806',
          name: '已完成上游',
          status: 'completed',
          createdAt: '2026-08-20T00:00:00.000Z',
          updatedAt: '2026-08-20T01:00:00.000Z'
        }
      ],
      blockedBy: []
    })
    apiMocks.getTaskDependencies.mockResolvedValue(completed)

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('全部 1 个上游任务已完成')
    expect(wrapper.text()).toContain('控制面不会自动启动任务')
    expect(wrapper.text()).toContain('准入就绪')
  })

  it('fails visibly when authoritative dependency state cannot be loaded', async () => {
    apiMocks.getTaskDependencies.mockRejectedValue(
      new Error('dependency projection unavailable')
    )

    const wrapper = mountPanel('13')
    await flushPromises()

    expect(wrapper.text()).toContain('无法读取任务依赖，不能判断准入状态')
    expect(wrapper.text()).toContain('dependency projection unavailable')
  })
})
