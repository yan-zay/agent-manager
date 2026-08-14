<template>
  <el-card class="verification-profile-editor" shadow="never">
    <template #header>
      <div class="editor-header">
        <div>
          <strong>Verification Profile</strong>
          <p>由控制面在每轮 A 返回后独立、串行执行</p>
        </div>
        <el-tag :type="profileExists ? 'success' : 'info'" size="small">
          {{ profileExists ? '自定义配置' : '自动检测' }}
        </el-tag>
      </div>
    </template>

    <el-skeleton v-if="loading" :rows="3" animated />
    <template v-else>
      <el-alert
        v-if="!profileExists"
        type="info"
        :closable="false"
        show-icon
        title="当前未保存项目配置"
        description="系统会自动检测 npm、Cargo、Go、pytest、Maven、Gradle 和 .NET。若没有检测到命令，任务必须提供显式验证豁免，否则无法收敛。"
      />
      <el-alert
        v-else-if="commands.length === 0"
        type="warning"
        :closable="false"
        show-icon
        title="该 Profile 的命令列表为空"
        description="空 Profile 不会静默通过；每个使用该项目的任务都必须提供带理由的显式 waiver。"
      />

      <el-form label-position="top" class="profile-form">
        <el-form-item label="配置名称">
          <el-input v-model="profileName" :disabled="readonly" maxlength="255" />
        </el-form-item>

        <div class="command-heading">
          <strong>验证命令</strong>
          <el-button v-if="!readonly" size="small" @click="addCommand">新增命令</el-button>
        </div>

        <div v-if="commands.length === 0" class="empty-commands">暂无显式命令</div>
        <div v-for="(item, index) in commands" :key="index" class="command-row">
          <el-form-item label="名称">
            <el-input v-model="item.name" :disabled="readonly" placeholder="例如：后端单元测试" />
          </el-form-item>
          <el-form-item label="Executable + argv">
            <el-input
              v-model="item.command"
              :disabled="readonly"
              placeholder="例如：npm test（不支持 shell 管道或重定向）"
            />
          </el-form-item>
          <el-form-item label="超时（毫秒）">
            <el-input-number
              v-model="item.timeout"
              :disabled="readonly"
              :min="1000"
              :max="600000"
              :step="1000"
              controls-position="right"
            />
          </el-form-item>
          <div class="command-actions">
            <el-checkbox v-model="item.required" :disabled="readonly">required gate</el-checkbox>
            <el-button v-if="!readonly" type="danger" text @click="removeCommand(index)">
              删除
            </el-button>
          </div>
        </div>

        <div v-if="!readonly" class="save-actions">
          <el-button type="primary" :loading="saving" @click="saveProfile">保存配置</el-button>
        </div>
        <el-alert
          v-else
          type="warning"
          :closable="false"
          title="任务运行期间配置只读，避免同一轮验证策略漂移"
        />
      </el-form>
    </template>
  </el-card>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useTaskApi } from '../composables/useTaskApi.js'
import type { VerificationCommand } from '../types/task.js'

const props = withDefaults(
  defineProps<{
    projectPath: string
    readonly?: boolean
  }>(),
  { readonly: false }
)

const { getVerificationProfile, saveVerificationProfile } = useTaskApi()
const loading = ref(false)
const saving = ref(false)
const profileExists = ref(false)
const profileName = ref('Default')
const commands = ref<VerificationCommand[]>([])
let loadSequence = 0

function createEmptyCommand(): VerificationCommand {
  return { name: '', command: '', required: true, timeout: 120000 }
}

function addCommand() {
  commands.value.push(createEmptyCommand())
}

function removeCommand(index: number) {
  commands.value.splice(index, 1)
}

async function loadProfile(projectPath: string) {
  const sequence = ++loadSequence
  loading.value = true
  try {
    const profile = await getVerificationProfile(projectPath)
    if (sequence !== loadSequence) return
    profileExists.value = profile !== null
    profileName.value = profile?.name || 'Default'
    commands.value = profile?.commands.map(command => ({ ...command })) || []
  } catch (error) {
    if (sequence === loadSequence) {
      profileExists.value = false
      commands.value = []
      ElMessage.error(error instanceof Error ? error.message : '加载验证配置失败')
    }
  } finally {
    if (sequence === loadSequence) loading.value = false
  }
}

async function saveProfile() {
  if (!profileName.value.trim()) {
    ElMessage.warning('请填写配置名称')
    return
  }
  const invalid = commands.value.find(
    command =>
      !command.name.trim() ||
      !command.command.trim() ||
      !Number.isInteger(command.timeout) ||
      command.timeout < 1000 ||
      command.timeout > 600000
  )
  if (invalid) {
    ElMessage.warning('请完整填写命令名称、命令和 1000–600000ms 超时')
    return
  }

  saving.value = true
  try {
    const profile = await saveVerificationProfile(
      props.projectPath,
      profileName.value.trim(),
      commands.value.map(command => ({
        ...command,
        name: command.name.trim(),
        command: command.command.trim()
      }))
    )
    profileExists.value = true
    profileName.value = profile.name
    commands.value = profile.commands.map(command => ({ ...command }))
    ElMessage.success('Verification Profile 已保存')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存验证配置失败')
  } finally {
    saving.value = false
  }
}

watch(
  () => props.projectPath,
  projectPath => {
    if (projectPath) void loadProfile(projectPath)
  },
  { immediate: true }
)
</script>

<style scoped>
.verification-profile-editor {
  margin-top: 14px;
}

.editor-header,
.command-heading,
.command-actions,
.save-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.editor-header p {
  margin: 4px 0 0;
  color: #909399;
  font-size: 12px;
}

.profile-form {
  margin-top: 14px;
}

.command-heading {
  margin: 12px 0;
}

.command-row {
  display: grid;
  grid-template-columns: minmax(120px, 0.7fr) minmax(220px, 1.5fr) 150px;
  gap: 10px;
  padding: 12px;
  margin-bottom: 10px;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
}

.command-actions {
  grid-column: 1 / -1;
}

.empty-commands {
  padding: 18px;
  text-align: center;
  color: #909399;
  background: #f7f8fa;
  border-radius: 6px;
}

.save-actions {
  justify-content: flex-end;
  margin-top: 12px;
}

@media (max-width: 900px) {
  .command-row {
    grid-template-columns: 1fr;
  }

  .command-actions {
    grid-column: auto;
  }
}
</style>
