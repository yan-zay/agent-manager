/**
 * 状态工具函数测试
 */

import { describe, it, expect } from 'vitest'
import { getStatusType, getStatusLabel, getAgentLabel, getAvatarLabel } from './status'
import type { TaskStatus } from '../types/task'

describe('getStatusType', () => {
  it('returns correct type for each status', () => {
    expect(getStatusType('planning')).toBe('info')
    expect(getStatusType('plan_ready')).toBe('warning')
    expect(getStatusType('approved')).toBe('success')
    expect(getStatusType('executing')).toBeDefined()
    expect(getStatusType('reviewing')).toBe('warning')
    expect(getStatusType('awaiting_acceptance')).toBe('success')
    expect(getStatusType('completed')).toBe('success')
    expect(getStatusType('failed')).toBe('danger')
    expect(getStatusType('cancelled')).toBe('danger')
  })

  it('returns fallback for unknown status', () => {
    const result = getStatusType('unknown' as TaskStatus)
    expect(result).toBeDefined()
  })
})

describe('getStatusLabel', () => {
  it('returns Chinese label for each status', () => {
    expect(getStatusLabel('planning')).toBe('方案规划')
    expect(getStatusLabel('plan_ready')).toBe('待确认')
    expect(getStatusLabel('approved')).toBe('已批准')
    expect(getStatusLabel('executing')).toBe('执行中')
    expect(getStatusLabel('reviewing')).toBe('审查中')
    expect(getStatusLabel('awaiting_acceptance')).toBe('待验收')
    expect(getStatusLabel('completed')).toBe('已完成')
    expect(getStatusLabel('failed')).toBe('失败')
    expect(getStatusLabel('cancelled')).toBe('已取消')
  })

  it('returns status string for unknown status', () => {
    expect(getStatusLabel('unknown' as TaskStatus)).toBe('unknown')
  })
})

describe('getAgentLabel', () => {
  it('returns correct label for known agents', () => {
    expect(getAgentLabel('A')).toBe('Claude Code')
    expect(getAgentLabel('B')).toBe('Codex')
    expect(getAgentLabel('C')).toBe('CodeWhale')
    expect(getAgentLabel('human')).toBe('人工')
    expect(getAgentLabel('system')).toBe('系统')
  })

  it('returns input string for unknown agent', () => {
    expect(getAgentLabel('D')).toBe('D')
    expect(getAgentLabel('custom')).toBe('custom')
  })
})

describe('getAvatarLabel', () => {
  it('returns correct avatar for known roles', () => {
    expect(getAvatarLabel('A')).toBe('A')
    expect(getAvatarLabel('B')).toBe('B')
    expect(getAvatarLabel('C')).toBe('C')
    expect(getAvatarLabel('human')).toBe('👤')
    expect(getAvatarLabel('system')).toBe('⚙')
  })

  it('returns ? for unknown role', () => {
    expect(getAvatarLabel('unknown')).toBe('?')
  })
})
