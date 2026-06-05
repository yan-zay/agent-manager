<template>
  <div>
    <div class="page-header">
      <h1>Worker Pool</h1>
      <n-space align="center">
        <n-select
          v-model:value="selectedProject"
          :options="projectsStore.projectOptions"
          style="width: 200px"
          size="small"
          @update:value="onProjectChange"
        />
        <n-button type="primary" size="small" :loading="startingB" @click="startB">Start B Worker</n-button>
        <n-button type="primary" size="small" :loading="startingC" @click="startC">Start C Worker</n-button>
        <n-button size="small" :loading="store.isLoading" @click="refreshAll">Refresh</n-button>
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
    <div class="filter-bar">
      <n-space :size="12" align="center">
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
      <n-space :size="8" align="center">
        <template v-if="!selectionMode">
          <n-button type="error" size="small" @click="enterSelectionMode">
            🗑 Batch Delete
          </n-button>
        </template>
        <template v-else>
          <n-button size="small" @click="selectStopped" :disabled="filteredStoppedCount === 0">
            {{ allStoppedSelected ? '☐ Deselect Stopped' : '☑ Select Stopped' }} ({{ filteredStoppedCount }})
          </n-button>
          <n-popconfirm @positive-click="bulkDeleteSelected" :disabled="selectedIds.size === 0">
            <template #trigger>
              <n-button type="error" size="small" :loading="bulkDeleting" :disabled="selectedIds.size === 0">
                🗑 Batch Delete ({{ selectedIds.size }})
              </n-button>
            </template>
            Delete {{ selectedIds.size }} worker(s)? This will remove them and clean up all files.
          </n-popconfirm>
          <n-button size="small" @click="exitSelectionMode">Cancel</n-button>
        </template>
      </n-space>
    </div>

    <n-spin :show="store.isLoading">
      <div v-if="store.error">
        <n-alert type="error" :title="store.error" />
      </div>

      <div v-else-if="filteredWorkers.length === 0" class="empty-state">
        <div class="icon">🖥️</div>
        <p v-if="!showStopped && store.workers.length > 0">No active workers matching filter</p>
        <p v-else-if="store.workers.length === 0">No workers found</p>
        <p v-else>No workers match the current filter</p>
        <p style="font-size:12px; margin-top:8px">
          {{ store.workers.length === 0 ? 'Click above to start a B/C Worker' : 'Try changing the filter or toggle "Show all"' }}
        </p>
      </div>

      <n-grid v-else cols="1 m:2 l:3" responsive="screen" x-gap="12" y-gap="12">
        <n-grid-item v-for="w in filteredWorkers" :key="w.workerId" @vue:mounted="expandedLogs[w.workerId] ??= []">
          <n-card size="small" :style="cardStyle(w.status)" class="worker-card">
            <template #header>
              <div class="worker-header">
                <div class="worker-header-left">
                  <n-checkbox v-if="selectionMode" :checked="selectedIds.has(w.workerId)" @update:checked="toggleSelect(w.workerId)" size="small" />
                  <span class="worker-id">{{ w.workerId }}</span>
                  <n-tag :bordered="false" size="tiny" :type="roleColor(w.role)">
                    {{ roleLabel(w.role) }}
                  </n-tag>
                </div>
                <div class="worker-header-right">
                  <n-popconfirm @positive-click="deleteWorker(w.workerId)">
                    <template #trigger>
                      <n-button type="error" size="tiny" secondary :loading="deletingId === w.workerId" class="delete-btn">
                        Delete
                      </n-button>
                    </template>
                    Delete worker {{ w.workerId }}?
                  </n-popconfirm>
                </div>
              </div>
            </template>

            <div class="worker-body">
              <div class="worker-meta">
                <n-tag :bordered="false" size="tiny" :type="statusColor(w.status)">
                  {{ w.status }}
                </n-tag>
                <n-tag v-if="w.managed" :bordered="false" size="tiny" type="success">managed</n-tag>
                <n-tag v-if="getWorkerHealthStatus(w.workerId) === 'healthy'" :bordered="false" size="tiny" type="success">healthy</n-tag>
                <n-tag v-else-if="getWorkerHealthStatus(w.workerId)" :bordered="false" size="tiny" type="error">
                  {{ getWorkerHealthStatus(w.workerId) }}
                </n-tag>
              </div>

              <div class="worker-details">
                <div class="detail-row">
                  <span class="detail-label">PID</span>
                  <span class="detail-value">{{ w.pid || '—' }}</span>
                </div>
                <div class="detail-row">
                  <span class="detail-label">Heartbeat</span>
                  <span class="detail-value">{{ w.lastHeartbeat ? formatTime(w.lastHeartbeat) : '—' }}</span>
                </div>
                <div class="detail-row">
                  <span class="detail-label">Issue</span>
                  <span class="detail-value">{{ w.currentIssueId ? '#' + w.currentIssueId : '—' }}</span>
                </div>
              </div>

              <!-- Logs section -->
              <n-collapse v-model:expanded-names="expandedLogs[w.workerId]" style="margin-top: 8px">
                <n-collapse-item title="Recent Logs" :name="w.workerId">
                  <div v-if="workerLogs[w.workerId]?.loading" style="padding: 8px; text-align: center">
                    <n-spin size="small" />
                  </div>
                  <div v-else-if="workerLogs[w.workerId]?.lines?.length" class="log-container">
                    <pre class="log-pre">{{ workerLogs[w.workerId].lines.join('\n') }}</pre>
                  </div>
                  <div v-else style="padding: 8px; color: #999; font-size: 12px">
                    No log files found
                  </div>
                </n-collapse-item>
              </n-collapse>
            </div>

            <template v-if="w.managed" #action>
              <n-space :size="6" justify="end">
                <n-button
                  v-if="getWorkerHealthStatus(w.workerId) !== 'healthy' && getWorkerHealthStatus(w.workerId) !== null"
                  size="tiny"
                  type="warning"
                  @click="recover(w.workerId)"
                  :loading="recoveringId === w.workerId"
                >Recover</n-button>
                <n-button size="tiny" @click="stop(w.workerId)" :loading="stoppingId === w.workerId">Stop</n-button>
                <n-button size="tiny" type="primary" @click="restart(w.workerId)" :loading="restartingId === w.workerId">Restart</n-button>
              </n-space>
            </template>
          </n-card>
        </n-grid-item>
      </n-grid>
    </n-spin>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, onUnmounted } from 'vue';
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
const selectedProject = ref(projectsStore.currentProjectId);
const roleFilter = ref('all');
const showStopped = ref(false);

