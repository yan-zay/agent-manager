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
            <el-descriptions-item label="Frontend">{{ frontendUrl }}</el-descriptions-item>
          </el-descriptions>
        </el-card>

        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>健康检查</span>
            </div>
          </template>
          <el-table class="responsive-table" :data="status?.checks || []" size="small" border>
            <el-table-column prop="label" label="检查项" :min-width="isMobile ? 150 : 200" />
            <el-table-column prop="ok" label="状态" :width="isMobile ? 76 : 100">
              <template #default="{ row }">
                <el-tag :type="row.ok ? 'success' : 'danger'" size="small">
                  {{ row.ok ? 'OK' : 'Fail' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column v-if="!isMobile" prop="value" label="值" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.value === undefined ? '-' : String(row.value) }}
              </template>
            </el-table-column>
            <el-table-column v-if="!isMobile" prop="message" label="消息" show-overflow-tooltip>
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
          <el-table class="responsive-table" :data="status?.projects || []" size="small" border>
            <el-table-column prop="project_id" label="项目" :min-width="isMobile ? 110 : 120" />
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
            <el-table-column prop="default_branch" label="分支" :width="isMobile ? 90 : 120" />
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
                @click="saveAgentConfig"
              >
                保存
              </el-button>
            </div>
          </template>
          <div v-for="agent in agentConfig" :key="agent.role" class="agent-config-item">
            <el-descriptions :column="isMobile ? 1 : 2" border size="small">
              <el-descriptions-item label="角色">{{ agent.role }}</el-descriptions-item>
              <el-descriptions-item label="名称">
                <el-input v-model="agent.name" size="small" />
              </el-descriptions-item>
              <el-descriptions-item label="Provider">
                <el-select v-model="agent.provider" size="small">
                  <el-option label="Claude Code" value="claude-code" />
                  <el-option label="Codex" value="codex" />
                  <el-option label="CodeWhale" value="codewhale" />
                </el-select>
              </el-descriptions-item>
              <el-descriptions-item label="CLI 路径">
                <el-input v-model="agent.cliPath" size="small" />
              </el-descriptions-item>
              <el-descriptions-item label="模型">
                <el-input v-model="agent.model" size="small" placeholder="使用 CLI 默认模型" />
              </el-descriptions-item>
              <el-descriptions-item label="启用">
                <el-switch v-model="agent.enabled" />
              </el-descriptions-item>
            </el-descriptions>
          </div>
        </el-card>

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
                    <span class="agent-badge" :class="getAgentBadgeClass(row.role)">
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
                <label v-for="field in taskFieldRows" :key="field.key" class="limit-field">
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

        <!-- Agent CLI 状态 -->
        <el-card class="box-card" shadow="never" style="margin-top: 16px">
          <template #header>
            <div class="card-header">
              <span>Agent CLI 状态</span>
              <el-tag
                :type="agentsHealth?.summary?.unavailable === 0 ? 'success' : 'warning'"
                size="small"
              >
                {{ agentsHealth?.summary?.available ?? 0 }}/{{ agentsHealth?.summary?.total ?? 0 }}
                CLI 可用
              </el-tag>
            </div>
          </template>
          <el-table class="responsive-table" :data="agentsHealth?.agents || []" size="small" border>
            <el-table-column label="角色" :width="isMobile ? 58 : 80">
              <template #default="{ row }">
                <span class="agent-badge" :class="getAgentBadgeClass(row.role)">
                  {{ row.role }}
                </span>
              </template>
            </el-table-column>
            <el-table-column v-if="!isMobile" prop="name" label="名称" />
            <el-table-column v-if="!isMobile" prop="provider" label="Provider" width="120" />
            <el-table-column label="CLI" :width="isMobile ? 76 : 100">
              <template #default="{ row }">
                <el-tag :type="row.available ? 'success' : 'danger'" size="small">
                  {{ row.available ? '可用' : '不可用' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column v-if="!isMobile" label="响应时间" width="100">
              <template #default="{ row }">
                {{ row.responseTime !== undefined ? `${row.responseTime}ms` : '-' }}
              </template>
            </el-table-column>
            <el-table-column v-if="!isMobile" prop="registered" label="已注册" width="100">
              <template #default="{ row }">
                <el-tag :type="row.registered ? 'success' : 'info'" size="small">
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
const savingContentLimits = ref(false)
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

const contentLimits = ref<ContentLimitConfig | null>(null)
const agentLimitRows = computed(() =>
  contentLimits.value
    ? (['A', 'B', 'C'] as const).map(role => ({
        role,
        limits: contentLimits.value!.agents[role],
      }))
    : []
)
const taskFieldRows: Array<{ key: TaskFieldLimitKey; label: string }> = [
  { key: 'requirementChars', label: '任务需求' },
  { key: 'descriptionChars', label: '任务描述' },
  { key: 'feedbackChars', label: '批准反馈与执行指导' },
  { key: 'chatMessageChars', label: '任务对话消息' },
  { key: 'reviewDecisionCommentChars', label: '审查裁决备注' },
  { key: 'commitMessageChars', label: 'Commit message' },
]

interface AgentConfigEntry {
  role: string
  name: string
  provider: string
  cliPath: string
  model?: string
  enabled: boolean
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

async function loadContentLimits() {
  try {
    const res = await api.getContentLimits()
    if (res.success && res.data) contentLimits.value = res.data as ContentLimitConfig
  } catch (err) {
    console.error('Failed to load content limits:', err)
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

onMounted(() => {
  window.addEventListener('resize', updateViewport)
  loadStatus()
  loadAgentConfig()
  loadContentLimits()
  loadAgentsHealth()
  loadStats()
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

  .limit-grid {
    grid-template-columns: 1fr;
  }

  .limit-field {
    grid-template-columns: 1fr;
    gap: 6px;
  }
}
</style>
