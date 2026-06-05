<template>
  <div class="dispatcher-view">
    <div class="page-header">
      <h1>Dispatcher</h1>
      <n-space align="center">
        <n-button @click="$router.push('/dispatcher/runs')">
          运行历史
        </n-button>
        <n-tag :type="statusTagType" size="large">
          {{ statusLabel }}
        </n-tag>
      </n-space>
    </div>

    <!-- Status Bar -->
    <n-card title="Status" size="small" class="section-card">
      <n-descriptions bordered :column="4" size="small">
        <n-descriptions-item label="Project">
          <n-tag size="small">{{ dispatcherStatus.projectId || '—' }}</n-tag>
        </n-descriptions-item>
        <n-descriptions-item label="Run ID">
          <n-text code>{{ dispatcherStatus.runId || '—' }}</n-text>
        </n-descriptions-item>
        <n-descriptions-item label="Lock">
          <n-tag :type="dispatcherStatus.lockHeld ? 'warning' : 'default'" size="small">
            {{ dispatcherStatus.lockHeld ? `Held (${dispatcherStatus.lockOwner})` : 'Free' }}
          </n-tag>
        </n-descriptions-item>
        <n-descriptions-item label="Started">
          {{ dispatcherStatus.startedAt ? formatTime(dispatcherStatus.startedAt) : '—' }}
        </n-descriptions-item>
        <n-descriptions-item label="Heartbeat">
          {{ dispatcherStatus.heartbeatAt ? formatTime(dispatcherStatus.heartbeatAt) : '—' }}
        </n-descriptions-item>
        <n-descriptions-item label="Cycles">
          {{ dispatcherStatus.cycleCount }}
        </n-descriptions-item>
        <n-descriptions-item label="Last Cycle">
          {{ dispatcherStatus.lastCycleDurationMs != null ? `${dispatcherStatus.lastCycleDurationMs}ms` : '—' }}
        </n-descriptions-item>
        <n-descriptions-item label="Error">
          <n-text v-if="dispatcherStatus.error" type="error">{{ dispatcherStatus.error }}</n-text>
          <n-text v-else type="success">None</n-text>
        </n-descriptions-item>
      </n-descriptions>
    </n-card>

    <!-- Control Buttons -->
    <n-card title="Controls" size="small" class="section-card">
      <n-space>
        <n-button
          type="primary"
          :disabled="dispatcherStatus.status === 'running' || dispatcherStatus.status === 'paused'"
          :loading="actionLoading === 'start'"
          @click="handleStart"
        >
          Start
        </n-button>
        <n-button
          type="error"
          :disabled="dispatcherStatus.status === 'stopped'"
          :loading="actionLoading === 'stop'"
          @click="handleStop"
        >
          Stop
        </n-button>
        <n-button
          :disabled="dispatcherStatus.status !== 'running'"
          :loading="actionLoading === 'pause'"
          @click="handlePause"
        >
          Pause
        </n-button>
        <n-button
          :disabled="dispatcherStatus.status !== 'paused'"
          :loading="actionLoading === 'resume'"
          @click="handleResume"
        >
          Resume
        </n-button>
        <n-button
          :disabled="dispatcherStatus.status === 'running'"
          :loading="actionLoading === 'runOnce'"
          @click="handleRunOnce"
        >
          Run Once (Dry Run)
        </n-button>
        <n-divider vertical />
        <n-switch v-model:value="autoScroll">
          <template #checked>Auto-scroll ON</template>
          <template #unchecked>Auto-scroll OFF</template>
        </n-switch>
        <n-button @click="clearConsole">Clear Console</n-button>
      </n-space>

      <n-space style="margin-top: 12px;" align="center">
        <n-text>Level filter:</n-text>
        <n-radio-group v-model:value="levelFilter" size="small">
          <n-radio-button value="debug">Debug</n-radio-button>
          <n-radio-button value="info">Info</n-radio-button>
          <n-radio-button value="event">Event</n-radio-button>
          <n-radio-button value="warn">Warn</n-radio-button>
          <n-radio-button value="error">Error</n-radio-button>
        </n-radio-group>
        <n-text>Category filter:</n-text>
        <n-select
          v-model:value="categoryFilter"
          :options="categoryOptions"
          clearable
          placeholder="All"
          style="width: 180px;"
          size="small"
        />
        <n-input
          v-model:value="keywordFilter"
          placeholder="Search..."
          clearable
          style="width: 200px;"
          size="small"
        />
      </n-space>
    </n-card>

    <!-- Queue Snapshot -->
    <n-card title="Queue Snapshot" size="small" class="section-card">
      <n-space>
        <n-tag v-for="(count, state) in queueStates" :key="state" :type="getStateTagType(state)" size="medium">
          {{ state }}: {{ count }}
        </n-tag>
        <n-tag v-if="queueExpiredClaims > 0" type="error" size="medium">
          expired: {{ queueExpiredClaims }}
        </n-tag>
      </n-space>
    </n-card>

    <!-- Worker Pool -->
    <n-card title="Worker Pool" size="small" class="section-card">
      <n-space>
        <n-tag type="info" size="medium">B desired: {{ projectConfig?.workers?.b_count ?? '—' }}</n-tag>
        <n-tag type="success" size="medium">C desired: {{ projectConfig?.workers?.c_count ?? '—' }}</n-tag>
      </n-space>
    </n-card>

    <!-- Realtime Console -->
    <n-card title="Dispatcher Console" size="small" class="section-card console-card">
      <div ref="consoleRef" class="console-container" @scroll="onConsoleScroll">
        <div
          v-for="event in filteredEvents"
          :key="event.id || event.createdAt"
          class="console-line"
          :class="`level-${event.level}`"
          @click="copyLine(event)"
        >
          <span class="console-time">{{ formatTime(event.createdAt) }}</span>
          <span class="console-level" :class="`level-badge-${event.level}`">{{ event.level.toUpperCase() }}</span>
          <span class="console-category">[{{ event.category }}]</span>
          <span class="console-message">{{ event.message }}</span>
        </div>
        <div v-if="filteredEvents.length === 0" class="console-empty">
          No events yet. Start the dispatcher to see output.
        </div>
      </div>
    </n-card>

    <!-- Recent Errors -->
    <n-card v-if="recentErrors.length > 0" title="Recent Errors" size="small" class="section-card">
      <n-timeline>
        <n-timeline-item
          v-for="err in recentErrors"
          :key="err.id || err.createdAt"
          type="error"
          :title="err.category"
          :content="err.message"
          :time="formatTime(err.createdAt)"
        />
      </n-timeline>
    </n-card>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { useMessage } from 'naive-ui';
