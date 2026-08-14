<template>
  <div class="chat-header">
    <div class="chat-header-info">
      <h2>{{ task.name }}</h2>
      <div class="chat-header-tags">
        <el-tag :type="getStatusType(task.status)" size="small">
          {{ getStatusLabel(task.status) }}
        </el-tag>
        <el-tag v-if="task.currentIteration > 0" type="warning" size="small">
          {{ task.currentIteration }} 轮循环
        </el-tag>
        <el-tag v-if="task.isExecuting && task.currentAgent" type="primary" size="small">
          {{ getAgentLabel(task.currentAgent) }} 执行中
        </el-tag>
        <el-tag
          v-if="task.autoExecute"
          type="danger"
          effect="dark"
          size="small"
          title="高风险：跳过方案人工批准并持续执行到待验收、失败或取消"
        >
          无人值守 · 跳过方案审批
        </el-tag>
        <el-tag v-if="task.ultracode" type="warning" size="small">Ultracode</el-tag>
        <el-tag v-if="task.workflow" type="success" size="small">Workflow</el-tag>
        <el-tag v-if="task.workspaceMode === 'worktree'" type="info" size="small">
          Worktree 隔离
        </el-tag>
      </div>
    </div>
    <div class="chat-header-actions">
      <!-- 生成方案，或恢复一次失败的方案运行。 -->
      <el-button
        v-if="task.status === 'planning' || (task.status === 'failed' && !task.finalPlan)"
        type="primary"
        :disabled="!!task.finalPlan || generating"
        @click="$emit('generatePlan')"
      >
        {{ task.status === 'failed' ? '重试方案' : '生成方案' }}
      </el-button>
      <!-- 停止生成：只在 generating 时可用 -->
      <el-button
        type="danger"
        :disabled="!generating && task.status !== 'reviewing'"
        :loading="stopping"
        @click="$emit('stop')"
      >
        {{ task.status === 'reviewing' ? '取消任务' : '停止运行' }}
      </el-button>
      <!-- 所有 plan_ready 任务都保留人工批准兜底；旧无人值守任务可能没有新版风险授权。 -->
      <el-button
        v-if="!task.autoExecute || task.status === 'plan_ready'"
        type="success"
        :disabled="task.status !== 'plan_ready' || !task.finalPlan"
        @click="$emit('approve')"
      >
        {{ task.autoExecute ? '改为人工批准后执行' : '人工确认' }}
      </el-button>
      <!-- 人工批准后开始；无人值守 plan_ready 用于异常恢复；reviewing 用于继续。 -->
      <el-button
        v-if="
          task.status === 'approved' ||
          task.status === 'reviewing' ||
          (task.autoExecute && task.status === 'plan_ready')
        "
        type="primary"
        :disabled="task.status === 'reviewing' && !canResumeReview"
        :title="
          task.status === 'reviewing' && !canResumeReview ? '请先处理当前审查问题' : undefined
        "
        @click="$emit('execute')"
      >
        {{
          task.status === 'reviewing'
            ? '继续执行'
            : task.status === 'plan_ready'
              ? '继续无人值守执行'
              : '开始执行'
        }}
      </el-button>
      <!-- 验收完成：awaiting_acceptance 状态时可用（人工最终确认） -->
      <el-button
        v-if="task.status === 'awaiting_acceptance'"
        type="warning"
        :icon="EditPen"
        @click="$emit('rework')"
      >
        要求修改
      </el-button>
      <el-button
        v-if="task.status === 'awaiting_acceptance'"
        type="success"
        @click="$emit('complete')"
      >
        验收完成
      </el-button>
      <!-- 重试选项：failed 状态时可用 -->
      <template v-if="task.status === 'failed' && task.finalPlan">
        <el-button type="primary" @click="$emit('retry')"> 继续修复 </el-button>
        <el-button type="warning" @click="$emit('rollbackRetry')"> 回滚后重试 </el-button>
        <el-button type="info" @click="$emit('cleanRetry')"> 干净重试 </el-button>
      </template>
      <!-- Commit：严格分支模式有变更时可用 -->
      <el-button
        v-if="task.baseCommit && task.status !== 'planning' && task.status !== 'cancelled'"
        type="primary"
        @click="$emit('commit')"
      >
        提交变更
      </el-button>
      <!-- Rollback：严格分支模式有 baseCommit 时可用 -->
      <el-button
        v-if="task.baseCommit && !['executing', 'reviewing', 'completed'].includes(task.status)"
        type="warning"
        @click="$emit('rollback')"
      >
        回滚代码
      </el-button>
      <!-- 查看 Runs -->
      <el-button @click="$emit('viewRuns')"> 运行记录 </el-button>
      <el-button
        v-if="task.workspaceMode === 'worktree' && task.worktreePath"
        type="warning"
        :disabled="task.isExecuting || ['executing', 'reviewing'].includes(task.status)"
        @click="$emit('cleanupWorktree')"
      >
        清理 Worktree
      </el-button>
      <el-button
        type="danger"
        :disabled="task.isExecuting || task.status === 'reviewing'"
        @click="$emit('delete')"
      >
        删除任务
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { EditPen } from '@element-plus/icons-vue'
import { getStatusType, getStatusLabel, getAgentLabel } from '../utils/status.js'
import type { TaskSession } from '../types/task.js'

interface Props {
  task: TaskSession
  generating?: boolean
  stopping?: boolean
}

const props = defineProps<Props>()

const canResumeReview = computed(() => {
  const latestRunId = props.task.codeReviews
    .map(review => review.runId)
    .filter((runId): runId is string => Boolean(runId))
    .at(-1)
  if (!latestRunId) return false
  const issues = props.task.codeReviews
    .filter(review => review.runId === latestRunId)
    .flatMap(review => review.issues)
    .filter(issue => issue.source !== 'verification')
  return (
    issues.length > 0 &&
    issues.every(issue => issue.decision === 'adopted' || issue.decision === 'rejected')
  )
})

defineEmits<{
  generatePlan: []
  stop: []
  approve: []
  execute: []
  rework: []
  complete: []
  delete: []
  retry: []
  rollbackRetry: []
  cleanRetry: []
  commit: []
  rollback: []
  viewRuns: []
  cleanupWorktree: []
}>()
</script>

<style scoped>
.chat-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  background: #fff;
  border-bottom: 1px solid #e4e7ed;
}

.chat-header-info h2 {
  margin: 0 0 8px 0;
  font-size: 18px;
  color: #303133;
}

.chat-header-tags {
  display: flex;
  gap: 8px;
}

.chat-header-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

@media (max-width: 900px) {
  .chat-header {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }

  .chat-header-actions {
    justify-content: flex-start;
  }
}
</style>
