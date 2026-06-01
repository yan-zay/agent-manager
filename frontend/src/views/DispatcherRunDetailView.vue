<template>
  <div class="dispatcher-run-detail">
    <div class="page-header">
      <n-space align="center">
        <n-button text @click="$router.push('/dispatcher/runs')">
          ← Back to Runs
        </n-button>
        <h1>Run Detail</h1>
      </n-space>
      <n-tag v-if="run" :type="getStatusTagType(run.status)" size="large">
        {{ run.status }}
      </n-tag>
    </div>

    <n-spin :show="loading">
      <template v-if="run">
        <!-- Run Info Card -->
        <n-card title="Run Information" size="small" style="margin-top: 16px;">
          <n-descriptions bordered :column="4" size="small">
            <n-descriptions-item label="Run ID">
              <n-text code>{{ run.run_id }}</n-text>
            </n-descriptions-item>
            <n-descriptions-item label="Project">
              <n-tag size="small">{{ run.project_id }}</n-tag>
            </n-descriptions-item>
            <n-descriptions-item label="Status">
              <n-tag :type="getStatusTagType(run.status)" size="small">
                {{ run.status }}
              </n-tag>
            </n-descriptions-item>
            <n-descriptions-item label="Duration">
              {{ formatDuration(run.duration_ms) }}
            </n-descriptions-item>
            <n-descriptions-item label="Started At">
              {{ formatTime(run.started_at) }}
            </n-descriptions-item>
            <n-descriptions-item label="Stopped At">
              {{ formatTime(run.stopped_at) }}
            </n-descriptions-item>
            <n-descriptions-item label="Stopped By">
              {{ run.stopped_by || '—' }}
            </n-descriptions-item>
            <n-descriptions-item label="Stop Reason">
              {{ run.stop_reason || '—' }}
            </n-descriptions-item>
            <n-descriptions-item label="Cycles">
              {{ run.cycle_count }}
            </n-descriptions-item>
            <n-descriptions-item label="Actions">
              {{ run.action_count }}
            </n-descriptions-item>
            <n-descriptions-item label="Errors">
              <n-tag :type="run.error_count > 0 ? 'error' : 'default'" size="small">
                {{ run.error_count }}
              </n-tag>
            </n-descriptions-item>
          </n-descriptions>
        </n-card>

        <!-- Cycles Table -->
        <n-card title="Cycles" size="small" style="margin-top: 16px;">
          <n-data-table
            :columns="cycleColumns"
            :data="cycles"
            :loading="cyclesLoading"
            :row-key="(row: CycleRecord) => row.id"
            size="small"
            :max-height="400"
          />
        </n-card>

        <!-- Events -->
        <n-card title="Events" size="small" style="margin-top: 16px;">
          <template #header-extra>
            <n-space align="center">
              <n-select
                v-model:value="eventLevelFilter"
                :options="levelOptions"
                placeholder="All levels"
                clearable
                style="width: 140px;"
                size="small"
              />
              <n-text depth="3" style="font-size: 12px;">
                Total: {{ eventsTotal }}
              </n-text>
            </n-space>
          </template>

          <n-data-table
            :columns="eventColumns"
            :data="events"
            :loading="eventsLoading"
            :row-key="(row: EventRecord) => row.id"
            size="small"
            :max-height="500"
          />

          <n-space justify="end" style="margin-top: 8px;">
            <n-pagination
              v-model:page="eventsPage"
              :page-size="eventsPageSize"
              :item-count="eventsTotal"
              :page-slot="5"
              size="small"
              @update:page="loadEvents"
            />
          </n-space>
        </n-card>
      </template>

      <template v-else-if="!loading">
        <n-empty :description="pageError || 'Run not found'" style="margin-top: 60px;" />
      </template>
    </n-spin>

    <!-- JSON Modal -->
    <n-modal v-model:show="showJsonModal" preset="card" :title="modalTitle" style="max-width: 700px;">
      <n-code :code="modalJson" language="json" />
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, watch, h } from 'vue';
import { useRoute } from 'vue-router';
import { NTag, NButton, NModal, NCard, NCode } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import dayjs from 'dayjs';
import { useApi } from '../composables/useApi';

interface RunRecord {
  id: number;
  run_id: string;
  project_id: string;
  status: 'running' | 'stopped' | 'failed';
  started_at: string;
  stopped_at: string | null;
  duration_ms: number | null;
  cycle_count: number;
  action_count: number;
  error_count: number;
  stopped_by: string | null;
  stop_reason: string | null;
  created_at: string;
}

interface CycleRecord {
  id: number;
  run_id: string;
  cycle_index: number;
  started_at: string;
  duration_ms: number | null;
  actions_taken: number;
  errors: number;
  queue_snapshot: string | null;
  error_details: string | null;
}

