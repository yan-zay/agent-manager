<template>
  <div>
    <div class="page-header">
      <h1>Worker Pool</h1>
      <n-space align="center">
        <n-select
          v-model:value="projectsStore.currentProjectId"
          :options="projectsStore.projectOptions"
          style="width: 200px"
          size="small"
          @update:value="projectsStore.setCurrentProjectId"
        />
        <n-button type="primary" size="small" :loading="startingB" @click="startB">Start B Worker</n-button>
        <n-button type="primary" size="small" :loading="startingC" @click="startC">Start C Worker</n-button>
      </n-space>
    </div>

    <!-- Summary cards -->
    <n-space :size="12" style="margin-bottom: 16px">
      <n-tag size="large" :bordered="false" type="info">
        Total: {{ store.workers.length }}
      </n-tag>
      <n-tag size="large" :bordered="false" type="success">
        Active: {{ activeCount }}
      </n-tag>
      <n-tag size="large" :bordered="false" type="default">
        Stopped: {{ stoppedCount }}
      </n-tag>
    </n-space>

    <!-- Filters -->
    <n-space :size="12" style="margin-bottom: 16px" align="center">
      <n-radio-group v-model:value="roleFilter" size="small">
        <n-radio-button value="all">All</n-radio-button>
        <n-radio-button value="A">A ({{ roleCounts.A }})</n-radio-button>
        <n-radio-button value="B">B ({{ roleCounts.B }})</n-radio-button>
        <n-radio-button value="C">C ({{ roleCounts.C }})</n-radio-button>
        <n-radio-button value="D">D ({{ roleCounts.D }})</n-radio-button>
      </n-radio-group>
      <n-switch v-model:value="showStopped">
        <template #checked>Show all</template>
        <template #unchecked>Active only</template>
      </n-switch>
    </n-space>

    <n-spin :show="store.isLoading">
      <div v-if="store.error">
        <n-alert type="error" :title="store.error" />
      </div>

      <div v-else-if="filteredWorkers.length === 0" class="empty-state">
        <div class="icon">🖥️</div>
        <p>暂无匹配的 Worker</p>
        <p style="font-size:12px; margin-top:8px">
          {{ store.workers.length === 0 ? '点击上方按钮启动 B/C Worker' : '尝试切换筛选条件' }}
        </p>
      </div>

      <n-grid v-else cols="1 m:2 l:3" responsive="screen" x-gap="12" y-gap="12">
        <n-grid-item v-for="w in filteredWorkers" :key="w.workerId">
          <n-card size="small" :style="cardStyle(w.status)">
            <template #header>
              <n-space align="center" :size="6">
                <span style="font-weight:600; font-size:14px">{{ w.workerId }}</span>
                <n-tag :bordered="false" size="tiny" :type="roleColor(w.role)">
                  {{ roleLabel(w.role) }}
                </n-tag>
                <n-tag :bordered="false" size="tiny" :type="statusColor(w.status)">
                  {{ w.status }}
                </n-tag>
                <n-tag v-if="w.managed" :bordered="false" size="tiny" type="success">
                  managed
                </n-tag>
              </n-space>
            </template>
            <n-descriptions :column="1" size="small" label-placement="left">
              <n-descriptions-item label="PID">{{ w.pid || '-' }}</n-descriptions-item>
              <n-descriptions-item label="Heartbeat">
                {{ w.lastHeartbeat ? formatTime(w.lastHeartbeat) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item label="Issue">
                {{ w.currentIssueId ? '#' + w.currentIssueId : '-' }}
              </n-descriptions-item>
              <n-descriptions-item v-if="getWorkerHealthStatus(w.workerId)" label="Health">
                <n-tag :type="getWorkerHealthStatus(w.workerId) === 'healthy' ? 'success' : 'error'" size="tiny" :bordered="false">
                  {{ getWorkerHealthStatus(w.workerId) }}
                </n-tag>
              </n-descriptions-item>
            </n-descriptions>
            <template #action>
              <n-space v-if="w.managed" :size="8">
                <n-button size="tiny" @click="stop(w.workerId)" :loading="stoppingId === w.workerId">Stop</n-button>
                <n-button size="tiny" @click="restart(w.workerId)" :loading="restartingId === w.workerId">Restart</n-button>
                <n-button
                  v-if="getWorkerHealthStatus(w.workerId) !== 'healthy'"
                  size="tiny"
                  type="warning"
                  @click="recover(w.workerId)"
                  :loading="recoveringId === w.workerId"
                >Recover</n-button>
              </n-space>
              <n-text v-else depth="3" style="font-size:12px">
                External - use taskkill to stop
              </n-text>
            </template>
          </n-card>
        </n-grid-item>
      </n-grid>
    </n-spin>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { useMessage } from 'naive-ui';
import { useWorkersStore, type WorkerSummary } from '../stores/workers';
import { useProjectsStore } from '../stores/projects';
import { useSocket } from '../composables/useSocket';
import { useApi } from '../composables/useApi';

dayjs.extend(relativeTime);

const store = useWorkersStore();
const projectsStore = useProjectsStore();
const message = useMessage();
const socket = useSocket();
const api = useApi();
const roleFilter = ref('all');
const showStopped = ref(false);
const startingB = ref(false);
const startingC = ref(false);
const stoppingId = ref<string | null>(null);
const restartingId = ref<string | null>(null);
const recoveringId = ref<string | null>(null);
const healthIssues = ref<{ worker_id: string; issue_type: string; message: string }[]>([]);

const activeCount = computed(() =>
  store.workers.filter(w => w.status !== 'stopped').length
);
const stoppedCount = computed(() =>
  store.workers.filter(w => w.status === 'stopped').length
);

const roleCounts = computed(() => {
  const counts: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
  for (const w of store.workers) {
    if (counts[w.role] !== undefined) counts[w.role]++;
  }
  return counts;
});

const filteredWorkers = computed(() => {
  let list = store.workers as WorkerSummary[];
  if (roleFilter.value !== 'all') {
    list = list.filter(w => w.role === roleFilter.value);
  }
  if (!showStopped.value) {
    const active = list.filter(w => w.status !== 'stopped');
    if (active.length > 0) return active;
    // No active workers in this filter; show all so user can see what exists.
  }
  return list;
});

function formatTime(t: string) {
  return dayjs(t).fromNow();
}

function roleLabel(r: string) {
  const map: Record<string, string> = { A: 'Architect', B: 'Worker', C: 'Reviewer', D: 'Dispatcher' };
  return map[r] || r;
}

function statusColor(s: string): 'default' | 'success' | 'warning' | 'error' | 'info' {
  const map: Record<string, 'default' | 'success' | 'warning' | 'error' | 'info'> = {
    idle: 'default', working: 'success', starting: 'warning', halted: 'error', stopped: 'default',
    unknown: 'warning',
  };
  return map[s] || 'default';
}

function roleColor(r: string): 'default' | 'success' | 'warning' | 'error' | 'info' {
  const map: Record<string, 'default' | 'success' | 'warning' | 'error' | 'info'> = {
    A: 'info', B: 'success', C: 'warning', D: 'error',
  };
  return map[r] || 'default';
}

function cardStyle(status: string) {
  if (status === 'stopped') return { opacity: 0.6 };
  if (status === 'working') return { borderLeft: '3px solid #22c55e' };
  if (status === 'idle') return { borderLeft: '3px solid #3b82f6' };
  if (status === 'halted') return { borderLeft: '3px solid #ef4444' };
  return {};
}

async function startB() {
  if (!projectsStore.currentProjectId) {
    message.error('Please select a project first');
    return;
  }
  startingB.value = true;
  try {
    const res = await store.startWorker('B', projectsStore.currentProjectId);
    if (res.success) {
      const data = res.data as { pid?: number; warning?: string };
      message.success(`B worker started (PID: ${data?.pid})`);
      if (data?.warning) message.warning(data.warning);
    } else {
      message.error(res.error || 'Failed to start B worker');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed');
  } finally {
    startingB.value = false;
  }
}

async function startC() {
  if (!projectsStore.currentProjectId) {
    message.error('Please select a project first');
    return;
  }
  startingC.value = true;
  try {
    const res = await store.startWorker('C', projectsStore.currentProjectId);
    if (res.success) {
      const data = res.data as { pid?: number; warning?: string };
      message.success(`C worker started (PID: ${data?.pid})`);
      if (data?.warning) message.warning(data.warning);
    } else {
      message.error(res.error || 'Failed to start C worker');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed');
  } finally {
    startingC.value = false;
  }
}

async function stop(id: string) {
  stoppingId.value = id;
  try {
    const res = await store.stopWorker(id);
    if (res.success) {
      message.success(`Worker ${id} stopped`);
    } else {
      message.error(res.error || 'Failed to stop worker');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed');
  } finally {
    stoppingId.value = null;
  }
}

async function restart(id: string) {
  restartingId.value = id;
  try {
    const res = await store.restartWorker(id);
    if (res.success) {
      message.success(`Worker ${id} restarted`);
    } else {
      message.error(res.error || 'Failed to restart worker');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed');
  } finally {
    restartingId.value = null;
  }
}

function getWorkerHealthStatus(workerId: string): string | null {
  const issue = healthIssues.value.find(h => h.worker_id === workerId);
  return issue ? issue.issue_type : 'healthy';
}

async function loadHealthData() {
  try {
    const res = await api.getWorkerHealth(projectsStore.currentProjectId || undefined);
    if (res.success && res.data) {
      const data = res.data as { issues: { worker_id: string; issue_type: string; message: string }[] };
      healthIssues.value = data.issues || [];
    }
  } catch { /* ignore */ }
}

async function recover(workerId: string) {
  recoveringId.value = workerId;
  try {
    const res = await api.recoverWorker(workerId, 'restart');
    if (res.success) {
      message.success(`Worker ${workerId} recovery initiated`);
      await store.loadWorkers();
      await loadHealthData();
    } else {
      message.error(res.error || 'Failed to recover worker');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed');
  } finally {
    recoveringId.value = null;
  }
}

function handleWorkerChanged() {
  store.loadWorkers();
  loadHealthData();
}

onMounted(() => {
  projectsStore.loadProjects();
  store.loadWorkers();
  loadHealthData();
  socket.connect();
  socket.onEvent('worker:changed', handleWorkerChanged);
});

onUnmounted(() => {
  socket.offEvent('worker:changed', handleWorkerChanged);
  socket.disconnect();
});
</script>
