/**
 * 通用 API 调用（仅保留 V5 仍在使用的端点）
 *
 * V4 遗留端点（dispatcher、issues、workers、alerts 等）已移除
 */

import { ref, computed } from 'vue'
import { controlFetch } from '../services/control-session.js'
import type { DeploymentCapabilityReport } from '../types/deployment.js'
import type { ProviderInventory } from '../types/provider.js'
import type {
  GovernancePackActivationRequest,
  GovernancePackExport,
  GovernancePackPreview,
  GovernancePackRecord
} from '../types/governance-pack.js'
import type { HistoricalRecommendationReport } from '../types/recommendation.js'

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

  async function request<T>(
    url: string,
    options?: RequestInit
  ): Promise<ApiResponse<T>> {
    loadingCount.value++
    error.value = null

    try {
      const target = url.startsWith('/api/') ? url : `${BASE}${url}`
      const res = await controlFetch(target, options)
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

  async function downloadObservability(windowMinutes = 1440): Promise<Blob> {
    const res = await controlFetch(
      `${BASE}/observability/export?windowMinutes=${encodeURIComponent(String(windowMinutes))}`
    )
    if (!res.ok)
      throw new Error(`Observability export failed: HTTP ${res.status}`)
    return res.blob()
  }

  return {
    loading,
    error,
    getSettingsStatus: () => request('/settings/status'),
    health: () => request('/api/health'),
    getDeploymentCapabilities: () =>
      request<DeploymentCapabilityReport>('/system/deployment-capabilities'),
    getProviderCapabilities: () =>
      request<ProviderInventory>('/settings/providers'),
    getHistoricalRecommendations: (input: {
      projectPath: string
      windowDays?: number
      riskContext?: {
        expectedPaths: string[]
        expectedChangedFiles: number
        expectedChangedBytes: number
      }
    }) =>
      request<HistoricalRecommendationReport>('/recommendations/historical', {
        method: 'POST',
        body: JSON.stringify(input)
      }),
    getAgentConfig: () => request('/settings/agents'),
    updateAgentConfig: (config: unknown) =>
      request('/settings/agents', {
        method: 'PUT',
        body: JSON.stringify(config)
      }),
    getIterationConfig: () => request('/settings/iterations'),
    updateIterationConfig: (config: unknown) =>
      request('/settings/iterations', {
        method: 'PUT',
        body: JSON.stringify(config)
      }),
    getContentLimits: () => request('/settings/content-limits'),
    getResourceSettings: () => request('/settings/resources'),
    updateContentLimits: (config: unknown) =>
      request('/settings/content-limits', {
        method: 'PUT',
        body: JSON.stringify(config)
      }),
    getAgentsHealth: () => request('/settings/agents/health'),
    probeAgent: (role: string) =>
      request(`/settings/agents/${encodeURIComponent(role)}/probe`, {
        method: 'POST'
      }),
    getStats: () => request('/settings/stats'),
    getObservabilityMetrics: (windowMinutes = 1440) =>
      request(
        `/observability/metrics?windowMinutes=${encodeURIComponent(String(windowMinutes))}`
      ),
    getObservabilityAlerts: () =>
      request('/observability/alerts?status=active&limit=100'),
    getSloConfig: () => request('/observability/slo'),
    updateSloConfig: (config: unknown) =>
      request('/observability/slo', {
        method: 'PUT',
        body: JSON.stringify(config)
      }),
    getRiskPolicy: () => request('/governance/risk-policy'),
    updateRiskPolicy: (policy: unknown) =>
      request('/governance/risk-policy', {
        method: 'PUT',
        body: JSON.stringify({ policy })
      }),
    getTaskTemplates: () =>
      request('/governance/task-templates?includeDisabled=true'),
    createTaskTemplate: (template: unknown) =>
      request('/governance/task-templates', {
        method: 'POST',
        body: JSON.stringify(template)
      }),
    getTaskTemplateMetrics: () => request('/governance/task-template-metrics'),
    getGovernancePacks: () =>
      request<GovernancePackRecord[]>('/governance/packs'),
    validateGovernancePack: (input: unknown) =>
      request<GovernancePackPreview>('/governance/packs/validate', {
        method: 'POST',
        body: JSON.stringify(input)
      }),
    importGovernancePack: (input: GovernancePackExport) =>
      request<GovernancePackRecord>('/governance/packs/import', {
        method: 'POST',
        body: JSON.stringify(input)
      }),
    getGovernancePackImpact: (id: string, projectPath?: string) => {
      const query = projectPath
        ? `?projectPath=${encodeURIComponent(projectPath)}`
        : ''
      return request<GovernancePackPreview>(
        `/governance/packs/${encodeURIComponent(id)}/impact${query}`
      )
    },
    activateGovernancePack: (
      id: string,
      activation: GovernancePackActivationRequest
    ) =>
      request(`/governance/packs/${encodeURIComponent(id)}/activate`, {
        method: 'POST',
        body: JSON.stringify(activation)
      }),
    downloadObservability
  }
}