import { useApi } from '../composables/useApi';
import { useSocket } from '../composables/useSocket';
import { useProjectsStore } from '../stores/projects';

interface DispatcherStatusSnapshot {
  status: string;
  runId: string | null;
  projectId: string | null;
  startedAt: string | null;
  heartbeatAt: string | null;
  cycleCount: number;
  lastCycleDurationMs: number | null;
  lockHeld: boolean;
  lockOwner: string | null;
  error?: string;
}

interface DispatcherEvent {
  id?: number;
  runId?: string;
  projectId: string;
  level: string;
  category: string;
  message: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

interface QueueSnapshot {
  projectId: string;
  states: Record<string, number>;
  expiredClaims: number;
  capturedAt: string;
}

interface DispatcherConfig {
  projectId: string;
  intervalSeconds: number;
  dryRun: boolean;
  maxDevWorkers: number;
  maxReviewWorkers: number;
}

const message = useMessage();
const api = useApi();
const socket = useSocket();
const projectsStore = useProjectsStore();

const dispatcherStatus = ref<DispatcherStatusSnapshot>({
  status: 'stopped',
  runId: null,
  projectId: null,
  startedAt: null,
  heartbeatAt: null,
  cycleCount: 0,
  lastCycleDurationMs: null,
  lockHeld: false,
  lockOwner: null,
});

const events = ref<DispatcherEvent[]>([]);
const queueStates = ref<Record<string, number>>({});
const queueExpiredClaims = ref(0);
const projectConfig = ref<{ workers: { b_count: number; c_count: number } } | null>(null);
const actionLoading = ref<string | null>(null);
const autoScroll = ref(true);
const levelFilter = ref('info');
const categoryFilter = ref<string | null>(null);
const keywordFilter = ref('');
const consoleRef = ref<HTMLElement | null>(null);

const MAX_EVENTS = 5000;

const categoryOptions = [
  { label: 'Lifecycle', value: 'lifecycle' },
  { label: 'GitHub Sync', value: 'github-sync' },
  { label: 'Label Sync', value: 'label-sync' },
  { label: 'Claim Recovery', value: 'claim-recovery' },
  { label: 'Changes Recovery', value: 'changes-recovery' },
  { label: 'Merge Sync', value: 'merge-sync' },
  { label: 'Worker Supervisor', value: 'worker-supervisor' },
  { label: 'Queue', value: 'queue' },
  { label: 'Lock', value: 'lock' },
  { label: 'Error', value: 'error' },
];

const levelOrder: Record<string, number> = { debug: 0, info: 1, event: 2, warn: 3, error: 4 };

const statusLabel = computed(() => {
  const s = dispatcherStatus.value.status;
  if (s === 'running') return 'Running';
  if (s === 'paused') return 'Paused';
  if (s === 'error') return 'Error';
  return 'Stopped';
});

const statusTagType = computed(() => {
  const s = dispatcherStatus.value.status;
  if (s === 'running') return 'success';
  if (s === 'paused') return 'warning';
  if (s === 'error') return 'error';
  return 'default';
});

const filteredEvents = computed(() => {
  const minLevel = levelOrder[levelFilter.value] ?? 0;
  return events.value.filter(e => {
    if ((levelOrder[e.level] ?? 0) < minLevel) return false;
    if (categoryFilter.value && e.category !== categoryFilter.value) return false;
    if (keywordFilter.value && !e.message.toLowerCase().includes(keywordFilter.value.toLowerCase())) return false;
    return true;
  });
});

const recentErrors = computed(() => {
  return events.value.filter(e => e.level === 'error').slice(0, 10);
});

function getStateTagType(state: string): string {
  if (state === 'blocked' || state === 'cancelled') return 'error';
  if (state === 'changes_requested') return 'warning';
  if (state === 'waiting_merge' || state === 'completed') return 'success';
  if (state === 'ready_dev' || state === 'ready_review') return 'info';
  return 'default';
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('zh-CN', { hour12: false });
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[DispatcherView] formatTime parse failed:', iso, err);
    return iso;
  }
}

