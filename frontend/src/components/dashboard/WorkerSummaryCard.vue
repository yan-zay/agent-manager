<template>
  <n-card title="Worker Pool" size="small">
    <div v-if="workers.length === 0" class="empty-state" style="padding: 20px">
      <p style="font-size:13px">暂无活跃 Worker</p>
    </div>
    <div v-else>
      <n-space :size="8" style="margin-bottom:10px">
        <n-tag :bordered="false" size="tiny" type="info">Total {{ workers.length }}</n-tag>
        <n-tag :bordered="false" size="tiny" type="success">Active {{ activeCount }}</n-tag>
        <n-tag :bordered="false" size="tiny" type="default">Managed {{ managedCount }}</n-tag>
      </n-space>

      <div v-for="w in displayedWorkers" :key="w.workerId" class="worker-row">
        <n-space align="center" :size="8">
          <n-tag :bordered="false" size="tiny" :type="w.managed ? 'info' : 'default'">
            {{ w.managed ? 'managed' : 'external' }}
          </n-tag>
          <span style="font-size:13px; font-weight:600">{{ w.workerId }}</span>
          <n-tag :bordered="false" size="tiny" :type="workerStatusColor(w.status)">
            {{ w.status }}
          </n-tag>
        </n-space>
      </div>
      <div v-if="workers.length > displayedWorkers.length" class="worker-more">
        +{{ workers.length - displayedWorkers.length }} more workers
      </div>
    </div>
  </n-card>
</template>

<script setup lang="ts">
import { computed } from 'vue';

interface WorkerInfo {
  workerId: string;
  managed: boolean;
  status: string;
}

const props = defineProps<{ workers: WorkerInfo[] }>();

const activeCount = computed(() => props.workers.filter(w => w.status !== 'stopped').length);
const managedCount = computed(() => props.workers.filter(w => w.managed).length);
const displayedWorkers = computed(() =>
  [...props.workers]
    .sort((a, b) => {
      if (a.status !== 'stopped' && b.status === 'stopped') return -1;
      if (a.status === 'stopped' && b.status !== 'stopped') return 1;
      return a.workerId.localeCompare(b.workerId);
    })
    .slice(0, 12)
);

function workerStatusColor(s: string): 'default' | 'success' | 'warning' | 'error' | 'info' {
  const map: Record<string, 'default' | 'success' | 'warning' | 'error' | 'info'> = {
    'idle': 'default', 'working': 'success', 'starting': 'warning', 'halted': 'error', 'stopped': 'error',
  };
  return map[s] || 'default';
}
</script>

<style scoped>
.worker-row {
  padding: 6px 0;
  border-bottom: 1px solid #f1f5f9;
}

.worker-more {
  padding-top: 8px;
  color: #64748b;
  font-size: 12px;
}
</style>
