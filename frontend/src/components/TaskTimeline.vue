<template>
  <div v-if="messages.length > 0" class="task-timeline">
    <div class="timeline-header">
      <span>任务时间线</span>
      <el-button size="small" text @click="expanded = !expanded">
        {{ expanded ? '收起' : '展开' }}
      </el-button>
    </div>
    <el-collapse-transition>
      <div v-show="expanded" class="timeline-content">
        <div
          v-for="(msg, idx) in timelineMessages"
          :key="msg.id"
          class="timeline-item"
          :class="`type-${msg.type}`"
        >
          <div class="timeline-dot" :class="`dot-${msg.role}`" />
          <div class="timeline-line" v-if="idx < timelineMessages.length - 1" />
          <div class="timeline-body">
            <div class="timeline-meta">
              <span class="timeline-role">{{ getRoleLabel(msg.role) }}</span>
              <span class="timeline-time">{{ formatTime(msg.timestamp) }}</span>
            </div>
            <div class="timeline-text">{{ getTimelineText(msg) }}</div>
          </div>
        </div>
      </div>
    </el-collapse-transition>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { formatTime } from '../utils/format.js'

interface TimelineMessage {
  id: string
  role: string
  type: string
  content: string
  timestamp: string | Date
}

const props = defineProps<{
  messages: TimelineMessage[]
}>()

const expanded = ref(false)

const timelineMessages = computed(() => {
  // 只显示关键事件，不显示所有消息
  return props.messages
    .filter(
      msg => ['plan', 'review', 'decision', 'action'].includes(msg.type) && msg.role !== 'system'
    )
    .slice(-20) // 最近 20 条
})

function getRoleLabel(role: string): string {
  switch (role) {
    case 'A':
      return 'Agent A'
    case 'B':
      return 'Agent B'
    case 'C':
      return 'Agent C'
    case 'human':
      return '人工'
    default:
      return role
  }
}

function getTimelineText(msg: TimelineMessage): string {
  const content = msg.content
  if (content.length > 100) {
    return content.substring(0, 100) + '...'
  }
  return content
}
</script>

<style scoped>
.task-timeline {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  margin: 12px 0;
  overflow: hidden;
}

.timeline-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  font-weight: 500;
  font-size: 14px;
}

.timeline-content {
  padding: 12px 12px 12px 24px;
  position: relative;
}

.timeline-item {
  position: relative;
  padding-left: 20px;
  padding-bottom: 16px;
}

.timeline-item:last-child {
  padding-bottom: 0;
}

.timeline-dot {
  position: absolute;
  left: -6px;
  top: 4px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid var(--el-color-primary);
  background: #fff;
  z-index: 1;
}

.dot-A {
  border-color: #7c3aed;
}
.dot-B {
  border-color: #ec4899;
}
.dot-C {
  border-color: #3b82f6;
}
.dot-human {
  border-color: #f59e0b;
}

.timeline-line {
  position: absolute;
  left: -1px;
  top: 16px;
  bottom: 0;
  width: 2px;
  background: var(--el-border-color-lighter);
}

.timeline-body {
  padding-left: 8px;
}

.timeline-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.timeline-role {
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.timeline-time {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
}

.timeline-text {
  font-size: 13px;
  color: var(--el-text-color-regular);
  line-height: 1.4;
}

.type-plan .timeline-text {
  color: var(--el-color-primary);
}

.type-review .timeline-text {
  color: var(--el-color-warning);
}

.type-decision .timeline-text {
  color: var(--el-color-success);
}
</style>
