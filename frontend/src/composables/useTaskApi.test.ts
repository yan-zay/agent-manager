import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useTaskApi, ApiError } from './useTaskApi'

// Mock fetch
const mockFetch = vi.fn()
global.fetch = mockFetch

describe('useTaskApi', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('ApiError', () => {
    it('creates error with message', () => {
      const err = new ApiError('test error')
      expect(err.message).toBe('test error')
      expect(err.name).toBe('ApiError')
    })

    it('creates error with status and code', () => {
      const err = new ApiError('not found', 404, 'NOT_FOUND')
      expect(err.status).toBe(404)
      expect(err.code).toBe('NOT_FOUND')
    })
  })

  describe('loading state', () => {
    it('starts as false', () => {
      const { loading } = useTaskApi()
      expect(loading.value).toBe(false)
    })
  })

  describe('listTasks', () => {
    it('calls correct URL with params', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: { tasks: [], total: 0 } }),
      })

      const { listTasks } = useTaskApi()
      await listTasks({ page: 1, limit: 20, status: 'planning' })

      expect(mockFetch).toHaveBeenCalledWith(expect.stringContaining('page=1'), expect.any(Object))
    })
  })

  describe('getTask', () => {
    it('calls correct URL', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: { id: '1' } }),
      })

      const { getTask } = useTaskApi()
      await getTask('1')

      expect(mockFetch).toHaveBeenCalledWith('/api/v1/tasks/1', expect.any(Object))
    })
  })

  describe('createTask', () => {
    it('sends POST with task data', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: { id: '1' } }),
      })

      const { createTask } = useTaskApi()
      await createTask({ name: 'Test', requirement: 'Test requirement' })

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ name: 'Test', requirement: 'Test requirement' }),
        })
      )
    })
  })

  describe('error handling', () => {
    it('throws ApiError on HTTP error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: () => Promise.resolve({ error: 'Task not found' }),
      })

      const { getTask } = useTaskApi()
      await expect(getTask('999')).rejects.toThrow(ApiError)
    })

    it('throws ApiError on network error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Failed to fetch'))

      const { getTask } = useTaskApi()
      await expect(getTask('1')).rejects.toThrow(ApiError)
    })

    it('throws ApiError on business error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: false, error: 'Already executing' }),
      })

      const { getTask } = useTaskApi()
      await expect(getTask('1')).rejects.toThrow(ApiError)
    })

    it('sets error ref on failure', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Server Error',
        json: () => Promise.resolve({ error: 'Internal error' }),
      })

      const { getTask, error } = useTaskApi()
      try {
        await getTask('1')
      } catch {
        // Expected
      }
      expect(error.value).toBe('Internal error')
    })
  })

  describe('deleteTask', () => {
    it('sends DELETE request', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: null }),
      })

      const { deleteTask } = useTaskApi()
      await deleteTask('1')

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks/1',
        expect.objectContaining({ method: 'DELETE' })
      )
    })
  })

  describe('generatePlan', () => {
    it('sends POST to plan endpoint', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: null }),
      })

      const { generatePlan } = useTaskApi()
      await generatePlan('1')

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks/1/plan',
        expect.objectContaining({ method: 'POST' })
      )
    })
  })

  describe('approvePlan', () => {
    it('sends approval with feedback', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: null }),
      })

      const { approvePlan } = useTaskApi()
      await approvePlan('1', false, 'Need more detail')

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks/1/approve',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ approved: false, feedback: 'Need more detail' }),
        })
      )
    })
  })

  describe('chatWithA', () => {
    it('sends message to chat endpoint', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: null }),
      })

      const { chatWithA } = useTaskApi()
      await chatWithA('1', 'Hello')

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks/1/chat',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ message: 'Hello' }),
        })
      )
    })
  })

  describe('addExecutionGuidance', () => {
    it('persists human guidance before a rework execution', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: null }),
      })

      const { addExecutionGuidance } = useTaskApi()
      await addExecutionGuidance('13', '将异常日志改为固定文本')

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks/13/guidance',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ guidance: '将异常日志改为固定文本' }),
        })
      )
    })
  })
})
