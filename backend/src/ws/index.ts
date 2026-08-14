import { Server as HttpServer } from 'http'
import { Server, Socket } from 'socket.io'
import { sessionManager } from '../services/session/session-manager'
import type { ChatMessage, TaskStatus } from '../types/session.js'
import type { LocalControlSecurity } from '../security/local-control.js'
import { getControlHandshakeError } from '../security/control-handshake.js'
import { logRuntimeError } from '../services/observability/runtime-log.js'

// 消息去重：记录最近推送的消息 ID，避免 full snapshot 和 incremental 重复
const recentMessageIds = new Map<string, Set<string>>()
const MESSAGE_DEDUP_TTL = 5000 // 5 秒内相同消息不重复推送

// 全量快照防抖：避免频繁触发 DB 查询
const snapshotDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
const SNAPSHOT_DEBOUNCE_MS = 300 // 300ms 防抖

function isDuplicateMessage(taskId: string, messageId: string): boolean {
  const existing = recentMessageIds.get(taskId)
  const taskMessages = existing ?? new Set<string>()
  if (!existing) {
    recentMessageIds.set(taskId, taskMessages)
  }

  if (taskMessages.has(messageId)) {
    return true
  }

  taskMessages.add(messageId)
  // 清理过期消息 ID
  setTimeout(() => {
    taskMessages.delete(messageId)
    if (taskMessages.size === 0 && recentMessageIds.get(taskId) === taskMessages) {
      recentMessageIds.delete(taskId)
    }
  }, MESSAGE_DEDUP_TTL)
  return false
}

// 增量更新事件类型
export interface TaskMessageAddedEvent {
  taskId: string
  message: ChatMessage
}

export interface TaskStatusChangedEvent {
  taskId: string
  status: TaskStatus
}

export function setupWebSocket(httpServer: HttpServer, security: LocalControlSecurity): Server {
  const io = new Server(httpServer, {
    cors: {
      origin: security.corsOrigin,
      credentials: true
    },
    serveClient: false
  })

  io.use((socket, next) => {
    const origin = socket.handshake.headers.origin
    const suppliedToken =
      typeof socket.handshake.auth?.controlToken === 'string'
        ? socket.handshake.auth.controlToken
        : undefined
    const handshakeError = getControlHandshakeError(
      { host: socket.handshake.headers.host, origin, controlToken: suppliedToken },
      security
    )
    if (handshakeError) {
      next(new Error(handshakeError))
      return
    }
    next()
  })

  // 监听 sessionManager 的任务更新事件（防抖推送完整快照）
  sessionManager.on('task:updated', (taskId: string) => {
    // 防抖：避免短时间内多次触发全量查询
    const existingTimer = snapshotDebounceTimers.get(taskId)
    if (existingTimer) {
      clearTimeout(existingTimer)
    }

    snapshotDebounceTimers.set(
      taskId,
      setTimeout(async () => {
        snapshotDebounceTimers.delete(taskId)
        try {
          const task = await sessionManager.getTask(taskId)
          if (task) {
            io.to(`task:${taskId}`).emit('task:update', task)
          }
        } catch (err) {
          logRuntimeError({
            eventType: 'websocket.task_update_publish_failed',
            taskId,
            phase: 'realtime_update',
            error: err,
            attributes: { operation: 'publish_task_update' }
          })
        }
      }, SNAPSHOT_DEBOUNCE_MS)
    )
  })

  // 监听消息添加事件（增量推送，带去重）
  sessionManager.on('message:added', (taskId: string, message: ChatMessage) => {
    if (isDuplicateMessage(taskId, message.id)) {
      return // 跳过重复消息
    }
    io.to(`task:${taskId}`).emit('task:message-added', {
      taskId,
      message
    } as TaskMessageAddedEvent)
  })

  // 监听状态变更事件
  sessionManager.on('status:changed', (taskId: string, status: TaskStatus) => {
    io.to(`task:${taskId}`).emit('task:status-changed', {
      taskId,
      status
    })
  })

  io.on('connection', (socket: Socket) => {
    console.log(`[ws] Client connected: ${socket.id}`)

    // Task events — client subscribes to get realtime task updates
    socket.on('task:subscribe', async (data: { taskId: string }) => {
      try {
        const taskId = data?.taskId
        if (
          typeof taskId !== 'string' ||
          !/^\d{1,19}$/.test(taskId) ||
          BigInt(taskId) <= 0n ||
          BigInt(taskId) > 9223372036854775807n
        ) {
          socket.emit('task:error', { message: 'A valid taskId is required' })
          return
        }
        socket.join(`task:${taskId}`)
        console.log(`[ws] Client ${socket.id} subscribed to task ${taskId}`)

        // Send current task state immediately (full snapshot)
        const task = await sessionManager.getTask(taskId)
        if (task) {
          socket.emit('task:update', task)
        } else {
          socket.leave(`task:${taskId}`)
          socket.emit('task:error', { message: 'Task not found' })
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        socket.emit('task:error', { message })
      }
    })

    socket.on('task:unsubscribe', (data: { taskId: string }) => {
      const taskId = data?.taskId
      if (typeof taskId === 'string') {
        socket.leave(`task:${taskId}`)
        console.log(`[ws] Client ${socket.id} unsubscribed from task ${taskId}`)
      }
    })

    socket.on('disconnect', () => {
      console.log(`[ws] Client disconnected: ${socket.id}`)
    })
  })

  return io
}