function copyLine(event: DispatcherEvent) {
  const text = `[${event.createdAt}] [${event.level.toUpperCase()}] [${event.category}] ${event.message}`;
  navigator.clipboard?.writeText(text);
  message.success('Copied to clipboard');
}

function clearConsole() {
  events.value = [];
}

function onConsoleScroll() {
  // If user scrolls up, disable auto-scroll
  if (!consoleRef.value) return;
  const { scrollTop, scrollHeight, clientHeight } = consoleRef.value;
  if (scrollHeight - scrollTop - clientHeight > 50) {
    autoScroll.value = false;
  }
}

function scrollToBottom() {
  if (!autoScroll.value || !consoleRef.value) return;
  nextTick(() => {
    if (consoleRef.value) {
      consoleRef.value.scrollTop = consoleRef.value.scrollHeight;
    }
  });
}

function addEvent(event: DispatcherEvent) {
  events.value.push(event);
  if (events.value.length > MAX_EVENTS) {
    events.value.splice(0, events.value.length - MAX_EVENTS);
  }
  scrollToBottom();
}

// API actions
async function handleStart() {
  actionLoading.value = 'start';
  try {
    const projectId = projectsStore.currentProjectId;
    if (!projectId) { message.error('Please select a project first'); return; }
    const res = await api.startDispatcher(projectId, { dry_run: false });
    if (res.success) {
      message.success('Dispatcher started');
      dispatcherStatus.value = res.data as DispatcherStatusSnapshot;
    } else {
      message.error(res.error || 'Failed to start');
    }
  } catch (err) {
    message.error(String(err));
  } finally {
    actionLoading.value = null;
  }
}

async function handleStop() {
  actionLoading.value = 'stop';
  try {
    const res = await api.stopDispatcher();
    if (res.success) {
      message.success('Dispatcher stopped');
      dispatcherStatus.value = res.data as DispatcherStatusSnapshot;
    } else {
      message.error(res.error || 'Failed to stop');
    }
  } catch (err) {
    message.error(String(err));
  } finally {
    actionLoading.value = null;
  }
}

async function handlePause() {
  actionLoading.value = 'pause';
  try {
    const res = await api.pauseDispatcher();
    if (res.success) {
      message.success('Dispatcher paused');
      dispatcherStatus.value = res.data as DispatcherStatusSnapshot;
    } else {
      message.error(res.error || 'Failed to pause');
    }
  } catch (err) {
    message.error(String(err));
  } finally {
    actionLoading.value = null;
  }
}

async function handleResume() {
  actionLoading.value = 'resume';
  try {
    const res = await api.resumeDispatcher();
    if (res.success) {
      message.success('Dispatcher resumed');
      dispatcherStatus.value = res.data as DispatcherStatusSnapshot;
    } else {
      message.error(res.error || 'Failed to resume');
    }
  } catch (err) {
    message.error(String(err));
  } finally {
    actionLoading.value = null;
  }
}

async function handleRunOnce() {
  actionLoading.value = 'runOnce';
  try {
    const projectId = projectsStore.currentProjectId;
    if (!projectId) { message.error('Please select a project first'); return; }
    const res = await api.runOnceDispatcher(projectId, true);
    if (res.success) {
      message.success('Run Once completed (dry run)');
      // Refresh events
      await loadRecentEvents();
    } else {
      message.error(res.error || 'Run Once failed');
    }
  } catch (err) {
    message.error(String(err));
  } finally {
    actionLoading.value = null;
  }
}

async function loadRecentEvents() {
  try {
    const res = await api.getDispatcherEvents({ limit: 200 });
    if (res.success && Array.isArray(res.data)) {
      events.value = (res.data as DispatcherEvent[]).reverse();
    }
  } catch (err) { console.warn('[DispatcherView] loadRecentEvents failed:', err); }
}

