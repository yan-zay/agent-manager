<template>
  <el-card class="box-card" shadow="never">
    <template #header>
      <div class="governance-header">
        <div>
          <strong>风险策略与任务模板</strong>
          <small v-if="stored">策略 v{{ stored.version }} · {{ shortHash(stored.policySha256) }}</small>
        </div>
        <el-button type="primary" size="small" :loading="saving" :disabled="!policy" @click="savePolicy">
          保存新版本
        </el-button>
      </div>
    </template>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="每次直接执行都会保存策略版本、输入哈希和解释，并在写 run 准入前再次计算；高风险强制人工批准。"
    />

    <div v-if="policy" class="policy-grid">
      <label><span>最大变更文件数</span><el-input-number v-model="policy.maxDirectChangedFiles" :min="0" :max="1000000" /></label>
      <label><span>最大变更 MiB</span><el-input-number v-model="maxChangedMiB" :min="0" :max="10240" /></label>
      <label><span>最少验证命令</span><el-input-number v-model="policy.minVerificationCommands" :min="0" :max="100" /></label>
      <label><span>最大预估费用 USD</span><el-input-number v-model="policy.maxEstimatedCostUsd" :min="0" :max="100000" /></label>
      <label><span>最长运行分钟</span><el-input-number v-model="maxWallClockMinutes" :min="1" :max="10080" /></label>
      <label><span>最大 artifact MiB</span><el-input-number v-model="maxArtifactMiB" :min="1" :max="102400" /></label>
      <label class="policy-switch"><el-switch v-model="policy.requireScopedPaths" /><span>直接执行必须声明路径作用域</span></label>
      <label class="policy-switch"><el-switch v-model="policy.disallowVerificationWaiver" /><span>存在验证豁免时禁止直接执行</span></label>
      <label class="wide"><span>受保护路径（每行一个 glob）</span><el-input v-model="protectedPathsText" type="textarea" :rows="4" /></label>
      <label class="wide"><span>仓库允许规则（可空；每行一个 glob）</span><el-input v-model="repositoryAllowText" type="textarea" :rows="2" /></label>
      <label class="wide"><span>仓库禁止规则（每行一个 glob）</span><el-input v-model="repositoryDenyText" type="textarea" :rows="2" /></label>
    </div>

    <el-divider content-position="left">安全模板</el-divider>
    <el-row :gutter="12" class="template-metrics">
      <el-col :span="8"><el-statistic title="启用模板" :value="templates.filter(item => item.enabled).length" /></el-col>
      <el-col :span="8"><el-statistic title="模板样本" :value="metrics?.templatedSamples || 0" /></el-col>
      <el-col :span="8">
        <el-statistic
          title="创建耗时下降"
          :value="metrics?.reductionRate == null ? 0 : metrics.reductionRate * 100"
          :precision="1"
          suffix="%"
        />
      </el-col>
    </el-row>
    <p v-if="metrics?.reductionRate == null" class="metric-note">需要模板与手工创建两组真实样本后才能量化下降比例。</p>
    <el-table :data="templates" size="small" border>
      <el-table-column prop="name" label="模板" min-width="150" />
      <el-table-column prop="version" label="版本" width="72" />
      <el-table-column prop="description" label="说明" min-width="260" show-overflow-tooltip />
      <el-table-column label="来源" width="90">
        <template #default="{ row }"><el-tag size="small" :type="row.builtIn ? 'info' : 'success'">{{ row.builtIn ? '内置' : '自定义' }}</el-tag></template>
      </el-table-column>
    </el-table>

    <details class="template-create">
      <summary>新增安全模板</summary>
      <div class="template-form">
        <el-input v-model="templateDraft.name" placeholder="模板名称" />
        <el-input v-model="templateDraft.description" placeholder="模板说明" />
        <el-input v-model="templateDraft.requirement" type="textarea" :rows="3" placeholder="需求模板（必填）" />
        <el-input v-model="templateDraft.allow" type="textarea" :rows="2" placeholder="允许路径，每行一个 glob" />
        <el-input v-model="templateDraft.deny" type="textarea" :rows="2" placeholder="禁止路径，每行一个 glob" />
        <div class="template-scale">
          <span>预计文件</span><el-input-number v-model="templateDraft.expectedFiles" :min="0" :max="1000000" />
          <span>预计 KiB</span><el-input-number v-model="templateDraft.expectedKiB" :min="0" :max="10737418240" />
        </div>
        <el-button type="primary" :loading="creatingTemplate" @click="createTemplate">创建模板</el-button>
      </div>
    </details>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useApi } from '../composables/useApi.js'

interface RiskPolicy {
  repositoryAllow: string[]
  repositoryDeny: string[]
  protectedPaths: string[]
  maxDirectChangedFiles: number
  maxDirectChangedBytes: number
  minVerificationCommands: number
  disallowVerificationWaiver: boolean
  requireScopedPaths: boolean
  maxEstimatedCostUsd: number
  maxWallClockMs: number
  maxArtifactBytes: number
}

interface StoredPolicy { version: number; policySha256: string; policy: RiskPolicy }
interface Template { id: string; name: string; description?: string; version: number; enabled: boolean; builtIn: boolean }
interface TemplateMetrics { templatedSamples: number; manualSamples: number; reductionRate: number | null }

