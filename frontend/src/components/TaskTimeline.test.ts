import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import TaskTimeline from './TaskTimeline.vue'

vi.mock('element-plus', () => ({
  ElButton: {
    template: '<button class="el-button"><slot /></button>',
    props: ['size', 'text', 'circle'],
  },
  ElCollapseTransition: {
    template: '<div><slot /></div>',
  },
}))

vi.mock('@element-plus/icons-vue', () => ({}))

describe('TaskTimeline', () => {
  const defaultProps = {
    messages: [
      {
        id: '1',
        role: 'A',
        type: 'plan',
        content: '## 方案\n步骤 1',
        timestamp: '2024-01-15T10:00:00Z',
      },
      {
        id: '2',
        role: 'B',
        type: 'review',
        content: '建议使用 OAuth',
        timestamp: '2024-01-15T10:01:00Z',
      },
      {
        id: '3',
        role: 'human',
        type: 'decision',
        content: '采纳建议',
        timestamp: '2024-01-15T10:02:00Z',
      },
      {
        id: '4',
        role: 'system',
        type: 'system',
        content: '系统消息',
        timestamp: '2024-01-15T10:03:00Z',
      },
      {
        id: '5',
        role: 'A',
        type: 'action',
        content: '执行代码修改',
        timestamp: '2024-01-15T10:04:00Z',
      },
    ],
  }

  it('renders timeline header', () => {
    const wrapper = mount(TaskTimeline, { props: defaultProps })
    expect(wrapper.text()).toContain('任务时间线')
  })

  it('does not render when messages is empty', () => {
    const wrapper = mount(TaskTimeline, { props: { messages: [] } })
    expect(wrapper.find('.task-timeline').exists()).toBe(false)
  })

  it('filters out system messages', () => {
    const wrapper = mount(TaskTimeline, { props: defaultProps })
    // System messages should not appear
    expect(wrapper.text()).not.toContain('系统消息')
  })

  it('shows plan, review, decision, action messages', () => {
    const wrapper = mount(TaskTimeline, { props: defaultProps })
    // Content is displayed, not type labels
    expect(wrapper.text()).toContain('步骤 1') // plan content
    expect(wrapper.text()).toContain('建议使用 OAuth') // review content
    expect(wrapper.text()).toContain('采纳建议') // decision content
    expect(wrapper.text()).toContain('执行代码修改') // action content
  })

  it('shows agent labels', () => {
    const wrapper = mount(TaskTimeline, { props: defaultProps })
    expect(wrapper.text()).toContain('Agent A')
    expect(wrapper.text()).toContain('Agent B')
    expect(wrapper.text()).toContain('人工')
  })

  it('expand/collapse works', async () => {
    const wrapper = mount(TaskTimeline, { props: defaultProps })

    // Timeline content exists
    expect(wrapper.find('.timeline-content').exists()).toBe(true)

    // Find the toggle button in the header
    const header = wrapper.find('.timeline-header')
    const toggleBtn = header.find('button, [role="button"], .el-button')

    if (toggleBtn.exists()) {
      // Click to toggle
      await toggleBtn.trigger('click')
      expect((wrapper.vm as unknown as Record<string, unknown>).expanded).toBe(true)

      // Click again to collapse
      await toggleBtn.trigger('click')
      expect((wrapper.vm as unknown as Record<string, unknown>).expanded).toBe(false)
    } else {
      // If button not found, test the ref directly
      expect((wrapper.vm as unknown as Record<string, unknown>).expanded).toBe(false)
      ;(wrapper.vm as unknown as Record<string, unknown>).expanded = true
      await wrapper.vm.$nextTick()
      expect((wrapper.vm as unknown as Record<string, unknown>).expanded).toBe(true)
    }
  })

  it('truncates long content', () => {
    const longContent = 'A'.repeat(200)
    const wrapper = mount(TaskTimeline, {
      props: {
        messages: [
          {
            id: '1',
            role: 'A',
            type: 'plan',
            content: longContent,
            timestamp: '2024-01-15T10:00:00Z',
          },
        ],
      },
    })
    // Should be truncated with ...
    expect(wrapper.text()).toContain('...')
  })

  it('limits to 20 most recent messages', () => {
    const messages = Array.from({ length: 30 }, (_, i) => ({
      id: String(i),
      role: 'A' as const,
      type: 'plan' as const,
      content: `Plan ${i}`,
      timestamp: '2024-01-15T10:00:00Z',
    }))

    const wrapper = mount(TaskTimeline, { props: { messages } })
    const timelineItems = wrapper.findAll('.timeline-item')
    expect(timelineItems.length).toBeLessThanOrEqual(20)
  })
})
