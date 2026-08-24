<template>
  <el-card class="task-recommendation-panel" shadow="never">
    <template #header>
      <div class="recommendation-header">
        <div>
          <strong>历史证据建议</strong>
          <small>同一源仓库的本机终态证据 · 只读 advisory</small>
        </div>
        <div class="recommendation-actions">
          <el-select
            v-model="windowDays"
            size="small"
            aria-label="历史样本时间窗"
            @change="loadRecommendations"
          >
            <el-option label="近 90 天" :value="90" />
            <el-option label="近 180 天" :value="180" />
            <el-option label="近 365 天" :value="365" />
          </el-select>
          <el-button
            size="small"
            :loading="loading"
            @click="loadRecommendations"
          >
            刷新
          </el-button>
        </div>
      </div>
    </template>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="建议不会自动应用"
      description="本面板不能修改风险策略、预算、Verification Profile、执行授权或无人值守开关；当前策略与独立验证门禁始终优先。"
    />

    <el-skeleton
      v-if="loading && !report"
      :rows="5"
      animated
      class="panel-state"
    />
    <el-alert
      v-else-if="error"
      class="panel-state"
      type="error"
      :closable="false"
      show-icon
      title="历史建议不可用"
      :description="error"
    />

    <template v-else-if="report">
      <dl class="evidence-meta" aria-label="建议证据元数据">
        <div>
          <dt>算法</dt>
          <dd>{{ report.algorithmVersion }}</dd>
        </div>
        <div>
          <dt>时间窗</dt>
          <dd>{{ report.evidence.windowDays }} 天</dd>
        </div>
        <div>
          <dt>可信 / 候选</dt>
          <dd>
            {{ report.evidence.trustedSamples }} /
            {{ report.evidence.candidateSamples }}
          </dd>
        </div>
        <div>
          <dt>排除坏样本</dt>
          <dd>{{ report.evidence.excludedSamples }}</dd>
        </div>
        <div>
          <dt>最低门槛</dt>
          <dd>{{ report.evidence.minimumRequired }} 个</dd>
        </div>
        <div>
          <dt>输入指纹</dt>
          <dd>
            <code :title="report.inputSha256">{{
              shortHash(report.inputSha256)
            }}</code>
          </dd>
        </div>
      </dl>

      <p class="window-range">
        样本范围 {{ formatTime(report.evidence.from) }} 至
        {{ formatTime(report.evidence.to) }}；最多读取
        {{ report.evidence.maximumSamples }} 个最近样本。
      </p>

      <div class="recommendation-grid">
        <section
          class="recommendation-item"
          aria-labelledby="risk-recommendation-title"
        >
          <header>
            <strong id="risk-recommendation-title">风险</strong>
            <RecommendationStatus :recommendation="report.risk" />
          </header>
          <template v-if="report.risk.status === 'available'">
            <p class="recommendation-result">
              建议等级
              <el-tag
                :type="riskTagType(report.risk.recommendation.level)"
                size="small"
              >
                {{ riskLabel(report.risk.recommendation.level) }}
              </el-tag>
            </p>
            <p>
              不利结果
              {{ report.risk.recommendation.features.adverseOutcomes }} 个（{{
                percent(report.risk.recommendation.features.adverseRate)
              }}）
            </p>
            <p>
              变更文件历史 P50 / P90：{{
                report.risk.recommendation.features.expectedChangedFilesP50
              }}
              /
              {{ report.risk.recommendation.features.expectedChangedFilesP90 }}
            </p>
            <ReasonList :reasons="report.risk.reasons" />
          </template>
          <UnavailableReason v-else :recommendation="report.risk" />
        </section>

        <section
          class="recommendation-item budget-item"
          aria-labelledby="budget-recommendation-title"
        >
          <header>
            <strong id="budget-recommendation-title">资源预算</strong>
            <RecommendationStatus :recommendation="report.budget" />
          </header>
          <template v-if="report.budget.status === 'available'">
            <p>
              仅基于 {{ report.budget.recommendation.successfulSamples }}
              个无失败、取消或预算阻断的成功样本。
            </p>
            <div class="budget-table" role="table" aria-label="预算建议">
              <div class="budget-row budget-head" role="row">
                <span>维度</span><span>历史 P90</span><span>建议上限</span>
              </div>
              <div
                v-for="dimension in budgetDimensions"
                :key="dimension.key"
                class="budget-row"
                role="row"
              >
                <span>{{ dimension.label }}</span>
                <span>{{
                  formatDimension(
                    dimension.key,
                    budgetValue(dimension.key).observedP90
                  )
                }}</span>
                <span>
                  <template
                    v-if="budgetValue(dimension.key).status === 'available'"
                  >
                    {{
                      formatDimension(
                        dimension.key,
                        budgetValue(dimension.key).recommendedLimit
                      )
                    }}
                    <el-tag
                      v-if="budgetValue(dimension.key).cappedByHardLimit"
                      type="warning"
                      size="small"
                    >
                      硬上限截断
                    </el-tag>
                  </template>
                  <span v-else>无正值样本</span>
                </span>
              </div>
            </div>
            <ReasonList :reasons="report.budget.reasons" />
          </template>
          <UnavailableReason v-else :recommendation="report.budget" />
        </section>

        <section
          class="recommendation-item"
          aria-labelledby="verification-recommendation-title"
        >
          <header>
            <strong id="verification-recommendation-title"
              >Verification Profile</strong
            >
            <RecommendationStatus :recommendation="report.verification" />
          </header>
          <template v-if="report.verification.status === 'available'">
            <p class="recommendation-result">
              {{
                verificationActionLabel(
                  report.verification.recommendation.action
                )
              }}
            </p>
            <p>
              同版本样本
              {{ report.verification.recommendation.matchingProfileSamples }} 个
              · 不利率
              {{
                percent(
                  report.verification.recommendation.matchingProfileAdverseRate
                )
              }}
            </p>
            <p>
              Profile v{{
                report.verification.recommendation.currentProfile.version
              }}
              · required
              {{
                report.verification.recommendation.currentProfile
                  .requiredCommandCount
              }}
              /
              {{
                report.verification.recommendation.currentProfile
                  .totalCommandCount
              }}
              ·
              <code>{{
                shortHash(
                  report.verification.recommendation.currentProfile
                    .profileSha256
                )
              }}</code>
            </p>
            <p class="fingerprints">
              命令仅显示指纹：
              <code
                v-for="fingerprint in report.verification.recommendation
                  .currentProfile.commandFingerprints"
                :key="fingerprint"
                :title="fingerprint"
              >
                {{ shortHash(fingerprint) }}
              </code>
            </p>
            <ReasonList :reasons="report.verification.reasons" />
          </template>
          <UnavailableReason v-else :recommendation="report.verification" />
        </section>
      </div>

      <details class="limitations">
        <summary>统计局限与安全边界（{{ report.limitations.length }}）</summary>
        <ul>
          <li v-for="limitation in report.limitations" :key="limitation">
            {{ limitation }}
          </li>
        </ul>
      </details>
    </template>
  </el-card>
