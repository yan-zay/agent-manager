<template>
  <n-card title="Issue Timeline" size="small">
    <n-timeline v-if="logs.length > 0">
      <n-timeline-item
        v-for="log in logs"
        :key="(log as any).id"
        :type="logType((log as any).event_type)"
        :title="(log as any).event_type"
        :time="formatTime((log as any).created_at)"
      >
        <span style="font-size:12px; color:#64748b">
          {{ (log as any).from_state }} → {{ (log as any).to_state }}
          <template v-if="(log as any).actor_name">by {{ (log as any).actor_name }}</template>
          <template v-if="(log as any).message"> — {{ (log as any).message }}</template>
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

defineProps<{ logs: unknown[] }>();

function formatTime(t: string) { return dayjs(t).format('MM-DD HH:mm:ss'); }
function logType(t: string): 'default' | 'info' | 'success' | 'warning' | 'error' {
  if (t.includes('error')) return 'error';
  if (t === 'completed') return 'success';
  if (t === 'blocked' || t === 'changes_requested') return 'warning';
  return 'info';
}
</script>
