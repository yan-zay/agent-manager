import type { TaskStatus } from '../types/session.js'

const ALLOWED_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  planning: ['plan_ready', 'executing', 'failed', 'cancelled'],
  plan_ready: ['planning', 'approved', 'executing', 'failed', 'cancelled'],
  approved: ['executing', 'failed', 'cancelled'],
  executing: ['plan_ready', 'approved', 'reviewing', 'awaiting_acceptance', 'failed', 'cancelled'],
  reviewing: ['executing', 'failed', 'cancelled'],
  awaiting_acceptance: ['executing', 'completed', 'failed', 'cancelled'],
  failed: ['planning', 'plan_ready', 'executing', 'cancelled'],
  completed: [],
  cancelled: [],
}

export function isLegalTaskTransition(from: TaskStatus, to: TaskStatus): boolean {
  return from === to || ALLOWED_TRANSITIONS[from].includes(to)
}

export function assertLegalTaskTransitions(fromStatuses: TaskStatus[], to: TaskStatus): void {
  const illegal = fromStatuses.filter(from => !isLegalTaskTransition(from, to))
  if (illegal.length > 0) {
    throw new Error(`Illegal task state transition: ${illegal.join(',')} -> ${to}`)
  }
}

export function listLegalTaskTransitions(): Readonly<Record<TaskStatus, readonly TaskStatus[]>> {
  return ALLOWED_TRANSITIONS
}