const api = useApi()
const stored = ref<StoredPolicy | null>(null)
const policy = ref<RiskPolicy | null>(null)
const templates = ref<Template[]>([])
const metrics = ref<TemplateMetrics | null>(null)
const saving = ref(false)
const creatingTemplate = ref(false)
const templateDraft = ref({ name: '', description: '', requirement: '', allow: '', deny: '', expectedFiles: 10, expectedKiB: 256 })

const protectedPathsText = computed({ get: () => policy.value?.protectedPaths.join('\n') || '', set: value => { if (policy.value) policy.value.protectedPaths = lines(value) } })
const repositoryAllowText = computed({ get: () => policy.value?.repositoryAllow.join('\n') || '', set: value => { if (policy.value) policy.value.repositoryAllow = lines(value) } })
const repositoryDenyText = computed({ get: () => policy.value?.repositoryDeny.join('\n') || '', set: value => { if (policy.value) policy.value.repositoryDeny = lines(value) } })
const maxChangedMiB = computed({ get: () => (policy.value?.maxDirectChangedBytes || 0) / 1024 ** 2, set: value => { if (policy.value) policy.value.maxDirectChangedBytes = Math.round(value * 1024 ** 2) } })
const maxWallClockMinutes = computed({ get: () => (policy.value?.maxWallClockMs || 0) / 60000, set: value => { if (policy.value) policy.value.maxWallClockMs = Math.round(value * 60000) } })
const maxArtifactMiB = computed({ get: () => (policy.value?.maxArtifactBytes || 0) / 1024 ** 2, set: value => { if (policy.value) policy.value.maxArtifactBytes = Math.round(value * 1024 ** 2) } })

function lines(value: string): string[] { return [...new Set(value.split(/\r?\n/).map(item => item.trim()).filter(Boolean))] }
function shortHash(value: string): string { return value ? `${value.slice(0, 12)}…` : '-' }

async function load() {
  const [policyResponse, templatesResponse, metricsResponse] = await Promise.all([
    api.getRiskPolicy(), api.getTaskTemplates(), api.getTaskTemplateMetrics()
  ])
  if (policyResponse.success && policyResponse.data) {
    const next = policyResponse.data as StoredPolicy
    const editablePolicy = structuredClone(next.policy)
    stored.value = next
    policy.value = editablePolicy
  }
  if (templatesResponse.success && Array.isArray(templatesResponse.data)) templates.value = templatesResponse.data as Template[]
  if (metricsResponse.success && metricsResponse.data) metrics.value = metricsResponse.data as TemplateMetrics
}

async function savePolicy() {
  if (!policy.value) return
  saving.value = true
  try {
    const response = await api.updateRiskPolicy(policy.value)
    if (!response.success || !response.data) throw new Error(response.error || '风险策略保存失败')
    const next = response.data as StoredPolicy
    const editablePolicy = structuredClone(next.policy)
    stored.value = next
    policy.value = editablePolicy
    ElMessage.success(`风险策略 v${stored.value.version} 已生效`)
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '风险策略保存失败') }
  finally { saving.value = false }
}

async function createTemplate() {
  if (!templateDraft.value.name.trim() || !templateDraft.value.requirement.trim()) {
    ElMessage.warning('模板名称和需求不能为空')
    return
  }
  creatingTemplate.value = true
  try {
    const response = await api.createTaskTemplate({
      name: templateDraft.value.name.trim(),
      description: templateDraft.value.description.trim() || undefined,
      template: {
        requirement: templateDraft.value.requirement.trim(),
        pathPolicy: { allow: lines(templateDraft.value.allow), deny: lines(templateDraft.value.deny) },
        riskContext: {
          expectedPaths: lines(templateDraft.value.allow),
          expectedChangedFiles: templateDraft.value.expectedFiles,
          expectedChangedBytes: templateDraft.value.expectedKiB * 1024
        },
        workspaceMode: 'strict_branch'
      }
    })
    if (!response.success) throw new Error(response.error || '模板创建失败')
    templateDraft.value = { name: '', description: '', requirement: '', allow: '', deny: '', expectedFiles: 10, expectedKiB: 256 }
    await load()
    ElMessage.success('安全模板已创建；无人值守授权仍需在每个任务中单独确认')
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '模板创建失败') }
  finally { creatingTemplate.value = false }
}

onMounted(() => { void load() })
</script>

<style scoped>
.governance-header, .governance-header > div { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.governance-header > div { align-items: flex-start; flex-direction: column; gap: 2px; }
.governance-header small, .metric-note { color: var(--el-text-color-secondary); font-size: 11px; }
.policy-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 16px; }
.policy-grid label { display: grid; gap: 6px; color: var(--el-text-color-secondary); font-size: 12px; }
.policy-grid :deep(.el-input-number) { width: 100%; }
.policy-grid .wide { grid-column: 1 / -1; }
.policy-switch { grid-template-columns: auto 1fr !important; align-items: center; }
.template-metrics { margin-bottom: 12px; }
.metric-note { margin: -4px 0 12px; }
.template-create { margin-top: 14px; }
.template-create summary { cursor: pointer; font-weight: 600; }
.template-form { display: grid; gap: 10px; margin-top: 12px; }
.template-scale { display: flex; align-items: center; gap: 8px; }
@media (max-width: 720px) { .policy-grid { grid-template-columns: 1fr; } .policy-grid .wide { grid-column: auto; } }
</style>
