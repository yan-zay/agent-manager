<template>
  <el-aside width="280px" class="task-aside">
    <div class="task-list-header">
      <el-button type="primary" @click="$emit('create')" style="width: 100%">
        <el-icon><Plus /></el-icon>
        新建任务
      </el-button>
    </div>
    <div class="task-search">
      <el-input
        v-model="searchQuery"
        placeholder="搜索任务..."
        clearable
        size="small"
        @input="$emit('search', searchQuery)"
      >
        <template #prefix>
          <el-icon><Search /></el-icon>
        </template>
      </el-input>
    </div>
    <el-scrollbar height="calc(100vh - 156px)" v-loading="loading ?? false">
      <div v-if="tasks.length === 0 && !loading" class="empty-state">
        <el-empty description="暂无任务" :image-size="60" />
      </div>
      <div
        v-for="task in tasks"
        :key="task.id"
        class="task-item"
        :class="{ active: selectedTaskId === task.id }"
        @click="$emit('select', task)"
      >
        <div class="task-item-header">
          <span class="task-name">{{ task.name }}</span>
          <el-tag :type="getStatusType(task.status)" size="small">
            {{ getStatusLabel(task.status) }}
          </el-tag>
        </div>
        <div class="task-item-meta">
          <span class="task-id">{{ String(task.id).substring(0, 8) }}</span>
          <span v-if="task.projectPath" class="task-project">{{
            task.projectName || '未命名项目'
          }}</span>
          <span v-if="task.branch" class="task-branch">{{ task.branch }}</span>
        </div>
        <div class="task-item-footer">
          <span class="task-time">{{ formatTime(task.createdAt, 'datetime') }}</span>
        </div>
      </div>
    </el-scrollbar>
    <div v-if="hasMore" class="load-more-wrapper">
      <el-button
        size="small"
        :loading="loading"
        :disabled="loading"
        @click="$emit('loadMore')"
        style="width: 100%"
      >
        加载更多任务
      </el-button>
    </div>
  </el-aside>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Plus, Search } from '@element-plus/icons-vue'
import { formatTime } from '../utils/format.js'
import { getStatusType, getStatusLabel } from '../utils/status.js'
import type { TaskSession } from '../types/task.js'

interface Props {
  tasks: TaskSession[]
  selectedTaskId?: string | number
  loading?: boolean
  hasMore?: boolean
}

defineProps<Props>()

defineEmits<{
  create: []
  select: [task: TaskSession]
  search: [query: string]
  loadMore: []
}>()

const searchQuery = ref('')
</script>

<style scoped>
.task-aside {
  background-color: #fff;
  border-right: 1px solid #e4e7ed;
}

.task-list-header {
  padding: 16px;
  border-bottom: 1px solid #e4e7ed;
}

.task-search {
  padding: 8px 16px;
  border-bottom: 1px solid #e4e7ed;
}

.task-item {
  padding: 12px 16px;
  border-bottom: 1px solid #ebeef5;
  cursor: pointer;
  transition: background-color 0.2s;
}

.task-item:hover {
  background-color: #f5f7fa;
}

.task-item.active {
  background-color: #ecf5ff;
  border-left: 3px solid #409eff;
}

.task-item-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}

.task-name {
  font-weight: 500;
  color: #303133;
  font-size: 14px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-item-meta {
  display: flex;
  gap: 8px;
  font-size: 12px;
  color: #909399;
  min-width: 0;
  overflow: hidden;
}

.task-id {
  font-family: monospace;
  font-size: 11px;
  color: #c0c4cc;
  background: #f5f7fa;
  padding: 1px 4px;
  border-radius: 2px;
}

.task-item-footer {
  display: flex;
  justify-content: flex-end;
  margin-top: 6px;
}

.task-time {
  font-size: 11px;
  color: #c0c4cc;
}

.task-project {
  background: #f0f2f5;
  padding: 1px 6px;
  border-radius: 3px;
}

.task-branch {
  background: #e6f7ff;
  padding: 1px 6px;
  border-radius: 3px;
  color: #1890ff;
}

.load-more-wrapper {
  padding: 8px 16px;
  border-top: 1px solid #ebeef5;
}

.empty-state {
  padding: 40px 16px;
  text-align: center;
}
</style>