async function loadConfig() {
  try {
    const projectId = projectsStore.currentProjectId || 'ZTSB';
    const res = await api.getEffectiveProjectConfig(projectId);
    if (res.success && res.data) {
      projectConfig.value = res.data as { workers: { b_count: number; c_count: number } };
    }
  } catch (err) { console.warn('[DispatcherView] loadConfig failed:', err); }
}

async function loadQueueSnapshot() {
  try {
    const projectId = projectsStore.currentProjectId;
    if (!projectId) return;
    const res = await api.getDispatcherQueue(projectId);
    if (res.success && res.data) {
      const snap = res.data as QueueSnapshot;
      queueStates.value = snap.states;
      queueExpiredClaims.value = snap.expiredClaims;
    }
  } catch (err) { console.warn('[DispatcherView] loadQueueSnapshot failed:', err); }
}

// Socket.IO setup — store handler references for proper cleanup
const handlers: Record<string, (...args: unknown[]) => void> = {};

function setupSocket() {
  socket.connect();

  handlers['dispatcher:status'] = (data: unknown) => {
    dispatcherStatus.value = data as DispatcherStatusSnapshot;
  };

  handlers['dispatcher:event'] = (data: unknown) => {
    addEvent(data as DispatcherEvent);
  };

  handlers['dispatcher:events'] = (data: unknown) => {
    const evts = data as DispatcherEvent[];
    for (const e of evts) addEvent(e);
  };

  handlers['dispatcher:queue'] = (data: unknown) => {
    const snap = data as QueueSnapshot;
    queueStates.value = snap.states;
    queueExpiredClaims.value = snap.expiredClaims;
  };

  handlers['dispatcher:error'] = (data: unknown) => {
    const err = data as { message: string };
    message.error(`Dispatcher error: ${err.message}`);
  };

  handlers['dispatcher:cycle-end'] = (data: unknown) => {
    const result = data as { queueSnapshot?: QueueSnapshot };
    if (result.queueSnapshot) {
      queueStates.value = result.queueSnapshot.states;
      queueExpiredClaims.value = result.queueSnapshot.expiredClaims;
    }
  };

  for (const [event, handler] of Object.entries(handlers)) {
    socket.onEvent(event, handler);
  }

  socket.subscribe('dispatcher:subscribe', {});
}

function teardownSocket() {
  socket.subscribe('dispatcher:unsubscribe', {});
  for (const [event, handler] of Object.entries(handlers)) {
    socket.offEvent(event, handler);
  }
  socket.disconnect();
}

onMounted(async () => {
  await projectsStore.loadProjects();
  const res = await api.getDispatcherStatus();
  if (res.success && res.data) {
    dispatcherStatus.value = res.data as DispatcherStatusSnapshot;
  }
  await loadRecentEvents();
  await loadConfig();
  await loadQueueSnapshot();
  setupSocket();
});

onUnmounted(() => {
  teardownSocket();
});

// Watch auto-scroll
watch(autoScroll, (val) => {
  if (val) scrollToBottom();
});
</script>

<style scoped>
.dispatcher-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.page-header h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
}

.section-card {
  margin-bottom: 0;
}

.console-card :deep(.n-card__content) {
  padding: 0;
}

.console-container {
  height: 480px;
  overflow-y: auto;
  background: #0d1117;
  color: #c9d1d9;
  font-family: 'Cascadia Code', 'Fira Code', 'JetBrains Mono', monospace;
  font-size: 12px;
  line-height: 1.6;
  padding: 8px;
}

.console-line {
  display: flex;
  gap: 8px;
  padding: 1px 4px;
  cursor: pointer;
  border-radius: 2px;
}

.console-line:hover {
  background: rgba(255, 255, 255, 0.06);
}

.console-time {
  color: #484f58;
  flex-shrink: 0;
  width: 80px;
}

.console-level {
  flex-shrink: 0;
  width: 48px;
  text-align: center;
  font-weight: 600;
  font-size: 10px;
  line-height: 18px;
  border-radius: 2px;
}

.level-badge-debug { color: #484f58; }
.level-badge-info { color: #58a6ff; }
.level-badge-event { color: #3fb950; }
.level-badge-warn { color: #d29922; }
.level-badge-error { color: #f85149; }

.level-debug .console-message { color: #484f58; }
.level-warn .console-message { color: #d29922; }
.level-error .console-message { color: #f85149; }

.console-category {
  color: #8b949e;
  flex-shrink: 0;
  width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.console-message {
  flex: 1;
  word-break: break-word;
}

.console-empty {
  color: #484f58;
  padding: 20px;
  text-align: center;
}

@media (max-width: 720px) {
  .console-container {
    height: 320px;
    font-size: 11px;
  }

  .console-category {
    display: none;
  }
}
</style>
