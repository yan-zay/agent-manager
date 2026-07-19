/**
 * 通用 API 调用（仅保留 V5 仍在使用的端点）
 *
 * V4 遗留端点（dispatcher、issues、workers、alerts 等）已移除
 */

import { ref, computed } from 'vue'

interface ApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
  meta?: { page?: number; limit?: number; total?: number }
}

const BASE = '/api/v1'

export function useApi() {
  const loadingCount = ref(0)
  const loading = computed(() => loadingCount.value > 0)
  const error = ref<string | null>(null)

  async function request<T>(url: string, options?: RequestInit): Promise<ApiResponse<T>> {
    loadingCount.value++
    error.value = null

    try {
      const target = url.startsWith('/api/') ? url : `${BASE}${url}`
      const res = await fetch(target, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
      })
      const payload = await res.json().catch(() => null)
      if (payload) return payload

      const errorMsg = res.ok ? 'Empty response' : `HTTP ${res.status}`
      error.value = errorMsg
      return { success: false, error: errorMsg }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Network error'
      error.value = errorMsg
      return { success: false, error: errorMsg }
    } finally {
      loadingCount.value--
    }
  }

  return {
    loading,
    error,
    getSettingsStatus: () => request('/settings/status'),
    health: () => request('/api/health'),
    getAgentConfig: () => request('/settings/agents'),
    updateAgentConfig: (config: unknown) =>
      request('/settings/agents', {
        method: 'PUT',
        body: JSON.stringify(config),
      }),
    getContentLimits: () => request('/settings/content-limits'),
    updateContentLimits: (config: unknown) =>
      request('/settings/content-limits', {
        method: 'PUT',
        body: JSON.stringify(config),
      }),
    getAgentsHealth: () => request('/settings/agents/health'),
    probeAgent: (role: string) =>
      request(`/settings/agents/${encodeURIComponent(role)}/probe`, { method: 'POST' }),
    getStats: () => request('/settings/stats'),
  }
}