</template>

<script setup lang="ts">
import { defineComponent, h, ref, watch, type PropType } from 'vue'
import { useApi } from '../composables/useApi.js'
import type {
  HistoricalBudgetDimension,
  HistoricalRecommendation,
  HistoricalRecommendationReport
} from '../types/recommendation.js'

const props = defineProps<{ projectPath: string }>()
const api = useApi()
const windowDays = ref(180)
const loading = ref(false)
const error = ref<string | null>(null)
const report = ref<HistoricalRecommendationReport | null>(null)
let requestSequence = 0

const RecommendationStatus = defineComponent({
  props: {
    recommendation: {
      type: Object as PropType<HistoricalRecommendation<unknown>>,
      required: true
    }
  },
  setup(statusProps) {
    return () => {
      const recommendation = statusProps.recommendation
      if (recommendation.status === 'unavailable') {
        return h(
          'span',
          { class: 'status-badge unavailable' },
          '不可用 · ' +
            recommendation.sampleSize +
            '/' +
            recommendation.minimumRequired
        )
      }
      return h(
        'span',
        {
          class: 'status-badge confidence-' + recommendation.confidence.level
        },
        '样本 ' +
          recommendation.sampleSize +
          ' · 置信度 ' +
          confidenceLabel(recommendation.confidence.level) +
          ' ' +
          Math.round(recommendation.confidence.score * 100) +
          '%'
      )
    }
  }
})