watch(() => projectsStore.currentProjectId, (v) => {
  selectedProject.value = v;
});
const startingB = ref(false);
const startingC = ref(false);
const stoppingId = ref<string | null>(null);
const restartingId = ref<string | null>(null);
const recoveringId = ref<string | null>(null);
const deletingId = ref<string | null>(null);
const healthIssues = ref<{ worker_id: string; issue_type: string; message: string }[]>([]);

// Bulk selection
const selectionMode = ref(false);
const selectedIds = reactive(new Set<string>());
const bulkDeleting = ref(false);

// Logs state: tracks expanded panels and loaded log data per worker
const expandedLogs = reactive<Record<string, string[]>>({});
const workerLogs = reactive<Record<string, { loading: boolean; lines: string[]; file?: string }>>({});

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
    return list.filter(w => w.status !== 'stopped');
  }
  return list;
});

const filteredStoppedCount = computed(() =>
  filteredWorkers.value.filter(w => w.status === 'stopped').length
);

const allStoppedSelected = computed(() => {
  const stopped = filteredWorkers.value.filter(w => w.status === 'stopped');
  return stopped.length > 0 && stopped.every(w => selectedIds.has(w.workerId));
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

async function deleteWorker(workerId: string) {
  deletingId.value = workerId;
  try {
    const res = await api.deleteWorker(workerId);
    if (res.success) {
      message.success(`Worker ${workerId} deleted`);
      // Clean up local logs state
      delete workerLogs[workerId];
      delete expandedLogs[workerId];
      await store.loadWorkers();
    } else {
      message.error(res.error || 'Failed to delete worker');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed');
  } finally {
    deletingId.value = null;
  }
}

function toggleSelect(workerId: string) {
  if (selectedIds.has(workerId)) {
    selectedIds.delete(workerId);
  } else {
    selectedIds.add(workerId);
  }
}

function enterSelectionMode() {
  selectionMode.value = true;
  showStopped.value = true;
}

function exitSelectionMode() {
  selectionMode.value = false;
  selectedIds.clear();
}

function selectStopped() {
  const stoppedWorkers = filteredWorkers.value.filter(w => w.status === 'stopped');
  const allSelected = stoppedWorkers.length > 0 && stoppedWorkers.every(w => selectedIds.has(w.workerId));

  if (allSelected) {
    // Already all selected — deselect them
    for (const w of stoppedWorkers) {
      selectedIds.delete(w.workerId);
    }
  } else {
    // Select all stopped workers
    for (const w of stoppedWorkers) {
      selectedIds.add(w.workerId);
    }
  }
}

async function bulkDeleteSelected() {
  if (selectedIds.size === 0) return;
  bulkDeleting.value = true;
  try {
    const res = await api.batchDeleteWorkers(Array.from(selectedIds));
    if (res.success) {
      const data = res.data as { deleted: string[]; failed: Array<{ id: string; error: string }>; total: number };
      if (data.deleted.length > 0) message.success(`Deleted ${data.deleted.length} worker(s)`);
      if (data.failed.length > 0) message.error(`Failed to delete ${data.failed.length}: ${data.failed.map(f => f.id).join(', ')}`);
    } else {
      message.error(res.error || 'Batch delete failed');
    }
    await store.loadWorkers();
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Batch delete failed');
  } finally {
    selectedIds.clear();
    selectionMode.value = false;
    bulkDeleting.value = false;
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

async function loadWorkerLogs(workerId: string) {
  workerLogs[workerId] = { loading: true, lines: [] };
  try {
    const res = await api.getWorkerLogs(workerId, 20);
    if (res.success && res.data) {
      const data = res.data as { lines: string[]; file?: string };
      workerLogs[workerId] = { loading: false, lines: data.lines || [], file: data.file };
    } else {
      workerLogs[workerId] = { loading: false, lines: [] };
    }
  } catch {
    workerLogs[workerId] = { loading: false, lines: [] };
  }
}

// Watch for log panel expansions to lazy-load logs
watch(
  () => ({ ...expandedLogs }),
  (newVal) => {
    for (const workerId of Object.keys(newVal)) {
      if (newVal[workerId]?.length > 0 && !workerLogs[workerId]) {
        loadWorkerLogs(workerId);
      }
    }
  },
  { deep: true }
);

async function refreshAll() {
  await store.loadWorkers();
  await loadHealthData();
  // Reload logs for any expanded panels
  for (const workerId of Object.keys(expandedLogs)) {
    if (expandedLogs[workerId]?.length > 0) {
      loadWorkerLogs(workerId);
    }
  }
}

function onProjectChange(value: string) {
  projectsStore.setCurrentProjectId(value);
}

function handleWorkerChanged() {
  store.loadWorkers();
  loadHealthData();
}

onMounted(async () => {
  await projectsStore.loadProjects();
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

<style scoped>
.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}
.page-header h1 {
  margin: 0;
  font-size: 20px;
}
.empty-state {
  text-align: center;
  padding: 48px 0;
  color: #999;
}

.filter-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
}
.empty-state .icon {
  font-size: 48px;
  margin-bottom: 12px;
}
.log-container {
  max-height: 240px;
  overflow-y: auto;
  background: #1e1e1e;
  border-radius: 4px;
  padding: 8px;
}
.log-pre {
  margin: 0;
  font-family: 'Cascadia Code', 'Fira Code', 'Consolas', monospace;
  font-size: 11px;
  line-height: 1.5;
  color: #d4d4d4;
  white-space: pre-wrap;
  word-break: break-all;
}

/* Worker card layout */
.worker-card {
  transition: box-shadow 0.2s;
}
.worker-card:hover {
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.08);
}

.worker-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}
.worker-header-left {
  display: flex;
  align-items: center;
  gap: 6px;
}
.worker-header-right {
  display: flex;
  align-items: center;
}
.worker-id {
  font-weight: 600;
  font-size: 14px;
  font-family: 'Cascadia Code', 'Fira Code', 'Consolas', monospace;
  letter-spacing: 0.3px;
}

.delete-btn {
  font-size: 12px;
}

.worker-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.worker-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.worker-details {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px 16px;
}
.detail-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.detail-label {
  color: #999;
  min-width: 56px;
  flex-shrink: 0;
}
.detail-value {
  color: #555;
  font-family: 'Cascadia Code', 'Fira Code', 'Consolas', monospace;
  font-size: 11px;
}
</style>