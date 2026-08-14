import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import ReviewPanel from './ReviewPanel.vue'

vi.mock('../services/control-session.js', () => ({
  controlFetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, {
      headers: { 'Content-Type': 'application/json' },
      ...init,
    }),
}))

// Mock fetch
const mockFetch = vi.fn()
global.fetch = mockFetch

const defaultProps = {
  codeReviews: [
    {
      agent: 'B' as const,
      version: 1,
      issues: [
        {
          severity: 'major' as const,
          file: 'src/auth.ts',
          line: 42,
          description: 'SQL 注入风险',
          suggestion: '使用参数化查询',
        },
        {
          severity: 'minor' as const,
          description: '命名不规范',
        },
      ],
      suggestions: [],
      overallAssessment: '发现 2 个问题',
    },
    {
      agent: 'C' as const,
      version: 1,
      issues: [],
      suggestions: [],
      overallAssessment: '没有发现重大问题',
    },
  ],
  taskId: '1',
  taskStatus: 'reviewing',
}

function mountPanel(props = {}) {
  return mount(ReviewPanel, {
    props: { ...defaultProps, ...props },
    global: {
      stubs: {
        'el-tag': { template: '<span><slot /></span>' },
        'el-button': {
          template: '<button @click="$emit(\'click\')"><slot /></button>',
          emits: ['click'],
        },
        'el-icon': { template: '<span><slot /></span>' },
        'el-input': {
          template: '<input />',
          props: ['modelValue', 'placeholder', 'size'],
        },
      },
    },
  })
}