const UnavailableReason = defineComponent({
  props: {
    recommendation: {
      type: Object as PropType<HistoricalRecommendation<unknown>>,
      required: true
    }
  },
  setup(reasonProps) {
    return () => {
      const recommendation = reasonProps.recommendation
      if (recommendation.status !== 'unavailable') return null
      return h('p', { class: 'unavailable-reason' }, [
        recommendation.reason,
        h('code', recommendation.reasonCode)
      ])
    }
  }
})

const ReasonList = defineComponent({
  props: {
    reasons: {
      type: Array as PropType<Array<{ code: string; message: string }>>,
      required: true
    }
  },
  setup(reasonProps) {
    return () =>
      h(
        'ul',
        { class: 'reason-list' },
        reasonProps.reasons.map((reason) =>
          h('li', { key: reason.code }, reason.message)
        )
      )
  }
})

const budgetDimensions: Array<{
  key: HistoricalBudgetDimension
  label: string
}> = [
  { key: 'tokens', label: 'Token' },
  { key: 'estimatedCostUsd', label: '费用' },
  { key: 'wallClockMs', label: '时长' },
  { key: 'artifactBytes', label: 'Artifact' },
  { key: 'outputBytes', label: '输出' },
  { key: 'processRssBytes', label: '进程内存' }
]

function hasSafeGuardrails(value: HistoricalRecommendationReport): boolean {
  return (
    value.mode === 'advisory_only' &&
    value.applied === false &&
    value.guardrails.mutatesPolicy === false &&
    value.guardrails.mutatesBudget === false &&
    value.guardrails.mutatesVerificationProfile === false &&
    value.guardrails.mayRemoveRequiredVerification === false &&
    value.guardrails.enablesDirectExecution === false &&
    value.guardrails.leavesLocalMachine === false
  )
}

async function loadRecommendations(): Promise<void> {
  const sequence = ++requestSequence
  loading.value = true
  error.value = null
  try {
    const response = await api.getHistoricalRecommendations({
      projectPath: props.projectPath,
      windowDays: windowDays.value
    })
    if (sequence !== requestSequence) return
    if (!response.success || !response.data) {
      throw new Error(response.error || '历史证据建议加载失败')
    }
    if (!hasSafeGuardrails(response.data)) {
      throw new Error('后端返回的建议缺少只读安全保证，已拒绝展示')
    }
    report.value = response.data
  } catch (caught) {
    if (sequence !== requestSequence) return
    report.value = null
    error.value =
      caught instanceof Error ? caught.message : '历史证据建议加载失败'
  } finally {
    if (sequence === requestSequence) loading.value = false
  }
}

function shortHash(value: string): string {
  return value ? value.slice(0, 12) + '…' : '-'
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleDateString('zh-CN')
}

function percent(value: number): string {
  return (value * 100).toFixed(2) + '%'
}

function confidenceLabel(value: 'low' | 'medium' | 'high'): string {
  return value === 'high' ? '高' : value === 'medium' ? '中' : '低'
}

function riskLabel(value: 'low' | 'medium' | 'high'): string {
  return value === 'high' ? '高' : value === 'medium' ? '中' : '低'
}

function riskTagType(
  value: 'low' | 'medium' | 'high'
): 'success' | 'warning' | 'danger' {
  return value === 'high'
    ? 'danger'
    : value === 'medium'
      ? 'warning'
      : 'success'
}

function verificationActionLabel(
  value: 'retain_current' | 'strengthen_or_diagnose' | 'define_required_profile'
): string {
  if (value === 'retain_current') return '建议保持当前 Profile 并继续监测'
  if (value === 'define_required_profile')
    return '建议人工定义 required 验证覆盖'
  return '建议先诊断失败分类，再人工增强验证覆盖'
}

