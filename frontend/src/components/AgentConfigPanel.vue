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
          @click="saveConfig"
        >
          保存配置
        </el-button>
      </div>
    </div>

    <div v-show="expanded" class="config-items">
      <div v-for="(cfg, idx) in localConfig" :key="cfg.role" class="config-item">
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
              :disabled="cfg.inheritGlobal"
              size="small"
              style="width: 100%"
            >
              <el-option label="Claude Code" value="claude-code" />
              <el-option label="Codex" value="codex" />
              <el-option label="CodeWhale" value="codewhale" />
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
              :disabled="cfg.inheritGlobal"
              size="small"
              placeholder="模型名称（可选）"
            />
          </div>
          <div v-if="cfg.provider === 'codex'" class="config-field">
            <label>推理强度</label>
            <el-select
              v-model="cfg.reasoningEffort"
              :disabled="cfg.inheritGlobal"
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
          <div v-if="cfg.provider === 'codex'" class="config-field">
            <label>速度</label>
            <el-select
              v-model="cfg.serviceTier"
              :disabled="cfg.inheritGlobal"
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
import { ref, reactive, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useTaskApi } from '../composables/useTaskApi.js'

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
const saving = ref(false)
const saved = ref(false)
const expanded = ref(false)

function normalizeConfig(configs: AgentConfigEntry[]): AgentConfigEntry[] {
  return configs.map(config => ({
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

// 当外部 agentConfig 变化时同步
watch(
  () => props.agentConfig,
  newVal => {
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
  saving.value = true
  saved.value = false
  try {
    const configs = localConfig.map(config => {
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
</style>
