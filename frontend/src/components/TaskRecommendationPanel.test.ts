import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import TaskRecommendationPanel from './TaskRecommendationPanel.vue'
import type { HistoricalRecommendationReport } from '../types/recommendation.js'

const apiMocks = vi.hoisted(() => ({
  getHistoricalRecommendations: vi.fn()
}))

vi.mock('../composables/useApi.js', () => ({
  useApi: () => apiMocks
}))

const report: HistoricalRecommendationReport = {
  schemaVersion: 1,
  algorithmVersion: 'historical-advisory-v1',
  generatedAt: '2026-08-20T00:00:00.000Z',
  mode: 'advisory_only',
  applied: false,
  projectKeySha256: 'a'.repeat(64),
  inputSha256: 'b'.repeat(64),
  evidence: {
    source: 'local_control_plane',
    windowDays: 180,
    from: '2026-02-21T00:00:00.000Z',
    to: '2026-08-20T00:00:00.000Z',
    candidateSamples: 14,
    trustedSamples: 12,
    excludedSamples: 2,
    minimumRequired: 10,
    maximumSamples: 500
  },
  risk: {
    status: 'available',
    sampleSize: 12,
    minimumRequired: 10,
    confidence: {
      level: 'medium',
      score: 0.68,
      basis: 'eligible_local_sample_count'
    },
    recommendation: {
      level: 'medium',
      policyOverride: false,
      directExecutionEligible: null,
      features: {
        adverseOutcomes: 1,
        adverseRate: 0.0833,
        historicalRiskDistribution: { low: 8, medium: 3, high: 1 },
        expectedChangedFilesP50: 6,
        expectedChangedFilesP90: 12,
        expectedChangedBytesP50: 10000,
        expectedChangedBytesP90: 50000,
        targetExpectedChangedFiles: null,
        targetExpectedChangedBytes: null
      }
    },
    reasons: [
      { code: 'HISTORICAL_ADVERSE_RATE', message: '本机不利结果率为 8.33%' }
    ]
  },
  budget: {
    status: 'available',
    sampleSize: 11,
    minimumRequired: 10,
    confidence: {
      level: 'medium',
      score: 0.67,
      basis: 'eligible_local_sample_count'
    },
    recommendation: {
      successfulSamples: 11,
      dimensions: {
        tokens: budgetDimension(12000, 15000, 2000000),
        estimatedCostUsd: budgetDimension(1, 1.25, 100),
        wallClockMs: budgetDimension(600000, 780000, 14400000),
        artifactBytes: budgetDimension(1048576, 2097152, 268435456),
        outputBytes: budgetDimension(1048576, 2097152, 67108864),
        processRssBytes: budgetDimension(134217728, 167772160, 2147483648)
      }
    },
    reasons: [{ code: 'P90_WITH_SAFETY_HEADROOM', message: 'P90 加 25% 余量' }]
  },
  verification: {
    status: 'available',
    sampleSize: 10,
    minimumRequired: 10,
    confidence: {
      level: 'medium',
      score: 0.65,
      basis: 'eligible_local_sample_count'
    },
    recommendation: {
      action: 'retain_current',
      currentProfile: {
        source: 'stored',
        profileSha256: 'c'.repeat(64),
        version: 'v3',
        totalCommandCount: 2,
        requiredCommandCount: 2,
        commandFingerprints: ['d'.repeat(64), 'e'.repeat(64)]
      },
      matchingProfileSamples: 10,
      matchingProfileAdverseRate: 0
    },
    reasons: [
      { code: 'CURRENT_PROFILE_SUPPORTED', message: '当前 Profile 有历史支持' }
    ]
  },
  guardrails: {
    mutatesPolicy: false,
    mutatesBudget: false,
    mutatesVerificationProfile: false,
    mayRemoveRequiredVerification: false,
    enablesDirectExecution: false,
    leavesLocalMachine: false
  },
  limitations: [
    '统计只反映本机同仓库历史。',
    '任何建议均不会自动修改策略或授权。'
  ]
}

function budgetDimension(
  observedP90: number,
  recommendedLimit: number,
  hardLimit: number
) {
  return {
    status: 'available' as const,
    observations: 11,
    quantile: 'p90' as const,
    observedP90,
    safetyFactor: 1.25 as const,
    recommendedLimit,
    hardLimit,
    cappedByHardLimit: false
  }
}

