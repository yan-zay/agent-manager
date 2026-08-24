<template>
  <div class="agent-config-panel">
    <div class="config-panel-header">
      <span>任务 Agent 配置</span>
      <div class="config-header-actions">
        <el-button text size="small" @click="expanded = !expanded">
          {{ expanded ? '收起' : '展开' }}
        </el-button>
        <el-button
          v-if="expanded"
          size="small"
          type="primary"
          :loading="saving"
          :disabled="hasProviderContractError"
          @click="saveConfig"
        >
          保存配置
        </el-button>
      </div>
    </div>

    <div v-show="expanded" class="config-items">
      <el-alert
        v-if="providerCatalogError"
        type="error"
        :closable="false"
        show-icon
        title="Provider 契约目录不可用"
        :description="`${providerCatalogError}；已保留现有配置，本次不能切换或保存 Provider。`"
      />
      <div
        v-for="cfg in localConfig"
        :key="cfg.role"
        class="config-item"
      >
        <div class="config-item-header">
          <span class="agent-badge" :class="`agent-${cfg.role}`">
            {{ cfg.role }}
          </span>
          <div class="config-switches">
            <span>继承全局</span>
            <el-switch
              v-model="cfg.inheritGlobal"
              size="small"
              @change="handleInheritanceChange(cfg, $event)"
            />
            <span>启用</span>
            <el-switch v-model="cfg.enabled" size="small" />
          </div>
        </div>

        <div class="config-fields">
          <div class="config-field">
            <label>名称</label>
            <el-input
              v-model="cfg.name"
              :disabled="cfg.inheritGlobal"
              size="small"
              placeholder="Agent 名称"
            />
          </div>
          <div class="config-field">
            <label>Provider</label>
            <el-select
              v-model="cfg.provider"
              :disabled="cfg.inheritGlobal || !providerInventory"
              size="small"
              style="width: 100%"
              @change="handleProviderChange(cfg)"
            >
              <el-option
                v-for="option in providerOptions(cfg)"
                :key="option.providerId"
                :label="option.label"
                :value="option.providerId"
                :disabled="option.disabled"
                :class="{
                  'provider-option-unavailable': option.configuredUnavailable
                }"
              />
            </el-select>
          </div>
          <div class="config-field">
            <label>CLI 路径</label>
            <el-input
              v-model="cfg.cliPath"
              :disabled="cfg.inheritGlobal"
              size="small"
              placeholder="命令行路径（可选）"
            />
          </div>
          <div class="config-field">
            <label>模型</label>
            <el-input
              v-model="cfg.model"
              :disabled="
                cfg.inheritGlobal || !supportsConfiguration(cfg, 'model')
              "
              size="small"
              placeholder="模型名称（可选）"
            />
          </div>
          <div
            v-if="
              supportsConfiguration(cfg, 'reasoningEffort') ||
              cfg.reasoningEffort !== undefined
            "
            class="config-field"
          >
            <label>推理强度</label>
            <el-select
              v-model="cfg.reasoningEffort"
              :disabled="
                cfg.inheritGlobal ||
                !supportsConfiguration(cfg, 'reasoningEffort')
              "
              size="small"
              placeholder="选择推理强度"
              style="width: 100%"
            >
              <el-option label="低（low）" value="low" />
              <el-option label="中（medium）" value="medium" />
              <el-option label="高（high）" value="high" />
              <el-option label="极高（xhigh）" value="xhigh" />
              <el-option label="最大（max）" value="max" />
              <el-option label="Ultra（ultra）" value="ultra" />
            </el-select>
          </div>
          <div
            v-if="
              supportsConfiguration(cfg, 'serviceTier') ||
              cfg.serviceTier !== undefined
            "
            class="config-field"
          >
            <label>速度</label>
            <el-select
              v-model="cfg.serviceTier"
              :disabled="
                cfg.inheritGlobal || !supportsConfiguration(cfg, 'serviceTier')
              "
              size="small"
              placeholder="选择服务等级"
              style="width: 100%"
            >
              <el-option label="标准（default）" value="default" />
              <el-option label="快速（fast）" value="fast" />
              <el-option label="快速兼容别名（priority）" value="priority" />
              <el-option label="弹性（flex）" value="flex" />
            </el-select>
          </div>
        </div>
        <el-alert
          v-if="providerIssue(cfg)"
          class="provider-contract-error"
          type="error"
          :closable="false"
          show-icon
          title="已配置 Provider 当前不可用"
          :description="providerIssue(cfg) || undefined"
        />
      </div>
    </div>

    <div v-if="saved" class="config-saved-hint">
      <el-alert
        type="success"
        :closable="false"
        show-icon
        title="配置已保存，下次执行时将使用新配置"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useTaskApi } from '../composables/useTaskApi.js'
import { useApi } from '../composables/useApi.js'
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

