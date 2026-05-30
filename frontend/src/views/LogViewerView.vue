<template>
  <div>
    <div class="page-header">
      <h1>Logs</h1>
    </div>

    <n-space style="margin-bottom:16px" :size="12" align="center">
      <n-select
        v-model:value="selectedWorker"
        :options="workerOptions"
        placeholder="Select worker..."
        style="width:200px"
        size="small"
        filterable
      />
      <n-select v-model:value="levelFilter" :options="levelOptions" placeholder="All levels" style="width:120px" size="small" clearable />
      <n-input v-model:value="keywordFilter" placeholder="Keyword..." style="width:160px" size="small" clearable />
      <n-switch v-model:value="store.autoScroll">
        <template #checked>Auto-scroll ON</template>
        <template #unchecked>Auto-scroll OFF</template>
      </n-switch>
      <n-button size="small" @click="store.clearLines()">Clear</n-button>
      <n-text depth="3" style="font-size:12px">{{ filteredLines.length }} lines</n-text>
    </n-space>

    <n-card size="small" content-style="padding:0">
      <div ref="logContainer" class="log-container" @scroll="onLogScroll">
        <div v-if="filteredLines.length === 0" class="empty-state" style="padding:40px">
          <p style="font-size:13px">{{ selectedWorker ? '暂无日志内容' : '请先选择一个 Worker' }}</p>
        </div>
        <div v-else class="virtual-spacer" :style="{ height: totalHeight + 'px' }">
          <div class="virtual-window" :style="{ transform: `translateY(${offsetTop}px)` }">
            <div v-for="line in visibleLines" :key="line.id" class="log-line" :class="'log-' + line.level">
              <span class="log-time">{{ formatTime(line.timestamp) }}</span>
              <span class="log-level">[{{ line.level.toUpperCase() }}]</span>
              <span class="log-worker">{{ line.worker }}</span>
              <span class="log-msg">{{ line.raw }}</span>
            </div>
          </div>
        </div>
      </div>
    </n-card>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue';
import dayjs from 'dayjs';
import { useLogsStore, type LogLine } from '../stores/logs';
import { useSocket } from '../composables/useSocket';
import { useApi } from '../composables/useApi';

const store = useLogsStore();
const api = useApi();
const { connect, disconnect, onEvent, offEvent, subscribe } = useSocket();

const selectedWorker = ref<string | null>(null);
const levelFilter = ref<string | null>(null);
const keywordFilter = ref('');
const logContainer = ref<HTMLElement | null>(null);
const workerOptions = ref<Array<{ label: string; value: string }>>([]);
const itemHeight = 24;
const overscan = 12;
const scrollTop = ref(0);
const viewportHeight = ref(0);

const levelOptions = [
  { label: 'ERROR', value: 'error' },
  { label: 'WARN', value: 'warn' },
  { label: 'INFO', value: 'info' },
];

const filteredLines = computed(() => {
  let lines = store.lines;
  if (levelFilter.value) lines = lines.filter(l => l.level === levelFilter.value);
  if (keywordFilter.value) {
    const kw = keywordFilter.value.toLowerCase();
    lines = lines.filter(l => l.raw.toLowerCase().includes(kw));
  }
  return lines;
});

const totalHeight = computed(() => filteredLines.value.length * itemHeight);
const startIndex = computed(() =>
  Math.max(0, Math.floor(scrollTop.value / itemHeight) - overscan)
);
const visibleCount = computed(() =>
  Math.ceil(viewportHeight.value / itemHeight) + overscan * 2
);
const visibleLines = computed(() =>
  filteredLines.value.slice(startIndex.value, startIndex.value + visibleCount.value)
);
const offsetTop = computed(() => startIndex.value * itemHeight);

watch(() => store.lines.length, async () => {
  if (store.autoScroll) {
    await nextTick();
    if (logContainer.value) {
      logContainer.value.scrollTop = totalHeight.value;
      syncViewport();
    }
  }
});

watch(selectedWorker, (newVal, oldVal) => {
  if (oldVal) subscribe('logs:unsubscribe', { workerId: oldVal });
  store.clearLines();
  scrollTop.value = 0;
  if (logContainer.value) logContainer.value.scrollTop = 0;
  if (newVal) subscribe('logs:subscribe', { workerId: newVal });
});

function formatTime(t: string) {
  const d = dayjs(t);
  return d.isValid() ? d.format('HH:mm:ss') : '--:--:--';
}

function handleLogLine(line: unknown) {
  store.addLine(line as LogLine);
}

function handleLogError(err: unknown) {
  console.error('Log stream error:', err);
}

function syncViewport() {
  if (!logContainer.value) return;
  scrollTop.value = logContainer.value.scrollTop;
  viewportHeight.value = logContainer.value.clientHeight;
}

function onLogScroll() {
  syncViewport();
}

async function loadWorkerOptions() {
  try {
    const res = await api.getLogWorkers();
    if (res.success && Array.isArray(res.data)) {
      workerOptions.value = (res.data as Array<{ workerId: string; role: string; status: string }>).map(w => ({
        label: `${w.workerId} (${w.role}) - ${w.status}`,
        value: w.workerId,
      }));
    }
  } catch {
    // Fallback: use default options
    workerOptions.value = [
      { label: 'B-01', value: 'B-01' },
      { label: 'C-01', value: 'C-01' },
      { label: 'D-01', value: 'D-01' },
    ];
  }
}

onMounted(() => {
  connect();
  loadWorkerOptions();
  onEvent('log:line', handleLogLine);
  onEvent('log:error', handleLogError);
  nextTick(syncViewport);
  window.addEventListener('resize', syncViewport);
});

onUnmounted(() => {
  if (selectedWorker.value) subscribe('logs:unsubscribe', { workerId: selectedWorker.value });
  offEvent('log:line', handleLogLine);
  offEvent('log:error', handleLogError);
  window.removeEventListener('resize', syncViewport);
  disconnect();
});
</script>

<style scoped>
.log-container {
  height: calc(100vh - 200px);
  overflow-y: auto;
  background: #0f172a;
  color: #e2e8f0;
  font-family: 'Consolas', 'Courier New', monospace;
  font-size: 12px;
  padding: 8px;
}
.log-line {
  height: 24px;
  line-height: 20px;
  padding: 2px 4px;
  white-space: pre;
  overflow: hidden;
  text-overflow: ellipsis;
}
.virtual-spacer { position: relative; }
.virtual-window { position: absolute; inset: 0 0 auto 0; }
.log-line:hover { background: #1e293b; }
.log-time { color: #64748b; margin-right: 8px; }
.log-level { margin-right: 8px; font-weight: 600; }
.log-error .log-level { color: #f87171; }
.log-warn .log-level { color: #fbbf24; }
.log-info .log-level { color: #60a5fa; }
.log-worker { color: #a78bfa; margin-right: 8px; }
.log-msg { color: #e2e8f0; }
</style>