interface EventRecord {
  id: number;
  runId?: string;
  projectId: string;
  level: string;
  category: string;
  message: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

const route = useRoute();
const api = useApi();

const run = ref<RunRecord | null>(null);
const cycles = ref<CycleRecord[]>([]);
const events = ref<EventRecord[]>([]);
const eventsTotal = ref(0);
const loading = ref(false);
const cyclesLoading = ref(false);
const eventsLoading = ref(false);
const pageError = ref<string | null>(null);
const eventLevelFilter = ref<string | null>(null);
const eventsPage = ref(1);
const eventsPageSize = 30;

// Modal state for JSON viewing
const showJsonModal = ref(false);
const modalTitle = ref('');
const modalJson = ref('');

const levelOptions = [
  { label: 'Debug', value: 'debug' },
  { label: 'Info', value: 'info' },
  { label: 'Event', value: 'event' },
  { label: 'Warn', value: 'warn' },
  { label: 'Error', value: 'error' },
];

function getStatusTagType(status: string): 'success' | 'error' | 'default' {
  if (status === 'running') return 'success';
  if (status === 'failed') return 'error';
  return 'default';
}

function showJson(title: string, data: unknown) {
  modalTitle.value = title;
  modalJson.value = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  showJsonModal.value = true;
}

function getLevelTagType(level: string): 'error' | 'warning' | 'success' | 'info' | 'default' {
  if (level === 'error') return 'error';
  if (level === 'warn') return 'warning';
  if (level === 'event') return 'success';
  if (level === 'info') return 'info';
  return 'default';
}

function formatDuration(ms: number | null): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  return dayjs(iso).format('YYYY-MM-DD HH:mm:ss');
}

function formatJsonSafe(value: unknown): string {
  if (value == null) return '—';
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value, null, 2);
}

const cycleColumns: DataTableColumns<CycleRecord> = [
  { title: '#', key: 'cycle_index', width: 60, align: 'right' },
  {
    title: 'Started At',
    key: 'started_at',
    width: 160,
    render: (row) => formatTime(row.started_at),
  },
  {
    title: 'Duration',
    key: 'duration_ms',
    width: 100,
    render: (row) => formatDuration(row.duration_ms),
  },
  { title: 'Actions', key: 'actions_taken', width: 80, align: 'right' },
  {
    title: 'Errors',
    key: 'errors',
    width: 80,
    align: 'right',
    render: (row) => row.errors > 0
      ? h(NTag, { type: 'error', size: 'small', bordered: false }, () => String(row.errors))
      : h('span', { style: 'color: #999;' }, '0'),
  },
  {
    title: 'Queue Snapshot',
    key: 'queue_snapshot',
    width: 120,
    render: (row) => row.queue_snapshot
      ? h(NButton, { size: 'tiny', text: true, type: 'info', onClick: () => showJson('Queue Snapshot', row.queue_snapshot) }, () => 'View')
      : h('span', { style: 'color: #999;' }, '—'),
  },
  {
    title: 'Error Details',
    key: 'error_details',
    width: 120,
    render: (row) => row.error_details
      ? h(NButton, { size: 'tiny', text: true, type: 'error', onClick: () => showJson('Error Details', row.error_details) }, () => 'View')
      : h('span', { style: 'color: #999;' }, '—'),
  },
];

const eventColumns: DataTableColumns<EventRecord> = [
  {
    title: 'Level',
    key: 'level',
    width: 80,
    render: (row) => h(NTag, { type: getLevelTagType(row.level), size: 'small' }, () => row.level),
  },
  {
    title: 'Category',
    key: 'category',
    width: 120,
  },
  {
    title: 'Message',
    key: 'message',
    ellipsis: { tooltip: true },
  },
  {
    title: 'Time',
    key: 'createdAt',
    width: 160,
    render: (row) => formatTime(row.createdAt),
  },
];

async function loadRun() {
  loading.value = true;
  pageError.value = null;
  try {
    const runId = route.params.runId as string;
    const res = await api.getDispatcherRun(runId);
    if (res.success && res.data) {
      run.value = res.data as RunRecord;
    } else {
      pageError.value = res.error || 'Run not found';
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Failed to load run';
  } finally {
    loading.value = false;
  }
}

async function loadCycles() {
  cyclesLoading.value = true;
  try {
    const runId = route.params.runId as string;
    const res = await api.getDispatcherRunCycles(runId);
    if (res.success && Array.isArray(res.data)) {
      cycles.value = res.data as CycleRecord[];
    }
  } catch {
    // ignore
  } finally {
    cyclesLoading.value = false;
  }
}

async function loadEvents() {
  eventsLoading.value = true;
  try {
    const runId = route.params.runId as string;
    const res = await api.getDispatcherRunEvents(runId, {
      level: eventLevelFilter.value || undefined,
      limit: eventsPageSize,
      offset: (eventsPage.value - 1) * eventsPageSize,
    });
    if (res.success && res.data) {
      const data = res.data as { events: EventRecord[]; total: number };
      events.value = data.events;
      eventsTotal.value = data.total;
    }
  } catch {
    // ignore
  } finally {
    eventsLoading.value = false;
  }
}

watch(eventLevelFilter, () => {
  eventsPage.value = 1;
  loadEvents();
});

onMounted(async () => {
  await loadRun();
  await Promise.all([loadCycles(), loadEvents()]);
});
</script>

<style scoped>
.dispatcher-run-detail {
  display: flex;
  flex-direction: column;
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
</style>
