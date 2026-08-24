<template>
  <div class="dependency-selector">
    <el-select
      :model-value="modelValue"
      multiple
      filterable
      clearable
      collapse-tags
      collapse-tags-tooltip
      :max-collapse-tags="3"
      :disabled="disabled"
      placeholder="可选；选择必须先完成人工验收的上游任务"
      style="width: 100%"
      @update:model-value="updateSelection"
    >
      <el-option
        v-for="task in candidates"
        :key="task.id"
        :label="optionLabel(task)"
        :value="task.id"
      >
        <div class="dependency-option">
          <span class="dependency-option-main">
            <strong>{{ task.name }}</strong>
            <span>#{{ task.id }}</span>
          </span>
          <span class="dependency-option-meta">
            {{ task.projectName || task.projectPath || '未绑定项目' }}
            · {{ getStatusLabel(task.status) }}
          </span>
        </div>
      </el-option>
    </el-select>

    <p class="dependency-help">
      只有“已完成”上游满足门禁。依赖与任务在同一事务写入；授权后不可修改，依赖满足也不会自动启动任务。
    </p>
    <el-alert
      v-if="failedSelected.length"
      class="dependency-selection-alert"
      type="error"
      :closable="false"
      show-icon
      :title="`已选择 ${failedSelected.length} 个失败或取消的上游`"
      description="新任务将保持阻断，直到人工调整依赖或上游状态满足门禁。"
    />
    <el-alert
      v-else-if="waitingSelected.length"
      class="dependency-selection-alert"
      type="warning"
      :closable="false"
      show-icon
      :title="`新任务将等待 ${waitingSelected.length} 个未完成的上游`"
      description="等待完成后仍需人工或既有流程发起方案/执行，不存在自动 dispatch。"
    />
    <el-alert
      v-else-if="selectedDependencies.length"
      class="dependency-selection-alert"
      type="success"
      :closable="false"
      show-icon
      title="所选上游均已完成"
      description="创建时仍会由后端在同一事务重新检查引用并持久化依赖。"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { TaskDependencyCandidate } from '../types/task.js'
import { getStatusLabel } from '../utils/status.js'

const props = withDefaults(
  defineProps<{
    /** MySQL BIGINT IDs; callers must never coerce these strings to numbers. */
    modelValue: string[]
    candidates: TaskDependencyCandidate[]
    disabled?: boolean
  }>(),
  { disabled: false }
)

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
}>()

const selectedDependencies = computed(() => {
  const selectedIds = new Set(props.modelValue)
  return props.candidates.filter(task => selectedIds.has(task.id))
})
const failedSelected = computed(() =>
  selectedDependencies.value.filter(task => task.status === 'failed' || task.status === 'cancelled')
)
const waitingSelected = computed(() =>
  selectedDependencies.value.filter(
    task => task.status !== 'completed' && task.status !== 'failed' && task.status !== 'cancelled'
  )
)

function optionLabel(task: TaskDependencyCandidate): string {
  return `${task.name} · #${task.id} · ${getStatusLabel(task.status)}`
}

function updateSelection(value: unknown) {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) return
  emit('update:modelValue', [...value])
}
</script>

<style scoped>
.dependency-help {
  margin: 6px 0 0;
  color: #909399;
  font-size: 12px;
  line-height: 1.5;
}

.dependency-option {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.dependency-option-main,
.dependency-option-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dependency-option-main {
  display: flex;
  min-width: 0;
  gap: 6px;
}

.dependency-option-main span {
  color: #606266;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.dependency-option-meta {
  color: #909399;
  font-size: 12px;
}

.dependency-selection-alert {
  margin-top: 8px;
}
</style>
