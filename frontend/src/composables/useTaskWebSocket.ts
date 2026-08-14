/**
 * 任务 WebSocket 组合式函数
 *
 * 用于接收任务的实时更新，支持增量推送
 */

import { ref, onUnmounted } from 'vue'
import { io, Socket } from 'socket.io-client'
import type { TaskSession, ChatMessage } from '../types/task.js'
import { initializeControlSession } from '../services/control-session.js'

/**
 * 任务 WebSocket 组合式函数
 */
export function useTaskWebSocket() {
  const socket = ref<Socket | null>(null)
  const connected = ref(false)
  const error = ref<string | null>(null)
  const currentTaskId = ref<string | null>(null)

  // 保存监听器引用，用于精确取消
  let updateHandler: ((task: TaskSession) => void) | null = null
  let messageAddedHandler: ((data: { taskId: string; message: ChatMessage }) => void) | null = null
  let statusChangedHandler: ((data: { taskId: string; status: string }) => void) | null = null
  let errorHandler: ((data: { message: string }) => void) | null = null

  /**
   * 连接 WebSocket（支持自动重连）
   */
  function connect() {
    if (socket.value) return

    socket.value = io(window.location.origin, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      reconnectionAttempts: Infinity,
      auth: callback => {
        initializeControlSession()
          .then(controlToken => callback({ controlToken }))
          .catch(() => callback({}))
      }
    })

    socket.value.on('connect', () => {
      connected.value = true
      // 重新订阅当前任务（如果有）
      if (currentTaskId.value && updateHandler) {
        socket.value?.emit('task:subscribe', { taskId: currentTaskId.value })
      }
    })

    socket.value.on('disconnect', () => {
      connected.value = false
    })
  }

  /**
   * 手动重连
   */
  function reconnect() {
    if (socket.value) {
      socket.value.connect()
    } else {
      connect()
    }
  }

  /**
   * 订阅任务更新
   */
  function subscribeTask(
    taskId: string,
    onUpdate: (task: TaskSession) => void,
    onMessageAdded?: (message: ChatMessage) => void,
    onStatusChanged?: (status: string) => void
  ) {
    if (!socket.value) {
      connect()
    }

    // 取消之前的订阅
    if (currentTaskId.value) {
      unsubscribeTask()
    }

    currentTaskId.value = taskId

    // 完整状态更新（初始加载和重大变更）
    updateHandler = (task: TaskSession) => {
      if (task.id === taskId) {
        onUpdate(task)
      }
    }

    // 增量消息更新
    messageAddedHandler = (data: { taskId: string; message: ChatMessage }) => {
      if (data.taskId === taskId && onMessageAdded) {
        onMessageAdded(data.message)
      }
    }

    // 状态变更
    statusChangedHandler = (data: { taskId: string; status: string }) => {
      if (data.taskId === taskId && onStatusChanged) {
        onStatusChanged(data.status)
      }
    }

    errorHandler = (data: { message: string }) => {
      console.error('[WebSocket] Task error:', data.message)
      error.value = data.message
    }

    // 使用局部变量避免非空断言
    const s = socket.value
    if (!s) return

    // 监听完整更新
    s.on('task:update', updateHandler)

    // 监听增量更新
    s.on('task:message-added', messageAddedHandler)
    s.on('task:status-changed', statusChangedHandler)

    // 监听错误
    s.on('task:error', errorHandler)

    // 未连接时由 connect 回调订阅，避免 Socket.IO 缓冲队列与 connect 回调重复发送。
    if (s.connected) s.emit('task:subscribe', { taskId })
  }

  /**
   * 取消订阅任务
   */
  function unsubscribeTask() {
    if (socket.value && currentTaskId.value) {
      socket.value.emit('task:unsubscribe', { taskId: currentTaskId.value })

      // 精确移除监听器
      if (updateHandler) {
        socket.value.off('task:update', updateHandler)
        updateHandler = null
      }
      if (messageAddedHandler) {
        socket.value.off('task:message-added', messageAddedHandler)
        messageAddedHandler = null
      }
      if (statusChangedHandler) {
        socket.value.off('task:status-changed', statusChangedHandler)
        statusChangedHandler = null
      }
      if (errorHandler) {
        socket.value.off('task:error', errorHandler)
        errorHandler = null
      }

      currentTaskId.value = null
    }
  }

  /**
   * 断开连接
   */
  function disconnect() {
    unsubscribeTask()
    if (socket.value) {
      socket.value.disconnect()
      socket.value = null
      connected.value = false
    }
  }

  // 组件卸载时断开连接
  onUnmounted(() => {
    disconnect()
  })

  return {
    socket,
    connected,
    currentTaskId,
    connect,
    reconnect,
    error,
    subscribeTask,
    unsubscribeTask,
    disconnect,
  }
}
