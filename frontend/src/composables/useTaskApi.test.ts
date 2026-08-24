import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useTaskApi, ApiError } from './useTaskApi'

vi.mock('../services/control-session.js', () => ({
  controlFetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, {
      headers: { 'Content-Type': 'application/json' },
      ...init
    })
}))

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
        json: () => Promise.resolve({ success: true, data: { tasks: [], total: 0 } })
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
        json: () => Promise.resolve({ success: true, data: { id: '1' } })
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
        json: () => Promise.resolve({ success: true, data: { id: '1' } })
      })

      const { createTask } = useTaskApi()
      await createTask({ name: 'Test', requirement: 'Test requirement' })

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ name: 'Test', requirement: 'Test requirement' })
        })
      )
    })
  })

  describe('task dependencies', () => {
    it('loads and atomically replaces BIGINT string dependency IDs', async () => {
      const taskId = '9223372036854775807'
      const dependencyTaskIds = ['9223372036854775806', '9007199254740993']
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                taskId,
                ready: false,
                dependencyCount: 2,
                completedCount: 0,
                blockedReason: 'dependency_not_completed',
                dependencies: [],
                blockedBy: []
              }
            })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                taskId,
                ready: true,
                dependencyCount: 0,
                completedCount: 0,
                blockedReason: null,
                dependencies: [],
                blockedBy: []
              }
            })
        })

      const { getTaskDependencies, updateTaskDependencies } = useTaskApi()
      await getTaskDependencies(taskId)
      expect(mockFetch).toHaveBeenNthCalledWith(
        1,
        `/api/v1/tasks/${taskId}/dependencies`,
        expect.any(Object)
      )

      await updateTaskDependencies(taskId, dependencyTaskIds)
      expect(mockFetch).toHaveBeenNthCalledWith(
        2,
        `/api/v1/tasks/${taskId}/dependencies`,
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ dependencyTaskIds })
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
        json: () => Promise.resolve({ error: 'Task not found' })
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
        json: () => Promise.resolve({ success: false, error: 'Already executing' })
      })

      const { getTask } = useTaskApi()
      await expect(getTask('1')).rejects.toThrow(ApiError)
    })

    it('sets error ref on failure', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Server Error',
        json: () => Promise.resolve({ error: 'Internal error' })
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
        json: () => Promise.resolve({ success: true, data: null })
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
        json: () => Promise.resolve({ success: true, data: null })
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
        json: () => Promise.resolve({ success: true, data: null })
      })

      const { approvePlan } = useTaskApi()
      await approvePlan('1', false, 'Need more detail')

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks/1/approve',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ approved: false, feedback: 'Need more detail' })
        })
      )
    })
  })

  describe('chatWithA', () => {
    it('sends message to chat endpoint', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: null })
      })

      const { chatWithA } = useTaskApi()
      await chatWithA('1', 'Hello')

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks/1/chat',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ message: 'Hello' })
        })
      )
    })
  })

  describe('updateTaskAgentConfig', () => {
    it('sends Codex reasoning effort and service tier overrides', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: null })
      })

      const { updateTaskAgentConfig } = useTaskApi()
      await updateTaskAgentConfig('13', [
        {
          role: 'B',
          provider: 'codex',
          reasoningEffort: 'medium',
          serviceTier: 'default',
          inheritGlobal: false
        }
      ])

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks/13/agent-config',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify([
            {
              role: 'B',
              provider: 'codex',
              reasoningEffort: 'medium',
              serviceTier: 'default',
              inheritGlobal: false
            }
          ])
        })
      )
    })
  })

  describe('addExecutionGuidance', () => {
    it('persists human guidance before a rework execution', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: null })
      })

      const { addExecutionGuidance } = useTaskApi()
      await addExecutionGuidance('13', '将异常日志改为固定文本')

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/tasks/13/guidance',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ guidance: '将异常日志改为固定文本' })
        })
      )
    })
  })

  describe('verification profile', () => {
    it('loads and saves project verification commands', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ success: true, data: null })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                projectPath: 'D:/repo',
                name: 'Default',
                commands: []
              }
            })
        })

      const { getVerificationProfile, saveVerificationProfile } = useTaskApi()
      await getVerificationProfile('D:/repo')
      expect(mockFetch).toHaveBeenNthCalledWith(
        1,
        '/api/v1/workspace/verification?path=D%3A%2Frepo',
        expect.any(Object)
      )

      const commands = [
        { name: 'unit tests', command: 'npm test', required: true, timeout: 120000 }
      ]
      await saveVerificationProfile('D:/repo', 'Default', commands)
      expect(mockFetch).toHaveBeenNthCalledWith(
        2,
        '/api/v1/workspace/verification',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ projectPath: 'D:/repo', name: 'Default', commands })
        })
      )
    })
  })

  describe('verification baseline and waiver', () => {
    it('loads baselines and grants or revokes an expiring waiver', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ success: true, data: [] })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ success: true, data: { id: 'waiver-1' } })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ success: true, data: null })
        })
      const { getVerificationBaselines, saveVerificationWaiver, revokeVerificationWaiver } =
        useTaskApi()
      await getVerificationBaselines('13')
      expect(mockFetch).toHaveBeenNthCalledWith(
        1,
        '/api/v1/tasks/13/verification-baselines',
        expect.any(Object)
      )
      const expiresAt = '2026-08-14T00:00:00.000Z'
      await saveVerificationWaiver('13', '没有自动命令，采用人工验收。', expiresAt)
      expect(mockFetch).toHaveBeenNthCalledWith(
        2,
        '/api/v1/tasks/13/verification-waiver',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ reason: '没有自动命令，采用人工验收。', expiresAt })
        })
      )
      await revokeVerificationWaiver('13')
      expect(mockFetch).toHaveBeenNthCalledWith(
        3,
        '/api/v1/tasks/13/verification-waiver',
        expect.objectContaining({ method: 'DELETE' })
      )
    })
  })
})
