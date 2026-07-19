/**
 * 状态相关的工具函数
 *
 * 提供任务状态、Agent 角色的显示标签和样式类型
 */

import type { TaskStatus } from '../types/task'

/**
 * 获取状态对应的 Element Plus Tag 类型
 */
export function getStatusType(
  status: TaskStatus
): 'primary' | 'success' | 'warning' | 'info' | 'danger' {
  const map: Record<TaskStatus, 'primary' | 'success' | 'warning' | 'info' | 'danger'> = {
    planning: 'info',
    plan_ready: 'warning',
    approved: 'success',
    executing: 'primary',
    reviewing: 'warning',
    awaiting_acceptance: 'success',
    completed: 'success',
    failed: 'danger',
    cancelled: 'danger',
  }
  return map[status] || 'info'
}

/**
 * 获取状态的中文标签
 */
export function getStatusLabel(status: TaskStatus): string {
  const map: Record<TaskStatus, string> = {
    planning: '方案规划',
    plan_ready: '待确认',
    approved: '已批准',
    executing: '执行中',
    reviewing: '审查中',
    awaiting_acceptance: '待验收',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
  }
  return map[status] || status
}

/**
 * 获取 Agent 角色的显示名称
 */
export function getAgentLabel(agent: string): string {
  const map: Record<string, string> = {
    A: 'Claude Code',
    B: 'Codex',
    C: 'CodeWhale',
    human: '人工',
    system: '系统',
  }
  return map[agent] || agent
}

/**
 * 获取 Agent 角色的头像标签
 */
export function getAvatarLabel(role: string): string {
  const map: Record<string, string> = {
    A: 'A',
    B: 'B',
    C: 'C',
    human: '👤',
    system: '⚙',
  }
  return map[role] || '?'
}
