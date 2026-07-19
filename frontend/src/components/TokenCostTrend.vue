<template>
  <div v-if="tokenUsage.length > 0" class="token-trend">
    <div class="trend-header">
      <span>Token 消耗趋势</span>
      <span class="trend-total">{{ formatNumber(totalTokens) }} tokens</span>
    </div>
    <div class="trend-content">
      <div v-for="usage in tokenUsage" :key="usage.agent" class="trend-bar-row">
        <div class="bar-label">{{ getAgentLabel(usage.agent) }}</div>
        <div class="bar-container">
          <div
            class="bar-fill"
            :class="`bar-${usage.agent}`"
            :style="{ width: getBarWidth(usage.totalTokens) + '%' }"
          />
        </div>
        <div class="bar-value">{{ formatNumber(usage.totalTokens) }}</div>
      </div>
      <div v-if="estimatedCost > 0" class="cost-estimate">
        <span class="cost-label">预估费用</span>
        <span class="cost-value">${{ estimatedCost.toFixed(4) }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { getAgentLabel } from '../utils/status.js'
import { formatNumber } from '../utils/format.js'

interface TokenUsage {
  agent: string
  inputTokens: number
  outputTokens: number
  totalTokens: number
  estimatedCost?: number
}

const props = defineProps<{
  tokenUsage: TokenUsage[]
}>()

const totalTokens = computed(() => props.tokenUsage.reduce((sum, u) => sum + u.totalTokens, 0))

const estimatedCost = computed(() =>
  props.tokenUsage.reduce((sum, u) => sum + (u.estimatedCost || 0), 0)
)

const maxTokens = computed(() => Math.max(...props.tokenUsage.map(u => u.totalTokens), 1))

function getBarWidth(tokens: number): number {
  return Math.max((tokens / maxTokens.value) * 100, 2)
}
</script>

<style scoped>
.token-trend {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  margin: 12px 0;
  overflow: hidden;
}

.trend-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  font-weight: 500;
  font-size: 14px;
}

.trend-total {
  color: var(--el-color-primary);
  font-size: 13px;
}

.trend-content {
  padding: 12px;
}

.trend-bar-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.bar-label {
  width: 80px;
  font-size: 12px;
  color: var(--el-text-color-regular);
  text-align: right;
}

.bar-container {
  flex: 1;
  height: 20px;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: 4px;
  transition: width 0.3s ease;
  min-width: 2%;
}

.bar-A {
  background: #7c3aed;
}
.bar-B {
  background: #ec4899;
}
.bar-C {
  background: #3b82f6;
}

.bar-value {
  width: 80px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  font-family: monospace;
}

.cost-estimate {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.cost-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.cost-value {
  font-size: 14px;
  font-weight: 500;
  color: var(--el-color-warning);
}
</style>
