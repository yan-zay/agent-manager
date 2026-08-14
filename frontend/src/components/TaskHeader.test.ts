import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import TaskHeader from './TaskHeader.vue'
import type { TaskSession } from '../types/task.js'

function createTask(autoExecute: boolean): TaskSession {
  return {
    id: '42',
    name: '测试任务',
    requirement: '实现功能',
    status: 'plan_ready',
    autoExecute,
    ultracode: false,
    workflow: false,
    pathPolicy: { allow: [], deny: [] },
    verificationWaiver: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    currentIteration: 2,
    currentAgent: null,
    isExecuting: false,
    messages: [],
    planVersions: [],
    finalPlan: { content: '最终方案', adoptedSuggestions: [], rejectedSuggestions: [] },
    humanApproval: null,
    executionVersions: [],
    codeReviews: [],
    agentConfig: [],
    tokenUsage: []
  }
}

function mountHeader(task: TaskSession) {
  return mount(TaskHeader, {
    props: { task },
    global: {
      stubs: {
        'el-tag': { template: '<span><slot /></span>' },
        'el-button': {
          template: '<button :disabled="disabled"><slot /></button>',
          props: ['disabled']
        }
      }
    }
  })
}

describe('TaskHeader unattended execution state', () => {
  it('shows the high-risk mode, recovery action, and a safe manual approval fallback', () => {
    const wrapper = mountHeader(createTask(true))
    expect(wrapper.text()).toContain('无人值守 · 跳过方案审批')
    expect(wrapper.text()).toContain('继续无人值守执行')
    expect(wrapper.text()).toContain('改为人工批准后执行')
  })

  it('keeps the normal human approval action when unattended execution is off', () => {
    const wrapper = mountHeader(createTask(false))
    expect(wrapper.text()).toContain('人工确认')
    expect(wrapper.text()).not.toContain('继续无人值守执行')
  })
})