function mountPanel(projectPath = 'D:/private/repository') {
  return mount(TaskRecommendationPanel, {
    props: { projectPath },
    global: {
      stubs: {
        'el-card': {
          template: '<section><slot name="header" /><slot /></section>'
        },
        'el-alert': {
          props: ['title', 'description'],
          template: '<div class="alert">{{ title }} {{ description }}</div>'
        },
        'el-skeleton': { template: '<div class="skeleton" />' },
        'el-select': {
          props: ['modelValue'],
          emits: ['update:modelValue', 'change'],
          template: '<select><slot /></select>'
        },
        'el-option': {
          props: ['label', 'value'],
          template: '<option :value="value">{{ label }}</option>'
        },
        'el-button': {
          emits: ['click'],
          template:
            '<button type="button" @click="$emit(\'click\')"><slot /></button>'
        },
        'el-tag': { template: '<span class="tag"><slot /></span>' }
      }
    }
  })
}

describe('TaskRecommendationPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.getHistoricalRecommendations.mockResolvedValue({
      success: true,
      data: structuredClone(report)
    })
  })

  it('renders explainable read-only evidence without exposing the repository or commands', async () => {
    const projectPath = 'D:/private/repository'
    const wrapper = mountPanel(projectPath)
    await flushPromises()

    expect(apiMocks.getHistoricalRecommendations).toHaveBeenCalledWith({
      projectPath,
      windowDays: 180
    })
    expect(wrapper.text()).toContain('historical-advisory-v1')
    expect(wrapper.text()).toContain('可信 / 候选')
    expect(wrapper.text()).toContain('12 / 14')
    expect(wrapper.text()).toContain('排除坏样本')
    expect(wrapper.text()).toContain('置信度 中 68%')
    expect(wrapper.text()).toContain('bbbbbbbbbbbb…')
    expect(wrapper.text()).toContain('统计局限与安全边界')
    expect(wrapper.text()).not.toContain(projectPath)
    expect(wrapper.text()).not.toContain('npm test')
    expect(wrapper.findAll('button').map((button) => button.text())).toEqual([
      '刷新'
    ])
  })

  it('shows unavailable independently when fewer than ten eligible samples exist', async () => {
    const unavailable = {
      status: 'unavailable' as const,
      sampleSize: 9,
      minimumRequired: 10,
      reasonCode: 'INSUFFICIENT_TRUSTED_SAMPLES',
      reason: '同一仓库的本机可信终态样本不足'
    }
    apiMocks.getHistoricalRecommendations.mockResolvedValue({
      success: true,
      data: {
        ...structuredClone(report),
        evidence: {
          ...report.evidence,
          candidateSamples: 9,
          trustedSamples: 9,
          excludedSamples: 0
        },
        risk: unavailable,
        budget: {
          ...unavailable,
          reasonCode: 'INSUFFICIENT_SUCCESSFUL_SAMPLES'
        },
        verification: {
          ...unavailable,
          reasonCode: 'INSUFFICIENT_VERIFICATION_BASELINES'
        }
      }
    })

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('不可用 · 9/10')
    expect(wrapper.text()).toContain('同一仓库的本机可信终态样本不足')
    expect(wrapper.text()).not.toContain('建议等级')
  })

  it('fails closed when the response claims it can mutate protected state', async () => {
    apiMocks.getHistoricalRecommendations.mockResolvedValue({
      success: true,
      data: {
        ...structuredClone(report),
        guardrails: {
          ...report.guardrails,
          enablesDirectExecution: true
        }
      }
    })

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('缺少只读安全保证')
    expect(wrapper.text()).not.toContain('historical-advisory-v1')
  })

  it('clears prior repository evidence while a new repository is loading', async () => {
    const wrapper = mountPanel('D:/repository-one')
    await flushPromises()
    expect(wrapper.text()).toContain('historical-advisory-v1')

    apiMocks.getHistoricalRecommendations.mockReturnValueOnce(
      new Promise(() => undefined)
    )
    await wrapper.setProps({ projectPath: 'D:/repository-two' })

    expect(apiMocks.getHistoricalRecommendations).toHaveBeenLastCalledWith({
      projectPath: 'D:/repository-two',
      windowDays: 180
    })
    expect(wrapper.text()).not.toContain('historical-advisory-v1')
    expect(wrapper.find('.skeleton').exists()).toBe(true)
  })
})
