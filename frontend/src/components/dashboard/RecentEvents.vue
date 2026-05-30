<template>
  <n-card title="Recent Events" size="small">
    <n-timeline v-if="events.length > 0">
      <n-timeline-item
        v-for="event in events.slice(0, 20)"
        :key="event.id"
        :type="eventTypeColor(event.event_type)"
        :title="`#${event.github_issue_number} - ${event.event_type}`"
        :time="formatTime(event.created_at)"
      >
        <span style="font-size:12px; color:#64748b">
          {{ event.from_state }} -> {{ event.to_state }}
          <template v-if="event.message">{{ event.message }}</template>
        </span>
      </n-timeline-item>
    </n-timeline>
    <div v-else class="empty-state" style="padding: 20px">
      <p style="font-size:13px">暂无事件记录</p>
    </div>
  </n-card>
</template>

<script setup lang="ts">
import dayjs from 'dayjs';

interface FactoryEvent {
  id: number;
  event_type: string;
  github_issue_number: number;
  from_state: string | null;
  to_state: string | null;
  message?: string | null;
  created_at: string;
}

defineProps<{ events: FactoryEvent[] }>();

function formatTime(t: string) {
  return dayjs(t).format('MM-DD HH:mm:ss');
}

function eventTypeColor(type: string): 'default' | 'info' | 'success' | 'warning' | 'error' {
  if (type.includes('error')) return 'error';
  if (type === 'completed') return 'success';
  if (type === 'blocked' || type === 'changes_requested') return 'warning';
  if (type === 'claim_expired_recovered') return 'warning';
  return 'info';
}
</script>
