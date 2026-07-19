import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import PlanDiff from './PlanDiff.vue'

vi.mock('element-plus', () => ({
  ElSelect: { template: '<select><slot /></select>' },
  ElOption: { template: '<option />' },
  ElTag: { template: '<span><slot /></span>' },
}))

describe('PlanDiff', () => {
  const defaultProps = {
    planVersions: [
      {
        version: 1,
        content: '## 方案 v1\n使用 JWT 认证',
        author: 'A',
        timestamp: '2024-01-15T10:00:00Z',
      },
      {
        version: 2,
        content: '## 方案 v2\n使用 OAuth2 认证',
        author: 'A',
        timestamp: '2024-01-15T10:05:00Z',
      },
      {
        version: 3,
        content: '## 方案 v3\n使用 OAuth2 + MFA',
        author: 'A',
        timestamp: '2024-01-15T10:10:00Z',
      },
    ],
    finalPlan: {
      content: '## 最终方案\n使用 OAuth2 + MFA',
      adoptedSuggestions: ['OAuth2', 'MFA'],
      rejectedSuggestions: ['JWT'],
    },
  }

  it('renders when planVersions has more than 1 item', () => {
    const wrapper = mount(PlanDiff, { props: defaultProps })
    expect(wrapper.find('.plan-diff').exists()).toBe(true)
  })

  it('does not render when planVersions has 0 or 1 item', () => {
    const wrapper1 = mount(PlanDiff, {
      props: { ...defaultProps, planVersions: [] },
    })
    expect(wrapper1.find('.plan-diff').exists()).toBe(false)

    const wrapper2 = mount(PlanDiff, {
      props: { ...defaultProps, planVersions: [defaultProps.planVersions[0]] },
    })
    expect(wrapper2.find('.plan-diff').exists()).toBe(false)
  })

  it('displays version labels', () => {
    const wrapper = mount(PlanDiff, { props: defaultProps })
    expect(wrapper.text()).toContain('方案版本对比')
  })

  it('shows first and last version by default', () => {
    const wrapper = mount(PlanDiff, { props: defaultProps })
    expect(wrapper.text()).toContain('使用 JWT 认证')
    expect(wrapper.text()).toContain('使用 OAuth2 + MFA')
  })

  it('displays final plan when provided', () => {
    const wrapper = mount(PlanDiff, { props: defaultProps })
    expect(wrapper.text()).toContain('最终方案')
    expect(wrapper.text()).toContain('使用 OAuth2 + MFA')
  })

  it('shows adopted suggestions', () => {
    const wrapper = mount(PlanDiff, { props: defaultProps })
    expect(wrapper.text()).toContain('采纳')
    expect(wrapper.text()).toContain('OAuth2')
    expect(wrapper.text()).toContain('MFA')
  })

  it('shows rejected suggestions', () => {
    const wrapper = mount(PlanDiff, { props: defaultProps })
    expect(wrapper.text()).toContain('拒绝')
    expect(wrapper.text()).toContain('JWT')
  })

  it('does not render final plan section when not provided', () => {
    const wrapper = mount(PlanDiff, {
      props: { ...defaultProps, finalPlan: null },
    })
    expect(wrapper.find('.final-plan').exists()).toBe(false)
  })

  it('handles final plan with empty suggestions', () => {
    const wrapper = mount(PlanDiff, {
      props: {
        ...defaultProps,
        finalPlan: {
          content: '最终方案',
          adoptedSuggestions: [],
          rejectedSuggestions: [],
        },
      },
    })
    expect(wrapper.text()).toContain('最终方案')
    expect(wrapper.find('.plan-adopted').exists()).toBe(false)
    expect(wrapper.find('.plan-rejected').exists()).toBe(false)
  })
})
