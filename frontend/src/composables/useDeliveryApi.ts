import { computed, ref } from 'vue'
import { controlFetch } from '../services/control-session.js'
import type {
  DeliveryAuthorizationRecord,
  DeliveryCapabilities,
  DeliveryRequestRecord,
  DraftDeliveryInput,
  DraftDeliveryPreview
} from '../types/delivery.js'

interface ApiEnvelope<T> {
  success: boolean
  data?: T
  error?: string
}

const BASE = '/api/v1/deliveries'

export function useDeliveryApi() {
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
          envelope?.error || `草稿交付请求失败（HTTP ${response.status}）`
        )
      }
      return envelope.data
    } finally {
      loadingCount.value--
    }
  }

  return {
    loading,
    getCapabilities: (signal?: AbortSignal) =>
      request<DeliveryCapabilities>('/capabilities', { signal }),
    preview: (
      taskId: string,
      input: DraftDeliveryInput,
      signal?: AbortSignal
    ) =>
      request<DraftDeliveryPreview>(
        `/tasks/${encodeURIComponent(taskId)}/preview`,
        {
          method: 'POST',
          body: JSON.stringify(input),
          signal
        }
      ),
    prepare: (
      taskId: string,
      input: DraftDeliveryInput,
      previewEvidenceSha256: string,
      signal?: AbortSignal
    ) =>
      request<{
        request: DeliveryRequestRecord
        externalWritePerformed: false
        nextStep: string
      }>(`/tasks/${encodeURIComponent(taskId)}/requests`, {
        method: 'POST',
        body: JSON.stringify({ ...input, previewEvidenceSha256 }),
        signal
      }),
    listRequests: (taskId: string, signal?: AbortSignal) =>
      request<DeliveryRequestRecord[]>(
        `/tasks/${encodeURIComponent(taskId)}/requests`,
        { signal }
      ),
    authorize: (
      requestId: string,
      input: { reason: string; riskAcknowledged: true; expiresAt: string },
      signal?: AbortSignal
    ) =>
      request<{
        authorization: DeliveryAuthorizationRecord
        externalWritePerformed: false
        publishAvailable: false
        note: string
      }>(`/requests/${encodeURIComponent(requestId)}/authorizations`, {
        method: 'POST',
        body: JSON.stringify(input),
        signal
      })
  }
}
