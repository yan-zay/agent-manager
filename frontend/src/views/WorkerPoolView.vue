<template>
  <AppLayout>
    <div class="page-header">
      <h1>Worker Pool</h1>
      <n-space>
        <n-button type="primary" size="small" @click="startB">Start B Worker</n-button>
        <n-button type="primary" size="small" @click="startC">Start C Worker</n-button>
      </n-space>
    </div>

    <n-spin :show="store.isLoading">
      <div v-if="store.error">
        <n-alert type="error" :title="store.error" />
      </div>

      <div v-else-if="store.workers.length === 0" class="empty-state">
        <div class="icon">🖥️</div>
        <p>暂无活跃 Worker</p>
        <p style="font-size:12px; margin-top:8px">点击上方按钮启动 B/C Worker</p>
      </div>

      <n-grid v-else cols="2" x-gap="16" y-gap="16">
        <n-grid-item v-for="w in store.workers" :key="w.workerId">
          <n-card size="small">
            <template #header>
              <n-space align="center">
                <span style="font-weight:600">{{ w.workerId }}</span>
                <n-tag :bordered="false" size="tiny" :type="w.managed ? 'info' : 'default'">
                  {{ w.managed ? 'managed' : 'external' }}
                </n-tag>
                <n-tag :bordered="false" size="tiny" :type="statusColor(w.status)">
                  {{ w.status }}
                </n-tag>
              </n-space>
            </template>
            <n-descriptions :column="1" size="small">
              <n-descriptions-item label="Role">{{ w.role }}</n-descriptions-item>
              <n-descriptions-item label="PID">{{ w.pid || 'N/A (external)' }}</n-descriptions-item>
              <n-descriptions-item label="Heartbeat">{{ w.lastHeartbeat ? formatTime(w.lastHeartbeat) : 'N/A' }}</n-descriptions-item>
              <n-descriptions-item label="Current Issue">{{ w.currentIssueId ? '#' + w.currentIssueId : 'None' }}</n-descriptions-item>
            </n-descriptions>
            <template #action v-if="w.managed">
              <n-space>
                <n-button size="tiny" @click="stop(w.workerId)">Stop</n-button>
                <n-button size="tiny" @click="restart(w.workerId)">Restart</n-button>
              </n-space>
            </template>
            <template v-else>
              <n-text depth="3" style="font-size:12px">External — 无法从 Manager 控制</n-text>
            </template>
          </n-card>
        </n-grid-item>
      </n-grid>
    </n-spin>
  </AppLayout>
</template>

<script setup lang="ts">
import { onMounted } from 'vue';
import dayjs from 'dayjs';
import AppLayout from '../components/layout/AppLayout.vue';
import { useWorkersStore } from '../stores/workers';

const store = useWorkersStore();

function formatTime(t: string) { return dayjs(t).format('MM-DD HH:mm:ss'); }

function statusColor(s: string): 'default' | 'success' | 'warning' | 'error' | 'info' {
  const map: Record<string, 'default' | 'success' | 'warning' | 'error' | 'info'> = {
    idle: 'default', working: 'success', starting: 'warning', halted: 'error', stopped: 'error',
  };
  return map[s] || 'default';
}

async function startB() { await store.startWorker('B'); }
async function startC() { await store.startWorker('C'); }
async function stop(id: string) { await store.stopWorker(id); }
async function restart(id: string) { await store.restartWorker(id); }

onMounted(() => store.loadWorkers());
</script>
