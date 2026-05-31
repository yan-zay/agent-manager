<template>
  <n-card title="Issue Timeline" size="small">
    <n-timeline v-if="logs.length > 0">
      <n-timeline-item
        v-for="log in logs"
        :key="log.id"
        :type="logType(log.event_type)"
        :title="log.event_type"
        :time="formatTime(log.created_at)"
      >
        <span style="font-size:12px; color:#64748b">
          <template v-if="log.from_state || log.to_state">{{ log.from_state || '?' }} -> {{ log.to_state || '?' }}</template>
          <template v-if="log.actor_name"> by {{ log.actor_name }}</template>
          <template v-if="log.message"> - {{ log.message }}</template>
        </span>
      </n-timeline-item>
    </n-timeline>
    <div v-else class="empty-state" style="padding:20px">
      <p style="font-size:13px">暂无操作日志</p>
    </div>
  </n-card>
</template>

<script setup lang="ts">
import dayjs from 'dayjs';
import type { IssueLogRow } from '../../stores/issues';

defineProps<{ logs: IssueLogRow[] }>();

function formatTime(t: string) { return dayjs(t).format('MM-DD HH:mm:ss'); }
function logType(t: string): 'default' | 'info' | 'success' | 'warning' | 'error' {
  if (t.includes('error')) return 'error';
  if (t === 'completed') return 'success';
  if (t === 'blocked' || t === 'changes_requested') return 'warning';
  return 'info';
}
</script>
