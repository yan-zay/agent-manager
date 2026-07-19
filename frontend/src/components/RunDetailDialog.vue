<template>
  <el-dialog
    v-model="visible"
    width="min(1080px, 96vw)"
    :close-on-click-modal="false"
    destroy-on-close
  >
    <template #header>
      <div class="dialog-header">
        <span>运行与调用监控</span>
        <el-tooltip content="刷新监控数据" placement="bottom">
          <el-button
            circle
            size="small"
            :icon="Refresh"
            :loading="loading"
            @click="() => loadData()"
          />
        </el-tooltip>
      </div>
    </template>

    <div v-loading="loading" class="monitor-body">
      <el-tabs v-model="activeTab">
        <el-tab-pane label="概览" name="overview">
          <template v-if="monitoring">
            <div class="metric-grid">
              <div v-for="metric in summaryMetrics" :key="metric.label" class="metric-item">
                <span>{{ metric.label }}</span>
                <strong>{{ metric.value }}</strong>
              </div>
            </div>

            <h3 class="section-title">角色统计</h3>
            <el-table :data="monitoring.roles" size="small" border>
              <el-table-column label="角色" width="72">
                <template #default="{ row }">
                  <span class="agent-badge" :class="`agent-${row.role}`">{{ row.role }}</span>
                </template>
              </el-table-column>
              <el-table-column prop="invocations" label="调用" width="76" />
              <el-table-column prop="failures" label="失败" width="76" />
              <el-table-column label="输入字符" min-width="120">
                <template #default="{ row }">{{ formatNumber(row.inputChars) }}</template>
              </el-table-column>
              <el-table-column label="输出字符" min-width="120">
                <template #default="{ row }">{{ formatNumber(row.outputChars) }}</template>
              </el-table-column>
              <el-table-column label="输入 Token" min-width="120">
                <template #default="{ row }">{{ formatNumber(row.inputTokens) }}</template>
              </el-table-column>
              <el-table-column label="输出 Token" min-width="120">
                <template #default="{ row }">{{ formatNumber(row.outputTokens) }}</template>
              </el-table-column>
              <el-table-column label="累计耗时" min-width="110">
                <template #default="{ row }">{{ formatDuration(row.duration) }}</template>
              </el-table-column>
            </el-table>

            <h3 class="section-title">运行实例</h3>
            <el-table :data="runs" size="small" border>
              <el-table-column prop="id" label="Run" width="80" />
              <el-table-column label="类型" width="80">
                <template #default="{ row }">
                  <el-tag :type="row.runType === 'plan' ? 'info' : 'primary'" size="small">
                    {{ row.runType === 'plan' ? '方案' : '执行' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="100">
                <template #default="{ row }">
                  <el-tag :type="getStatusTagType(row.status)" size="small">{{
                    row.status
                  }}</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="轮次" width="72">
                <template #default="{ row }">{{ row.result?.iterations ?? '-' }}</template>
              </el-table-column>
              <el-table-column label="收敛" width="72">
                <template #default="{ row }">
                  {{
                    row.result?.converged === undefined ? '-' : row.result.converged ? '是' : '否'
                  }}
                </template>
              </el-table-column>
              <el-table-column label="开始" min-width="170">
                <template #default="{ row }">{{ formatTime(row.startedAt) }}</template>
              </el-table-column>
              <el-table-column label="完成" min-width="170">
                <template #default="{ row }">{{ getCompletionLabel(row) }}</template>
              </el-table-column>
              <el-table-column
                prop="errorMessage"
                label="错误"
                min-width="180"
                show-overflow-tooltip
              >
                <template #default="{ row }">{{ row.errorMessage || '-' }}</template>
              </el-table-column>
            </el-table>
          </template>
          <el-empty v-else-if="!loading" description="暂无监控数据" />
        </el-tab-pane>

        <el-tab-pane label="调用明细" name="invocations">
          <el-table
            v-if="monitoring?.invocations.length"
            :data="monitoring.invocations"
            size="small"
            border
            max-height="560"
          >
            <el-table-column label="Run / 轮次" width="108">
              <template #default="{ row }">
                {{ row.runId ? `#${row.runId}` : '-' }} / {{ row.iteration || '-' }}
              </template>
            </el-table-column>
            <el-table-column label="传递" min-width="112">
              <template #default="{ row }">
                {{ row.sourceRoles.length ? row.sourceRoles.join('+') : 'system' }} →
                {{ row.agentRole }}
              </template>
            </el-table-column>
            <el-table-column prop="phase" label="阶段" min-width="160" show-overflow-tooltip />
            <el-table-column label="输入 / 输出字符" min-width="150">
              <template #default="{ row }">
                {{ formatNumber(row.inputChars) }} / {{ formatNumber(row.outputChars) }}
              </template>
            </el-table-column>
            <el-table-column label="输入 / 输出 Token" min-width="150">
              <template #default="{ row }">
                {{ formatNumber(row.inputTokens) }} / {{ formatNumber(row.outputTokens) }}
              </template>
            </el-table-column>
            <el-table-column label="模式" width="72">
              <template #default="{ row }">{{ row.readOnly ? '只读' : '可写' }}</template>
            </el-table-column>
            <el-table-column label="状态" width="96">
              <template #default="{ row }">
                <el-tag :type="getInvocationStatusType(row.status)" size="small">
                  {{ row.status }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="耗时" width="96">
              <template #default="{ row }">{{ formatDuration(row.duration) }}</template>
            </el-table-column>
            <el-table-column label="开始" min-width="170">
              <template #default="{ row }">{{ formatTime(row.startedAt) }}</template>
            </el-table-column>
            <el-table-column prop="errorMessage" label="错误" min-width="180" show-overflow-tooltip>
              <template #default="{ row }">{{ row.errorMessage || '-' }}</template>
            </el-table-column>
          </el-table>
          <el-empty v-else-if="!loading" description="暂无 Agent 调用记录" />
        </el-tab-pane>
      </el-tabs>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import { useTaskApi } from '../composables/useTaskApi.js'
import { formatNumber, formatTime } from '../utils/format.js'

interface RunRecord {
  id: string
  taskId: string
  runType: string
  status: string
  agentRole: string
  result?: { iterations?: number; converged?: boolean; paused?: boolean; reason?: string }
  errorMessage?: string
  startedAt: string
  completedAt?: string
}

interface InvocationRecord {
  id: string
  runId?: string
  agentRole: 'A' | 'B' | 'C'
  sourceRoles: string[]
  phase: string
  iteration: number
  readOnly: boolean
  status: string
  inputChars: number
  outputChars: number
  inputTokens: number
  outputTokens: number
  duration: number
  errorMessage?: string
  startedAt: string
}

interface MonitoringData {
  summary: {
    planIterations: number
    executionIterations: number
    totalIterations: number
    totalInvocations: number
    failedInvocations: number
    inputChars: number
    outputChars: number
    inputTokens: number
    outputTokens: number
    duration: number
  }
  roles: Array<{
    role: 'A' | 'B' | 'C'
    invocations: number
    failures: number
    inputChars: number
    outputChars: number
    inputTokens: number
    outputTokens: number
    duration: number
  }>
  invocations: InvocationRecord[]
}

const props = defineProps<{ modelValue: boolean; taskId: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
const { getTaskRuns, getTaskMonitoring } = useTaskApi()

const visible = ref(props.modelValue)
const loading = ref(false)
const activeTab = ref('overview')
const runs = ref<RunRecord[]>([])
const monitoring = ref<MonitoringData | null>(null)
let refreshTimer: ReturnType<typeof setInterval> | undefined

const summaryMetrics = computed(() => {
  const summary = monitoring.value?.summary
  if (!summary) return []
  return [
    { label: '方案轮次', value: formatNumber(summary.planIterations) },
    { label: '执行轮次', value: formatNumber(summary.executionIterations) },
    { label: 'Agent 调用', value: formatNumber(summary.totalInvocations) },
    { label: '失败调用', value: formatNumber(summary.failedInvocations) },
    { label: '输入字符', value: formatNumber(summary.inputChars) },
    { label: '输出字符', value: formatNumber(summary.outputChars) },
    { label: '输入 Token', value: formatNumber(summary.inputTokens) },
    { label: '输出 Token', value: formatNumber(summary.outputTokens) },
  ]
})

watch(
  () => props.modelValue,
  value => {
    visible.value = value
    stopPolling()
    if (value) {
      void loadData()
      refreshTimer = setInterval(() => void loadData(true), 3000)
    }
  },
  { immediate: true }
)
watch(visible, value => {
  emit('update:modelValue', value)
  if (!value) stopPolling()
})

async function loadData(silent = false) {
  if (!silent) loading.value = true
  try {
    const [runData, monitoringData] = await Promise.all([
      getTaskRuns(props.taskId),
      getTaskMonitoring(props.taskId),
    ])
    runs.value = runData as RunRecord[]
    monitoring.value = monitoringData as MonitoringData
  } catch {
    if (!silent) {
      runs.value = []
      monitoring.value = null
    }
  } finally {
    if (!silent) loading.value = false
  }
}

function stopPolling() {
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = undefined
}

function formatDuration(duration: number): string {
  if (duration < 1000) return `${duration}ms`
  if (duration < 60_000) return `${(duration / 1000).toFixed(1)}s`
  return `${(duration / 60_000).toFixed(1)}m`
}

function getStatusTagType(status: string): 'success' | 'danger' | 'warning' | 'info' {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'running' || status === 'paused') return 'warning'
  return 'info'
}

function getInvocationStatusType(status: string): 'success' | 'danger' | 'warning' | 'info' {
  if (status === 'completed') return 'success'
  if (status === 'failed' || status === 'rejected') return 'danger'
  if (status === 'running') return 'warning'
  return 'info'
}

function getCompletionLabel(run: Partial<RunRecord>): string {
  if (run.status === 'paused') return '等待人工决策'
  if (run.completedAt) return formatTime(run.completedAt)
  return '进行中'
}

onBeforeUnmount(stopPolling)
</script>

<style scoped>
.dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-right: 4px;
  font-size: 16px;
  font-weight: 600;
}

.monitor-body {
  min-height: 260px;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(120px, 1fr));
  border: 1px solid var(--el-border-color);
  border-right: 0;
  border-bottom: 0;
  margin-bottom: 18px;
}

.metric-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 10px 12px;
  border-right: 1px solid var(--el-border-color);
  border-bottom: 1px solid var(--el-border-color);
}

.metric-item span {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.metric-item strong {
  color: var(--el-text-color-primary);
  font-size: 18px;
  letter-spacing: 0;
}

.section-title {
  margin: 18px 0 8px;
  font-size: 14px;
  font-weight: 600;
}

.agent-badge {
  display: inline-flex;
  width: 26px;
  height: 22px;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: #fff;
  font-size: 12px;
  font-weight: 600;
}

.agent-A {
  background: #7c3aed;
}

.agent-B {
  background: #d9467d;
}

.agent-C {
  background: #2563a8;
}

@media (max-width: 720px) {
  .metric-grid {
    grid-template-columns: repeat(2, minmax(100px, 1fr));
  }
}
</style>
