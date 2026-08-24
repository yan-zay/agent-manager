<template>
  <div class="settings-view">
    <div class="page-header">
      <h1>设置</h1>
    </div>

    <div v-loading="loading">
      <el-alert
        v-if="error"
        :title="error"
        type="error"
        show-icon
        :closable="false"
        style="margin-bottom: 16px"
      />

      <template v-else>
        <el-card class="box-card" shadow="never">
          <template #header>
            <div class="card-header">
              <span>运行时信息</span>
            </div>
          </template>
          <el-descriptions :column="1" border size="small">
            <el-descriptions-item label="Manager Root">{{
              status?.managerRoot || '-'
            }}</el-descriptions-item>
            <el-descriptions-item label="AI-Factory Root">{{
              status?.aiFactoryRoot || '-'
            }}</el-descriptions-item>
            <el-descriptions-item label="Backend">{{
              status?.backendUrl || '-'
            }}</el-descriptions-item>
            <el-descriptions-item label="Frontend">{{
              frontendUrl
            }}</el-descriptions-item>
          </el-descriptions>
        </el-card>

        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>健康检查</span>
            </div>
          </template>
          <el-table
            class="responsive-table"
            :data="status?.checks || []"
            size="small"
            border
          >
            <el-table-column
              prop="label"
              label="检查项"
              :min-width="isMobile ? 150 : 200"
            />
            <el-table-column
              prop="ok"
              label="状态"
              :width="isMobile ? 76 : 100"
            >
              <template #default="{ row }">
                <el-tag :type="row.ok ? 'success' : 'danger'" size="small">
                  {{ row.ok ? 'OK' : 'Fail' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column
              v-if="!isMobile"
              prop="value"
              label="值"
              show-overflow-tooltip
            >
              <template #default="{ row }">
                {{ row.value === undefined ? '-' : String(row.value) }}
              </template>
            </el-table-column>
            <el-table-column
              v-if="!isMobile"
              prop="message"
              label="消息"
              show-overflow-tooltip
            >
              <template #default="{ row }">
                {{ row.message || '-' }}
              </template>
            </el-table-column>
          </el-table>
        </el-card>

        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>项目</span>
            </div>
          </template>
          <el-table
            class="responsive-table"
            :data="status?.projects || []"
            size="small"
            border
          >
            <el-table-column
              prop="project_id"
              label="项目"
              :min-width="isMobile ? 110 : 120"
            />
            <el-table-column
              v-if="!isMobile"
              prop="display_name"
              label="名称"
              show-overflow-tooltip
            />
            <el-table-column
              v-if="!isMobile"
              prop="github_repo"
              label="仓库"
              show-overflow-tooltip
            />
            <el-table-column
              prop="default_branch"
              label="分支"
              :width="isMobile ? 90 : 120"
            />
          </el-table>
        </el-card>

        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>Agent 配置</span>
              <el-button
                type="primary"
                size="small"
                :loading="savingAgents"
                :disabled="hasAgentProviderErrors"
                @click="saveAgentConfig"
              >
                保存
              </el-button>
            </div>
          </template>
          <div
            v-for="agent in agentConfig"
            :key="agent.role"
            class="agent-config-item"
          >
            <el-descriptions :column="isMobile ? 1 : 2" border size="small">
              <el-descriptions-item label="角色">{{
                agent.role
              }}</el-descriptions-item>
              <el-descriptions-item label="名称">
                <el-input v-model="agent.name" size="small" />
              </el-descriptions-item>
              <el-descriptions-item label="Provider">
                <el-select
                  v-model="agent.provider"
                  :disabled="!providerInventory"
                  size="small"
                  @change="handleProviderChange(agent)"
                >
                  <el-option
                    v-for="option in providerOptions(agent)"
                    :key="option.providerId"
                    :label="option.label"
                    :value="option.providerId"
                    :disabled="option.disabled"
                    :class="{
                      'provider-option-unavailable':
                        option.configuredUnavailable
                    }"
                  />
                </el-select>
              </el-descriptions-item>
              <el-descriptions-item label="CLI 路径">
                <el-input v-model="agent.cliPath" size="small" />
              </el-descriptions-item>
              <el-descriptions-item label="模型">
                <el-input
                  v-model="agent.model"
                  :disabled="!supportsConfiguration(agent, 'model')"
                  size="small"
                  placeholder="使用 CLI 默认模型"
                />
              </el-descriptions-item>
              <el-descriptions-item
                v-if="
                  supportsConfiguration(agent, 'reasoningEffort') ||
                  agent.reasoningEffort !== undefined
                "
                label="推理强度"
              >
                <el-select
                  v-model="agent.reasoningEffort"
                  :disabled="!supportsConfiguration(agent, 'reasoningEffort')"
                  size="small"
                  placeholder="使用 Codex 默认值"
                >
                  <el-option label="低（low）" value="low" />
                  <el-option label="中（medium）" value="medium" />
                  <el-option label="高（high）" value="high" />
                  <el-option label="极高（xhigh）" value="xhigh" />
                  <el-option label="最大（max）" value="max" />
                  <el-option label="Ultra（ultra）" value="ultra" />
                </el-select>
              </el-descriptions-item>
              <el-descriptions-item
                v-if="
                  supportsConfiguration(agent, 'serviceTier') ||
                  agent.serviceTier !== undefined
                "
                label="速度"
              >
                <el-select
                  v-model="agent.serviceTier"
                  :disabled="!supportsConfiguration(agent, 'serviceTier')"
                  size="small"
                  placeholder="使用 Codex 默认值"
                >
                  <el-option label="标准（default）" value="default" />
                  <el-option label="快速（fast）" value="fast" />
                  <el-option
                    label="快速兼容别名（priority）"
                    value="priority"
                  />
                  <el-option label="弹性（flex）" value="flex" />
                </el-select>
              </el-descriptions-item>
              <el-descriptions-item label="启用">
                <el-switch v-model="agent.enabled" />
              </el-descriptions-item>
            </el-descriptions>
            <el-alert
              v-if="providerIssue(agent)"
              class="provider-contract-error"
              type="error"
              :closable="false"
              show-icon
              title="已配置 Provider 当前不可用"
              :description="providerIssue(agent) || undefined"
            />
          </div>
        </el-card>

        <HarnessCatalogPanel
          :inventory="providerInventory"
          :loading="providerCatalogLoading"
          :error="providerCatalogError"
        />

        <GovernancePackCatalogPanel />

        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>内容与调用限制</span>
              <el-button
                type="primary"
                size="small"
                :loading="savingContentLimits"
                @click="saveContentLimits"
              >
                保存
              </el-button>
            </div>
          </template>

          <el-tabs v-if="contentLimits" class="limit-tabs">
            <el-tab-pane label="Agent I/O">
              <el-table :data="agentLimitRows" size="small" border>
                <el-table-column prop="role" label="角色" width="72">
                  <template #default="{ row }">
                    <span
                      class="agent-badge"
                      :class="getAgentBadgeClass(row.role)"
                    >
                      {{ row.role }}
                    </span>
                  </template>
                </el-table-column>
                <el-table-column label="单次输入字符上限" min-width="180">
                  <template #default="{ row }">
                    <el-input-number
                      v-model="row.limits.inputChars"
                      :min="1000"
                      :max="20000000"
                      :step="10000"
                      :controls="false"
                      class="limit-input"
                    />
                  </template>
                </el-table-column>
                <el-table-column label="单次输出字符上限" min-width="180">
                  <template #default="{ row }">
                    <el-input-number
                      v-model="row.limits.outputChars"
                      :min="1000"
                      :max="20000000"
                      :step="10000"
                      :controls="false"
                      class="limit-input"
                    />
                  </template>
                </el-table-column>
              </el-table>
            </el-tab-pane>

            <el-tab-pane label="任务字段">
              <div class="limit-grid">
                <label
                  v-for="field in taskFieldRows"
                  :key="field.key"
                  class="limit-field"
                >
                  <span>{{ field.label }}</span>
                  <el-input-number
                    v-model="contentLimits.taskFields[field.key]"
                    :min="1000"
                    :max="20000000"
                    :step="10000"
                    :controls="false"
                    class="limit-input"
                  />
                </label>
              </div>
            </el-tab-pane>
          </el-tabs>
        </el-card>

        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>全局任务迭代次数</span>
              <el-button
                type="primary"
                size="small"
                :loading="savingIterations"
                :disabled="!iterationConfig"
                @click="saveIterationConfig"
              >
                保存
              </el-button>
            </div>
          </template>
          <el-alert
            v-if="iterationError"
            type="error"
            :closable="false"
            show-icon
            :title="iterationError"
          />
          <div v-if="iterationConfig" class="iteration-settings">
            <label class="iteration-field">
              <span>
                <strong>方案最大轮数</strong>
                <small>每次方案生成最多经过的 A/B/C 评审轮数，最少为 2。</small>
              </span>
              <el-input-number
                v-model="iterationConfig.maxPlanIterations"
                :min="2"
                :max="20"
                controls-position="right"
              />
            </label>
            <label class="iteration-field">
              <span>
                <strong>执行最大轮数</strong>
                <small>每次代码执行、验证与审查循环允许的最大轮数。</small>
              </span>
              <el-input-number
                v-model="iterationConfig.maxExecutionIterations"
                :min="1"
                :max="20"
                controls-position="right"
              />
            </label>
            <el-alert
              type="info"
              :closable="false"
              show-icon
              title="配置从下一次方案或执行运行开始生效；Ultracode 与 Workflow 的额外轮数仍会叠加。"
            />
          </div>
        </el-card>

        <!-- Agent CLI 状态 -->
        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>Agent CLI 状态</span>
              <el-tag
                :type="
                  agentsHealth?.summary?.unavailable === 0
                    ? 'success'
                    : 'warning'
                "
                size="small"
              >
                {{ agentsHealth?.summary?.available ?? 0 }}/{{
                  agentsHealth?.summary?.total ?? 0
                }}
                CLI 可用
              </el-tag>
            </div>
          </template>
          <el-table
            class="responsive-table"
            :data="agentsHealth?.agents || []"
            size="small"
            border
          >
            <el-table-column label="角色" :width="isMobile ? 58 : 80">
              <template #default="{ row }">
                <span class="agent-badge" :class="getAgentBadgeClass(row.role)">
                  {{ row.role }}
                </span>
              </template>
            </el-table-column>
            <el-table-column v-if="!isMobile" prop="name" label="名称" />
            <el-table-column
              v-if="!isMobile"
              prop="provider"
              label="Provider"
              width="120"
            />
            <el-table-column label="CLI" :width="isMobile ? 76 : 100">
              <template #default="{ row }">
                <el-tag
                  :type="row.available ? 'success' : 'danger'"
                  size="small"
                >
                  {{ row.available ? '可用' : '不可用' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column v-if="!isMobile" label="响应时间" width="100">
              <template #default="{ row }">
                {{
                  row.responseTime !== undefined ? `${row.responseTime}ms` : '-'
                }}
              </template>
            </el-table-column>
            <el-table-column
              v-if="!isMobile"
              prop="registered"
              label="已注册"
              width="100"
            >
              <template #default="{ row }">
                <el-tag
                  :type="row.registered ? 'success' : 'info'"
                  size="small"
                >
                  {{ row.registered ? '是' : '否' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="推理认证" :min-width="isMobile ? 88 : 110">
              <template #default="{ row }">
                <el-button
                  size="small"
                  :disabled="!row.registered"
                  :loading="probingRole === row.role"
                  @click="probeAgent(row.role)"
                >
                  验证
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </el-card>

        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>可观测性与运维 SLO（24 小时）</span>
              <div class="observability-actions">
                <el-button size="small" @click="exportObservability"
                  >导出 JSON</el-button
                >
                <el-button size="small" @click="loadObservability"
                  >刷新</el-button
                >
              </div>
            </div>
          </template>
          <el-row :gutter="12">
            <el-col :span="isMobile ? 12 : 6">
              <el-statistic
                title="Agent 成功率"
                :value="observability?.invocations.successRate ?? 100"
                suffix="%"
              />
            </el-col>
            <el-col :span="isMobile ? 12 : 6">
              <el-statistic
                title="预估费用"
                :value="observability?.invocations.estimatedCostUsd ?? 0"
                :precision="4"
                prefix="$"
              />
            </el-col>
            <el-col :span="isMobile ? 12 : 6">
              <el-statistic
                title="故障 taskId 可追踪"
                :value="observability?.faultTraceability.percentage ?? 100"
                suffix="%"
              />
            </el-col>
            <el-col :span="isMobile ? 12 : 6">
              <el-statistic title="活动告警" :value="activeAlerts.length" />
            </el-col>
          </el-row>
          <el-descriptions
            :column="isMobile ? 1 : 4"
            border
            size="small"
            style="margin-top: 16px"
          >
            <el-descriptions-item label="最大队列等待">
              {{ observability?.queue.maximumWaitMs ?? 0 }} ms
            </el-descriptions-item>
            <el-descriptions-item label="恢复成功/失败">
              {{ observability?.recovery.successful ?? 0 }}/{{
                observability?.recovery.failed ?? 0
              }}
            </el-descriptions-item>
            <el-descriptions-item label="预算阻断">
              {{ observability?.budgets.blocked ?? 0 }}
            </el-descriptions-item>
            <el-descriptions-item label="Containment 失败">
              {{ observability?.containment.failures ?? 0 }}
            </el-descriptions-item>
          </el-descriptions>

          <el-table
            v-if="activeAlerts.length > 0"
            class="responsive-table"
            :data="activeAlerts"
            size="small"
            border
            style="margin-top: 16px"
          >
            <el-table-column prop="severity" label="级别" width="90">
              <template #default="{ row }">
                <el-tag
                  :type="row.severity === 'critical' ? 'danger' : 'warning'"
                  size="small"
                >
                  {{ row.severity }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="alert_type" label="告警" min-width="210" />
            <el-table-column prop="task_id" label="Task" width="90">
              <template #default="{ row }">{{ row.task_id ?? '-' }}</template>
            </el-table-column>
            <el-table-column
              v-if="!isMobile"
              prop="last_triggered_at"
              label="最近触发"
              min-width="180"
            />
          </el-table>

          <div v-if="sloConfig" class="slo-settings">
            <label>
              <span>告警窗口（分钟）</span>
              <el-input-number
                v-model="sloConfig.windowMinutes"
                :min="1"
                :max="5"
              />
            </label>
            <label>
              <span>评估间隔（ms）</span>
              <el-input-number
                v-model="sloConfig.evaluationIntervalMs"
                :min="1000"
                :max="60000"
              />
            </label>
            <label>
              <span>连续调用失败</span>
              <el-input-number
                v-model="sloConfig.consecutiveFailures"
                :min="1"
                :max="100"
              />
            </label>
            <label>
              <span>队列等待（ms）</span>
              <el-input-number
                v-model="sloConfig.queueWaitMs"
                :min="1000"
                :max="86400000"
              />
            </label>
            <label>
              <span>恢复失败</span>
              <el-input-number
                v-model="sloConfig.recoveryFailures"
                :min="1"
                :max="100"
              />
            </label>
            <label>
              <span>预算阻断</span>
              <el-input-number
                v-model="sloConfig.budgetBlocks"
                :min="1"
                :max="100"
              />
            </label>
            <label>
              <span>Containment 失败</span>
              <el-input-number
                v-model="sloConfig.containmentFailures"
                :min="1"
                :max="100"
              />
            </label>
            <el-button
              type="primary"
              size="small"
              :loading="savingSlo"
              @click="saveSloConfig"
            >
              保存 SLO
            </el-button>
          </div>
        </el-card>

        <DeploymentCapabilityPanel style="margin-top: 16px" />

        <GovernancePolicyPanel style="margin-top: 16px" />

        <!-- 系统统计 -->
        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>系统统计</span>
              <el-button size="small" @click="loadStats">刷新</el-button>
            </div>
          </template>
          <el-row :gutter="12">
            <el-col :span="isMobile ? 12 : 6">
              <el-statistic title="总任务数" :value="stats?.total ?? 0" />
            </el-col>
            <el-col :span="isMobile ? 12 : 6">
              <el-statistic title="24h 活跃" :value="stats?.active24h ?? 0" />
            </el-col>
            <el-col :span="isMobile ? 24 : 12">
              <div v-if="stats?.byStatus" class="status-breakdown">
                <el-tag
                  v-for="(count, status) in stats.byStatus"
                  :key="status"
                  size="small"
                  style="margin: 2px"
                >
                  {{ status }}: {{ count }}
                </el-tag>
              </div>
            </el-col>
          </el-row>
        </el-card>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useApi } from '../composables/useApi'
import DeploymentCapabilityPanel from '../components/DeploymentCapabilityPanel.vue'
import GovernancePackCatalogPanel from '../components/GovernancePackCatalogPanel.vue'
import GovernancePolicyPanel from '../components/GovernancePolicyPanel.vue'
import HarnessCatalogPanel from '../components/HarnessCatalogPanel.vue'
import type {
  HarnessRole,
  ProviderInventory,
  ProviderSelectOption
} from '../types/provider.js'
import {
  findProviderManifest,
  getConfiguredProviderIssue,
  getProviderSelectOptions
} from '../types/provider.js'

interface CheckResult {
  key: string
  label: string
  ok: boolean
  value?: string | number | boolean
  message?: string
}

interface ProjectStatus {
  project_id: string
  display_name?: string
  github_repo?: string
  default_branch?: string
}

interface SettingsStatus {
  managerRoot: string
  aiFactoryRoot: string
  backendUrl: string
  ok: boolean
  checks: CheckResult[]
  projects: ProjectStatus[]
}

const api = useApi()
const loading = ref(false)
const error = ref<string | null>(null)
const status = ref<SettingsStatus | null>(null)
const agentConfig = ref<AgentConfigEntry[]>([])
const savingAgents = ref(false)
const providerInventory = ref<ProviderInventory | null>(null)
const providerCatalogLoading = ref(false)
const providerCatalogError = ref<string | null>(null)
const savingContentLimits = ref(false)
const savingIterations = ref(false)
const iterationError = ref<string | null>(null)
const probingRole = ref<string | null>(null)
const isMobile = ref(window.innerWidth <= 720)
const agentsHealth = ref<{
  summary: { total: number; available: number; unavailable: number }
  agents: Array<{
    role: string
    name: string
    provider: string
    enabled: boolean
    available: boolean
    responseTime?: number
    registered: boolean
  }>
} | null>(null)
const stats = ref<{
  total: number
  active24h: number
  byStatus: Record<string, number>
  tasksWithTokenUsage: number
} | null>(null)
interface ObservabilityMetrics {
  invocations: { successRate: number; estimatedCostUsd: number }
  queue: { maximumWaitMs: number }
  recovery: { successful: number; failed: number }
  budgets: { blocked: number }
  containment: { failures: number }
  faultTraceability: { percentage: number }
}
interface SloConfig {
  windowMinutes: number
  evaluationIntervalMs: number
  consecutiveFailures: number
  queueWaitMs: number
  recoveryFailures: number
  budgetBlocks: number
  containmentFailures: number
}
const observability = ref<ObservabilityMetrics | null>(null)
const activeAlerts = ref<Array<Record<string, unknown>>>([])
const sloConfig = ref<SloConfig | null>(null)
const savingSlo = ref(false)

const frontendUrl = window.location.origin

type ConfigurableRole = 'A' | 'B' | 'C'
type TaskFieldLimitKey =
  | 'requirementChars'
  | 'descriptionChars'
  | 'feedbackChars'
  | 'chatMessageChars'
  | 'reviewDecisionCommentChars'
  | 'commitMessageChars'

interface ContentLimitConfig {
  taskFields: Record<TaskFieldLimitKey, number>
  agents: Record<ConfigurableRole, { inputChars: number; outputChars: number }>
}

interface IterationConfig {
  maxPlanIterations: number
  maxExecutionIterations: number
}

const contentLimits = ref<ContentLimitConfig | null>(null)
const iterationConfig = ref<IterationConfig | null>(null)
const agentLimitRows = computed(() =>
  contentLimits.value
    ? (['A', 'B', 'C'] as const).map((role) => ({
        role,
        limits: contentLimits.value!.agents[role]
      }))
    : []
)
const taskFieldRows: Array<{ key: TaskFieldLimitKey; label: string }> = [
  { key: 'requirementChars', label: '任务需求' },
  { key: 'descriptionChars', label: '任务描述' },
  { key: 'feedbackChars', label: '批准反馈与执行指导' },
  { key: 'chatMessageChars', label: '任务对话消息' },
  { key: 'reviewDecisionCommentChars', label: '审查裁决备注' },
  { key: 'commitMessageChars', label: 'Commit message' }
]

interface AgentConfigEntry {
  role: HarnessRole
  name: string
  provider: string
  cliPath: string
  model?: string
  reasoningEffort?: string
  serviceTier?: string
  enabled: boolean
}

const hasAgentProviderErrors = computed(
  () =>
    !providerInventory.value ||
    agentConfig.value.some((agent) => providerIssue(agent) !== null)
)

function providerOptions(agent: AgentConfigEntry): ProviderSelectOption[] {
  return getProviderSelectOptions(
    providerInventory.value,
    agent.role,
    agent.provider
  )
}

function providerIssue(agent: AgentConfigEntry): string | null {
  return getConfiguredProviderIssue(
    providerInventory.value,
    agent.role,
    agent.provider
  )
}

function supportsConfiguration(
  agent: AgentConfigEntry,
  capability: 'model' | 'reasoningEffort' | 'serviceTier'
): boolean {
  return (
    findProviderManifest(providerInventory.value, agent.provider)?.capabilities
      .configuration[capability] === true
  )
}

function handleProviderChange(agent: AgentConfigEntry): void {
  const manifest = findProviderManifest(providerInventory.value, agent.provider)
  if (!manifest) return
  agent.cliPath = manifest.defaultExecutable
  if (!manifest.capabilities.configuration.model) delete agent.model
  if (!manifest.capabilities.configuration.reasoningEffort)
    delete agent.reasoningEffort
  if (!manifest.capabilities.configuration.serviceTier) delete agent.serviceTier
}

function getAgentBadgeClass(role: string): string {
  switch (role) {
    case 'A':
      return 'agent-A'
    case 'B':
      return 'agent-B'
    case 'C':
      return 'agent-C'
    default:
      return ''
  }
}

function updateViewport(): void {
  isMobile.value = window.innerWidth <= 720
}

async function loadStatus() {
  loading.value = true
  error.value = null
  try {
    const res = await api.getSettingsStatus()
    if (res.success) {
      status.value = res.data as SettingsStatus
    } else {
      error.value = res.error || 'Failed to load settings status'
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

async function loadAgentConfig() {
  try {
    const res = await api.getAgentConfig()
    if (res.success && Array.isArray(res.data)) {
      agentConfig.value = res.data as AgentConfigEntry[]
    }
  } catch (err) {
    console.error('Failed to load agent config:', err)
  }
}

async function loadProviderCapabilities() {
  providerCatalogLoading.value = true
  providerCatalogError.value = null
  try {
    const res = await api.getProviderCapabilities()
    if (res.success && res.data) {
      providerInventory.value = res.data
    } else {
      providerCatalogError.value = res.error || 'Provider 契约目录加载失败'
    }
  } catch (err) {
    providerCatalogError.value =
      err instanceof Error ? err.message : 'Provider 契约目录加载失败'
  } finally {
    providerCatalogLoading.value = false
  }
}

async function loadContentLimits() {
  try {
    const res = await api.getContentLimits()
    if (res.success && res.data)
      contentLimits.value = res.data as ContentLimitConfig
  } catch (err) {
    console.error('Failed to load content limits:', err)
  }
}

async function loadIterationConfig() {
  iterationError.value = null
  try {
    const res = await api.getIterationConfig()
    if (res.success && res.data) {
      iterationConfig.value = res.data as IterationConfig
    } else {
      iterationError.value = res.error || '全局任务迭代次数加载失败'
    }
  } catch (err) {
    iterationError.value =
      err instanceof Error ? err.message : '全局任务迭代次数加载失败'
  }
}

async function loadAgentsHealth() {
  try {
    const res = await api.getAgentsHealth()
    if (res.success) {
      agentsHealth.value = res.data as typeof agentsHealth.value
    }
  } catch (err) {
    console.error('Failed to load agents health:', err)
  }
}

async function loadStats() {
  try {
    const res = await api.getStats()
    if (res.success) {
      stats.value = res.data as typeof stats.value
    }
  } catch (err) {
    console.error('Failed to load stats:', err)
  }
}

async function loadObservability() {
  try {
    const [metrics, alerts, slo] = await Promise.all([
      api.getObservabilityMetrics(1440),
      api.getObservabilityAlerts(),
      api.getSloConfig()
    ])
    if (metrics.success)
      observability.value = metrics.data as ObservabilityMetrics
    if (alerts.success && Array.isArray(alerts.data)) {
      activeAlerts.value = alerts.data as Array<Record<string, unknown>>
    }
    if (slo.success) sloConfig.value = slo.data as SloConfig
  } catch (err) {
    console.error('Failed to load observability:', err)
  }
}

async function saveSloConfig() {
  if (!sloConfig.value) return
  savingSlo.value = true
  try {
    const res = await api.updateSloConfig(sloConfig.value)
    if (res.success && res.data) {
      sloConfig.value = res.data as SloConfig
      ElMessage.success('SLO 配置已保存')
    } else {
      ElMessage.error(res.error || 'SLO 配置保存失败')
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : 'SLO 配置保存失败')
  } finally {
    savingSlo.value = false
  }
}

async function exportObservability() {
  try {
    const blob = await api.downloadObservability(1440)
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `observability-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    anchor.click()
    URL.revokeObjectURL(url)
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '可观测性导出失败')
  }
}

async function probeAgent(role: string) {
  probingRole.value = role
  try {
    const res = await api.probeAgent(role)
    if (res.success) {
      ElMessage.success(`${role} 推理与认证正常`)
    } else {
      ElMessage.error(res.error || `${role} 推理探测失败`)
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : `${role} 推理探测失败`)
  } finally {
    probingRole.value = null
  }
}

async function saveAgentConfig() {
  if (hasAgentProviderErrors.value) {
    ElMessage.error('Provider 契约目录未就绪或配置不满足角色契约，不能保存')
    return
  }
  savingAgents.value = true
  try {
    const res = await api.updateAgentConfig(agentConfig.value)
    if (res.success) {
      ElMessage.success('Agent 配置已保存')
    } else {
      ElMessage.error(res.error || '保存失败')
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    savingAgents.value = false
  }
}

async function saveContentLimits() {
  if (!contentLimits.value) return
  savingContentLimits.value = true
  try {
    const res = await api.updateContentLimits(contentLimits.value)
    if (res.success && res.data) {
      contentLimits.value = res.data as ContentLimitConfig
      ElMessage.success('内容限制已保存')
    } else {
      ElMessage.error(res.error || '保存失败')
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    savingContentLimits.value = false
  }
}

async function saveIterationConfig() {
  if (!iterationConfig.value) return
  savingIterations.value = true
  try {
    const res = await api.updateIterationConfig(iterationConfig.value)
    if (res.success && res.data) {
      iterationConfig.value = res.data as IterationConfig
      ElMessage.success('全局任务迭代次数已保存')
    } else {
      ElMessage.error(res.error || '保存失败')
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    savingIterations.value = false
  }
}

onMounted(() => {
  window.addEventListener('resize', updateViewport)
  loadStatus()
  loadProviderCapabilities()
  loadAgentConfig()
  loadContentLimits()
  loadIterationConfig()
  loadAgentsHealth()
  loadStats()
  loadObservability()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateViewport)
})
</script>

<style scoped>
.settings-view {
  padding: 20px;
  min-width: 0;
}

.page-header {
  margin-bottom: 20px;
}

.page-header h1 {
  margin: 0;
  font-size: 20px;
  color: #303133;
}

.box-card {
  margin-bottom: 16px;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-weight: 500;
}

.agent-config-item {
  margin-bottom: 12px;
}

.agent-config-item:last-child {
  margin-bottom: 0;
}

.provider-contract-error {
  margin-top: 8px;
}

:deep(.provider-option-unavailable) {
  color: var(--el-color-danger) !important;
}

.agent-badge {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  color: #fff;
  display: inline-block;
}

.agent-A {
  background: #7c3aed;
}
.agent-B {
  background: #ec4899;
}
.agent-C {
  background: #3b82f6;
}

.status-breakdown {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-height: 64px;
}

.observability-actions {
  display: flex;
  gap: 8px;
}

.slo-settings {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  align-items: end;
  gap: 12px;
  margin-top: 16px;
}

.slo-settings label {
  display: grid;
  gap: 6px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.slo-settings :deep(.el-input-number) {
  width: 100%;
}

.limit-tabs {
  min-width: 0;
}

.limit-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(240px, 1fr));
  gap: 12px 20px;
}

.limit-field {
  display: grid;
  grid-template-columns: minmax(120px, 1fr) minmax(140px, 180px);
  align-items: center;
  gap: 12px;
  color: #606266;
  font-size: 13px;
}

.limit-input {
  width: 100%;
}

.iteration-settings {
  display: grid;
  gap: 14px;
}

.iteration-field {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) 180px;
  align-items: center;
  gap: 20px;
  color: var(--el-text-color-primary);
}

.iteration-field span {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.iteration-field small {
  color: var(--el-text-color-secondary);
  font-weight: 400;
  line-height: 1.5;
}

.iteration-field :deep(.el-input-number) {
  width: 100%;
}

@media (max-width: 720px) {
  .settings-view {
    padding: 12px;
  }

  .page-header {
    margin-bottom: 12px;
  }

  .box-card :deep(.el-card__header),
  .box-card :deep(.el-card__body) {
    padding: 12px;
  }

  .box-card :deep(.el-descriptions__label) {
    width: 82px;
    word-break: break-word;
  }

  .box-card :deep(.el-descriptions__content) {
    min-width: 0;
    word-break: break-all;
  }

  .responsive-table {
    width: 100%;
  }

  .status-breakdown {
    min-height: 40px;
    margin-top: 8px;
  }

  .slo-settings {
    grid-template-columns: 1fr;
  }

  .limit-grid {
    grid-template-columns: 1fr;
  }

  .limit-field {
    grid-template-columns: 1fr;
    gap: 6px;
  }

  .iteration-field {
    grid-template-columns: 1fr;
    gap: 8px;
  }
}
</style>