describe('ReviewPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders when codeReviews has items', () => {
    const wrapper = mountPanel()
    expect(wrapper.find('.review-panel').exists()).toBe(true)
  })

  it('does not render when codeReviews is empty', () => {
    const wrapper = mountPanel({ codeReviews: [] })
    expect(wrapper.find('.review-panel').exists()).toBe(false)
  })

  it('displays total issue count', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('2 个问题')
  })

  it('renders issues for each agent', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('Agent B')
    expect(wrapper.text()).toContain('Agent C')
  })

  it('displays issue severity tags', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('major')
    expect(wrapper.text()).toContain('minor')
  })

  it('displays file and line info', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('src/auth.ts')
    expect(wrapper.text()).toContain(':42')
  })

  it('displays issue description and suggestion', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('SQL 注入风险')
    expect(wrapper.text()).toContain('使用参数化查询')
  })

  it('shows "no issues" for agent with empty issues', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('没有发现重大问题')
  })

  it('shows decision state when issue has decision', () => {
    const wrapper = mountPanel({
      codeReviews: [
        {
          agent: 'B' as const,
          version: 1,
          issues: [
            {
              severity: 'major' as const,
              file: 'src/auth.ts',
              line: 42,
              description: 'SQL 注入风险',
              suggestion: '使用参数化查询',
              decision: 'adopted' as const,
              comment: '已修复',
            },
          ],
          suggestions: [],
          overallAssessment: '发现 1 个问题',
        },
      ],
    })
    // 应该显示"已采纳"标签
    expect(wrapper.text()).toContain('已采纳')
    // 应该显示 comment
    expect(wrapper.text()).toContain('已修复')
    // 不应该有操作按钮（已决策）
    expect(wrapper.findAll('button').find(b => b.text() === '采纳')).toBeFalsy()
  })

  it('shows merged reviewer sources and resolution evidence for a lifecycle issue', () => {
    const wrapper = mountPanel({
      codeReviews: [
        {
          id: 'review-2',
          runId: 'run-2',
          agent: 'B',
          version: 2,
          timestamp: new Date('2026-08-12T00:00:00Z'),
          issues: [
            {
              id: 'issue-1',
              fingerprint: 'issue:sha256:stable',
              source: 'review' as const,
              status: 'resolved' as const,
              severity: 'major' as const,
              description: '同一根因已经修复',
              decision: 'adopted' as const,
              sources: [
                {
                  source: 'review' as const,
                  agent: 'B' as const,
                  snapshotId: 'sha256:before',
                  observedAt: '2026-08-11T00:00:00Z',
                },
                {
                  source: 'review' as const,
                  agent: 'C' as const,
                  snapshotId: 'sha256:before',
                  observedAt: '2026-08-11T00:00:00Z',
                },
              ],
              resolutionEvidence: {
                snapshotId: 'sha256:after-fix',
                executionVersion: 2,
                reviewerRoles: ['B' as const, 'C' as const],
                resolvedAt: '2026-08-12T00:00:00Z',
              },
            },
          ],
          suggestions: [],
          overallAssessment: '复核通过',
        },
      ],
    })

    expect(wrapper.text()).toContain('已解决')
    expect(wrapper.text()).toContain('Reviewer B')
    expect(wrapper.text()).toContain('Reviewer C')
    expect(wrapper.text()).toContain('解决证据：执行版本 v2')
    expect(wrapper.text()).toContain('snapshot sha256:after-fix')
  })

  it('marks invalidated snapshot reviews as audit-only and disables decisions', () => {
    const wrapper = mountPanel({
      codeReviews: [
        {
          id: 'stale-review',
          runId: 'run-stale',
          agent: 'C',
          version: 1,
          timestamp: new Date('2026-08-12T00:00:00Z'),
          invalidatedAt: '2026-08-12T00:01:00Z',
          invalidatedReason: '人工执行指导在审查期间发生变化',
          issues: [
            {
              id: 'stale-issue',
              source: 'review' as const,
              status: 'open' as const,
              severity: 'major' as const,
              description: '旧快照问题',
            },
          ],
          suggestions: [],
          overallAssessment: '旧结论',
        },
      ],
    })

    expect(wrapper.text()).toContain('快照已失效')
    expect(wrapper.text()).toContain('人工执行指导在审查期间发生变化')
    expect(wrapper.findAll('button').find(button => button.text() === '采纳')).toBeFalsy()
  })

  it('calls review-decision API on adopt click + confirm', async () => {
    mockFetch.mockResolvedValueOnce({
      json: () => Promise.resolve({ success: true }),
    })

    const wrapper = mountPanel()

    // Step 1: Click "采纳" button (expands comment input)
    const allButtons = wrapper.findAll('button')
    const adoptBtn = allButtons.find(b => b.text() === '采纳')
    if (!adoptBtn) throw new Error('Adopt button not found')
    await adoptBtn.trigger('click')

    // Comment input should now be visible
    expect(wrapper.find('.comment-input-row').exists()).toBe(true)

    // Step 2: Click "确认" to submit
    const confirmBtn = wrapper.findAll('button').find(b => b.text() === '确认')
    if (!confirmBtn) throw new Error('Confirm button not found')
    await confirmBtn.trigger('click')

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/v1/tasks/1/review-decision',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          reviewIndex: 0,
          issueIndex: 0,
          decision: 'adopted',
          comment: undefined,
        }),
      })
    )
  })

  it('emits decision event after successful API call', async () => {
    mockFetch.mockResolvedValueOnce({
      json: () => Promise.resolve({ success: true }),
    })

    const wrapper = mountPanel()

    // Step 1: Click "拒绝"
    const allButtons = wrapper.findAll('button')
    const rejectBtn = allButtons.find(b => b.text() === '拒绝')
    if (!rejectBtn) throw new Error('Reject button not found')
    await rejectBtn.trigger('click')

    // Step 2: Click "确认"
    const confirmBtn = wrapper.findAll('button').find(b => b.text() === '确认')
    if (!confirmBtn) throw new Error('Confirm button not found')
    await confirmBtn.trigger('click')

    const decisions = wrapper.emitted('decision')
    expect(decisions).toBeTruthy()
    expect(decisions?.[0]).toEqual([0, 0, 'rejected', undefined])
  })
})