interface AgentConfigEntry {
  role: string
  name: string
  provider: string
  cliPath?: string
  model?: string
  reasoningEffort?: string
  serviceTier?: string
  enabled: boolean
  inheritGlobal?: boolean
}

const props = defineProps<{
  taskId: string
  agentConfig: AgentConfigEntry[]
}>()

const { updateTaskAgentConfig } = useTaskApi()
const api = useApi()
const saving = ref(false)
const saved = ref(false)
const expanded = ref(false)
const providerInventory = ref<ProviderInventory | null>(null)
const providerCatalogError = ref<string | null>(null)

function normalizeConfig(configs: AgentConfigEntry[]): AgentConfigEntry[] {
  return configs.map((config) => ({
    ...config,
    inheritGlobal: config.inheritGlobal !== false
  }))
}

function clearAgentOverrides(config: AgentConfigEntry): void {
  delete config.cliPath
  delete config.model
  delete config.reasoningEffort
  delete config.serviceTier
}

function handleInheritanceChange(
  config: AgentConfigEntry,
  inheritGlobal: boolean | string | number
): void {
  if (inheritGlobal === true) clearAgentOverrides(config)
}

// 本地可编辑副本
const localConfig = reactive<AgentConfigEntry[]>(
  normalizeConfig(JSON.parse(JSON.stringify(props.agentConfig)))
)

const hasProviderContractError = computed(
  () =>
    !providerInventory.value ||
    localConfig.some((config) => providerIssue(config) !== null)
)

function asHarnessRole(role: string): HarnessRole {
  return role as HarnessRole
}

function providerOptions(config: AgentConfigEntry): ProviderSelectOption[] {
  return getProviderSelectOptions(
    providerInventory.value,
    asHarnessRole(config.role),
    config.provider
  )
}

function providerIssue(config: AgentConfigEntry): string | null {
  return getConfiguredProviderIssue(
    providerInventory.value,
    asHarnessRole(config.role),
    config.provider
  )
}

function supportsConfiguration(
  config: AgentConfigEntry,
  capability: 'model' | 'reasoningEffort' | 'serviceTier'
): boolean {
  return (
    findProviderManifest(providerInventory.value, config.provider)?.capabilities
      .configuration[capability] === true
  )
}

function handleProviderChange(config: AgentConfigEntry): void {
  const manifest = findProviderManifest(
    providerInventory.value,
    config.provider
  )
  if (!manifest) return
  config.cliPath = manifest.defaultExecutable
  if (!manifest.capabilities.configuration.model) delete config.model
  if (!manifest.capabilities.configuration.reasoningEffort)
    delete config.reasoningEffort
  if (!manifest.capabilities.configuration.serviceTier)
    delete config.serviceTier
}

async function loadProviderInventory(): Promise<void> {
  providerCatalogError.value = null
  try {
    const response = await api.getProviderCapabilities()
    if (!response.success || !response.data) {
      providerCatalogError.value = response.error || 'Provider 契约目录加载失败'
      return
    }
    providerInventory.value = response.data
  } catch (error) {
    providerCatalogError.value =
      error instanceof Error ? error.message : String(error)
  }
}

// 当外部 agentConfig 变化时同步
watch(
  () => props.agentConfig,
  (newVal) => {
    localConfig.splice(
      0,
      localConfig.length,
      ...normalizeConfig(JSON.parse(JSON.stringify(newVal)))
    )
    saved.value = false
  },
  { deep: true }
)

async function saveConfig() {
  if (hasProviderContractError.value) {
    ElMessage.error('Provider 契约目录未就绪或配置不满足角色契约，不能保存')
    return
  }
  saving.value = true
  saved.value = false
  try {
    const configs = localConfig.map((config) => {
      const payload = { ...config }
      if (payload.inheritGlobal === true) clearAgentOverrides(payload)
      return payload
    })
    await updateTaskAgentConfig(props.taskId, configs)
    saved.value = true
    ElMessage.success('Agent 配置已保存')
  } catch {
    ElMessage.error('保存 Agent 配置失败')
  } finally {
    saving.value = false
  }
}

onMounted(loadProviderInventory)
</script>

<style scoped>
.agent-config-panel {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  margin: 12px 0;
  overflow: hidden;
}

.config-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  font-weight: 500;
  font-size: 14px;
}

.config-items {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.config-header-actions,
.config-switches {
  display: flex;
  align-items: center;
  gap: 8px;
}

.config-switches {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

@media (max-width: 720px) {
  .config-fields {
    grid-template-columns: 1fr;
  }
}

.config-item {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  padding: 10px;
}

.config-item-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.agent-badge {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  color: #fff;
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

.config-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.config-field label {
  display: block;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 2px;
}

.config-saved-hint {
  padding: 0 12px 12px;
}

.provider-contract-error {
  margin-top: 10px;
}

:deep(.provider-option-unavailable) {
  color: var(--el-color-danger) !important;
}
</style>