function budgetValue(key: HistoricalBudgetDimension) {
  if (!report.value || report.value.budget.status !== 'available') {
    throw new Error('Budget recommendation is unavailable')
  }
  return report.value.budget.recommendation.dimensions[key]
}

function formatDimension(
  key: HistoricalBudgetDimension,
  value: number | null
): string {
  if (value === null) return '-'
  if (key === 'estimatedCostUsd') return '$' + value.toFixed(2)
  if (key === 'wallClockMs') return Math.round(value / 60000) + ' 分钟'
  if (
    key === 'artifactBytes' ||
    key === 'outputBytes' ||
    key === 'processRssBytes'
  ) {
    return (value / 1024 ** 2).toFixed(1) + ' MiB'
  }
  return Math.round(value).toLocaleString('zh-CN')
}

watch(
  () => props.projectPath,
  (projectPath) => {
    report.value = null
    error.value = null
    if (projectPath) void loadRecommendations()
  },
  { immediate: true }
)
</script>

<style scoped>
.task-recommendation-panel {
  margin-top: 16px;
}

.recommendation-header,
.recommendation-header > div,
.recommendation-actions,
.recommendation-item header,
.recommendation-result,
.fingerprints {
  display: flex;
  align-items: center;
  gap: 8px;
}

.recommendation-header,
.recommendation-item header {
  justify-content: space-between;
}

.recommendation-header > div:first-child {
  align-items: flex-start;
  flex-direction: column;
  gap: 2px;
}

.recommendation-header small,
.window-range,
.recommendation-item p,
.limitations,
.evidence-meta dt {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.recommendation-actions :deep(.el-select) {
  width: 112px;
}

.panel-state,
.evidence-meta {
  margin-top: 16px;
}

.evidence-meta {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 1px;
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-border-color-lighter);
}

.evidence-meta div {
  min-width: 0;
  padding: 10px;
  background: var(--el-bg-color);
}

.evidence-meta dt {
  margin-bottom: 4px;
}

.evidence-meta dd {
  overflow: hidden;
  margin: 0;
  color: var(--el-text-color-primary);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.window-range {
  margin: 8px 0 0;
}

.recommendation-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 14px;
}

.recommendation-item {
  min-width: 0;
  padding: 13px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
}

.budget-item {
  grid-column: 1 / -1;
}

.status-badge {
  padding: 3px 7px;
  border-radius: 999px;
  background: var(--el-color-success-light-9);
  color: var(--el-color-success-dark-2);
  font-size: 11px;
  white-space: nowrap;
}

.status-badge.confidence-low,
.status-badge.unavailable {
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning-dark-2);
}

.recommendation-result {
  color: var(--el-text-color-primary) !important;
  font-weight: 600;
}

.reason-list,
.limitations ul {
  margin: 8px 0 0;
  padding-left: 18px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}

.unavailable-reason {
  display: grid;
  gap: 8px;
  padding: 10px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
}

.unavailable-reason code {
  width: max-content;
  font-size: 10px;
}

.budget-table {
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 5px;
}

.budget-row {
  display: grid;
  grid-template-columns: 1fr 1fr 1.4fr;
  gap: 8px;
  padding: 7px 9px;
  border-top: 1px solid var(--el-border-color-lighter);
  font-size: 11px;
}

.budget-row:first-child {
  border-top: 0;
}

.budget-head {
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-weight: 600;
}

.fingerprints {
  align-items: flex-start;
  flex-wrap: wrap;
}

.fingerprints code {
  font-size: 10px;
}

.limitations {
  margin-top: 14px;
}

.limitations summary {
  cursor: pointer;
  color: var(--el-text-color-regular);
  font-weight: 600;
}

@media (max-width: 900px) {
  .evidence-meta {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .recommendation-header,
  .recommendation-item header {
    align-items: flex-start;
    flex-direction: column;
  }

  .recommendation-grid,
  .evidence-meta {
    grid-template-columns: 1fr;
  }

  .budget-item {
    grid-column: auto;
  }

  .budget-row {
    grid-template-columns: 0.8fr 1fr 1.5fr;
  }
}
</style>
