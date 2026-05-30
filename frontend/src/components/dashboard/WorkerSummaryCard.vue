<template>
  <n-card title="Worker Pool" size="small">
    <div v-if="workers.length === 0" class="empty-state" style="padding: 20px">
      <p style="font-size:13px">暂无活跃 Worker</p>
    </div>
    <div v-else>
      <div v-for="w in workers" :key="w.workerId" style="padding:6px 0; border-bottom:1px solid #f1f5f9">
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
    </div>
  </n-card>
</template>

<script setup lang="ts">
interface WorkerInfo {
  workerId: string;
  managed: boolean;
  status: string;
}

defineProps<{ workers: WorkerInfo[] }>();

function workerStatusColor(s: string): 'default' | 'success' | 'warning' | 'error' | 'info' {
  const map: Record<string, 'default' | 'success' | 'warning' | 'error' | 'info'> = {
    'idle': 'default', 'working': 'success', 'starting': 'warning', 'halted': 'error', 'stopped': 'error',
  };
  return map[s] || 'default';
}
</script>
