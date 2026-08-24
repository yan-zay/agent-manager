import { computed, ref } from 'vue'
import { controlFetch } from '../services/control-session.js'
import type {
  EvidenceReferenceCapabilities,
  TaskEvidenceReferenceState
} from '../types/evidence-reference.js'

interface ApiEnvelope<T> {
  success: boolean
  data?: T
  error?: string
}
const BASE = '/api/v1/evidence'

export function useEvidenceReferenceApi() {
  const loadingCount = ref(0)
  const loading = computed(() => loadingCount.value > 0)

  async function request<T>(path: string, options?: RequestInit): Promise<T> {
    loadingCount.value++
    try {
      const response = await controlFetch(`${BASE}${path}`, options)
      const envelope = (await response
        .json()
        .catch(() => null)) as ApiEnvelope<T> | null
      if (!response.ok || !envelope?.success || envelope.data === undefined) {
        throw new Error(
          envelope?.error || `证据引用请求失败（HTTP ${response.status}）`
        )
      }
      return envelope.data
    } finally {
      loadingCount.value--
    }
  }

  return {
    loading,
    getCapabilities: () => request<EvidenceReferenceCapabilities>('/capabilities'),
    getReferences: (taskId: string) =>
      request<TaskEvidenceReferenceState>(
        `/tasks/${encodeURIComponent(taskId)}/references`
      ),
    replaceReferences: (taskId: string, upstreamTaskIds: string[]) =>
      request<TaskEvidenceReferenceState>(
        `/tasks/${encodeURIComponent(taskId)}/references`,
        {
          method: 'PUT',
          body: JSON.stringify({ upstreamTaskIds })
        }
      )
  }
}
