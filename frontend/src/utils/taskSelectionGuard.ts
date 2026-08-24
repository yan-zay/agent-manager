export interface TaskSelectionToken {
  taskId: string
  sequence: number
}

/**
 * Guards reused task-detail views against out-of-order detail responses and stale WebSocket
 * callbacks. Every selection or explicit clear invalidates all earlier tokens synchronously.
 */
export function createTaskSelectionGuard() {
  let sequence = 0
  let taskId: string | null = null

  return {
    begin(nextTaskId: string): TaskSelectionToken {
      taskId = nextTaskId
      return { taskId: nextTaskId, sequence: ++sequence }
    },
    clear(): void {
      taskId = null
      sequence++
    },
    isCurrent(token: TaskSelectionToken): boolean {
      return token.sequence === sequence && token.taskId === taskId
    }
  }
}
