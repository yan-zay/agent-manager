<template>
  <section class="task-dependencies" aria-label="任务依赖">
    <header class="dependency-header">
      <div>
        <h3>任务依赖</h3>
        <p>跨项目上游只作为执行准入门禁；这里没有自动调度器。</p>
      </div>
      <el-button
        circle
        size="small"
        :icon="Refresh"
        :loading="loading"
        title="刷新任务依赖"
        aria-label="刷新任务依赖"
        @click="loadDependencies"
      />
    </header>

    <el-alert
      v-if="loadError"
      class="dependency-alert"
      type="error"
      :closable="false"
      show-icon
      title="无法读取任务依赖，不能判断准入状态"
      :description="loadError"
    />

    <template v-else-if="state">
      <el-alert
        v-if="state.dependencyCount === 0"
        class="dependency-alert"
        type="info"
        :closable="false"
        show-icon
        title="本任务没有声明上游依赖"
        description="任务仍需按正常的方案、授权、验证、审查和人工验收流程运行。"
      />
      <el-alert
        v-else-if="state.ready"
        class="dependency-alert"
        type="success"
        :closable="false"
        show-icon
        :title="`全部 ${state.dependencyCount} 个上游任务已完成`"
        description="依赖门禁已满足，但控制面不会自动启动任务；仍需按正常流程发起方案或执行。"
      />
      <template v-else>
        <el-alert
          v-if="failedBlockers.length"
          class="dependency-alert"
          type="error"
          :closable="false"
          show-icon
          :title="`${failedBlockers.length} 个上游任务失败或已取消`"
          :description="`当前任务被阻断：${formatBlockerIds(failedBlockers)}。请先人工处理上游结果或在授权前调整依赖。`"
        />
        <el-alert
          v-if="waitingBlockers.length"
          class="dependency-alert"
          type="warning"
          :closable="false"
          show-icon
          :title="`等待 ${waitingBlockers.length} 个上游任务完成`"
          :description="`当前任务被阻断：${formatBlockerIds(waitingBlockers)}。上游完成后不会自动启动本任务。`"
        />
      </template>

      <div v-if="state.dependencyCount" class="dependency-summary">
        <span
          >已完成 {{ state.completedCount }} / {{ state.dependencyCount }}</span
        >
        <el-tag :type="state.ready ? 'success' : 'warning'" size="small">
          {{ state.ready ? '准入就绪' : '依赖阻断' }}
        </el-tag>
      </div>

      <ul v-if="state.dependencies.length" class="dependency-list">
        <li v-for="dependency in state.dependencies" :key="dependency.taskId">
          <div class="dependency-main">
            <strong>{{ dependency.name }}</strong>
            <span class="dependency-id">#{{ dependency.taskId }}</span>
            <span
              v-if="dependency.projectName || dependency.projectPath"
              class="dependency-project"
            >
              {{ dependency.projectName || dependency.projectPath }}
            </span>
          </div>
          <el-tag :type="getStatusType(dependency.status)" size="small">
            {{ getStatusLabel(dependency.status) }}
          </el-tag>
        </li>
      </ul>
    </template>

    <div v-else-if="loading" class="dependency-loading">正在读取任务依赖…</div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import { useTaskApi } from '../composables/useTaskApi.js'
import type {
  TaskDependencyReference,
  TaskDependencyState
} from '../types/task.js'
import { getStatusLabel, getStatusType } from '../utils/status.js'

const props = defineProps<{
  /** MySQL BIGINT task ID. Never coerce this value to number. */
  taskId: string
  initialState?: TaskDependencyState
}>()

const { getTaskDependencies } = useTaskApi()
const state = ref<TaskDependencyState | null>(props.initialState || null)
const loading = ref(false)
const loadError = ref('')
let requestSequence = 0

const failedBlockers = computed(() =>
  (state.value?.blockedBy || []).filter(
    (dependency) =>
      dependency.status === 'failed' || dependency.status === 'cancelled'
  )
)
const waitingBlockers = computed(() =>
  (state.value?.blockedBy || []).filter(
    (dependency) =>
      dependency.status !== 'failed' && dependency.status !== 'cancelled'
  )
)

function formatBlockerIds(blockers: TaskDependencyReference[]): string {
  return blockers
    .map((blocker) => `#${blocker.taskId}（${getStatusLabel(blocker.status)}）`)
    .join('、')
}

async function loadDependencies() {
  const sequence = ++requestSequence
  loading.value = true
  loadError.value = ''
  try {
    const nextState = await getTaskDependencies(props.taskId)
    if (sequence === requestSequence) state.value = nextState
  } catch (error) {
    if (sequence === requestSequence) {
      loadError.value =
        error instanceof Error ? error.message : '读取任务依赖失败'
    }
  } finally {
    if (sequence === requestSequence) loading.value = false
  }
}

watch(
  () => props.taskId,
  () => {
    state.value = null
    void loadDependencies()
  }
)

watch(
  () => props.initialState,
  (initialState) => {
    if (initialState?.taskId === props.taskId) state.value = initialState
  }
)

onMounted(() => {
  void loadDependencies()
})
</script>

<style scoped>
.task-dependencies {
  margin-top: 16px;
  padding: 16px;
  border: 1px solid #e4e7ed;
  border-radius: 8px;
  background: #fff;
}

.dependency-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.dependency-header h3,
.dependency-header p {
  margin: 0;
}

.dependency-header p {
  margin-top: 4px;
  color: #909399;
  font-size: 12px;
}

.dependency-alert + .dependency-alert {
  margin-top: 8px;
}

.dependency-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 12px 0 8px;
  color: #606266;
  font-size: 13px;
}

.dependency-list {
  display: grid;
  gap: 8px;
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}

.dependency-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid #ebeef5;
  border-radius: 6px;
}

.dependency-main {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}

.dependency-id {
  color: #606266;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.dependency-project {
  overflow: hidden;
  max-width: 100%;
  color: #909399;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dependency-loading {
  color: #909399;
  font-size: 13px;
}
</style>
