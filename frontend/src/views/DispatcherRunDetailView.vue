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
        <!-- Dry-Run Banner -->
        <n-alert
          v-if="run.dry_run"
          title="Dry Run"
          type="warning"
          :bordered="true"
          style="margin-top: 16px;"
        >
          This was a dry-run. No real actions were taken on GitHub or workers.
          All actions shown below are simulated predictions of what would happen.
        </n-alert>

        <!-- Run Summary Card -->
        <n-card title="Run Summary" size="small" style="margin-top: 16px;">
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
            <n-descriptions-item label="Mode">
              <n-tag :type="run.dry_run ? 'warning' : 'success'" size="small">
                {{ run.dry_run ? 'Dry Run' : 'Real Run' }}
              </n-tag>
            </n-descriptions-item>
            <n-descriptions-item label="Duration">
              {{ formatDuration(summary.durationMs) }}
            </n-descriptions-item>
            <n-descriptions-item label="Total Cycles">
              {{ summary.totalCycles }}
            </n-descriptions-item>
            <n-descriptions-item label="Total Actions">
              {{ summary.totalActions }}
            </n-descriptions-item>
            <n-descriptions-item label="Total Errors">
              <n-tag :type="summary.totalErrors > 0 ? 'error' : 'default'" size="small">
                {{ summary.totalErrors }}
              </n-tag>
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
          </n-descriptions>

          <!-- Event Level Counts -->
          <div v-if="eventCountsByLevel.length > 0" style="margin-top: 12px;">
            <n-text depth="3" style="font-size: 12px; margin-right: 8px;">Events by level:</n-text>
            <n-space :size="6" inline>
              <n-tag
                v-for="ec in eventCountsByLevel"
                :key="ec.level"
                :type="getLevelTagType(ec.level)"
                size="small"
              >
                {{ ec.level }}: {{ ec.count }}
              </n-tag>
            </n-space>
          </div>

          <!-- Latest Cycle Info -->
          <div v-if="latestCycle" style="margin-top: 12px;">
            <n-text depth="3" style="font-size: 12px; margin-right: 8px;">Latest cycle:</n-text>
            <n-text>
              #{{ latestCycle.cycle_index }}
              &middot; {{ formatDuration(latestCycle.duration_ms) }}
              &middot; {{ latestCycle.actions_taken }} actions
              <n-tag v-if="latestCycle.errors > 0" type="error" size="small" style="margin-left: 4px;">
                {{ latestCycle.errors }} errors
              </n-tag>
            </n-text>
          </div>
        </n-card>

        <!-- Cycles Table -->
        <n-card title="Cycles" size="small" style="margin-top: 16px;">
          <template #header-extra>
            <n-text depth="3" style="font-size: 12px;">
              Total: {{ cyclesTotal }}
            </n-text>
          </template>

          <n-data-table
            :columns="cycleColumns"
            :data="cycles"
            :loading="cyclesLoading"
            :row-key="(row: CycleRecord) => row.id"
            size="small"
            :max-height="400"
          />

          <n-space justify="end" style="margin-top: 8px;">
            <n-pagination
              v-model:page="cyclesPage"
              :page-size="cyclesPageSize"
              :item-count="cyclesTotal"
              :page-slot="5"
              size="small"
              @update:page="loadCycles"
            />
          </n-space>
        </n-card>

        <!-- Events Timeline -->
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
              <n-select
                v-model:value="eventCategoryFilter"
                :options="categoryOptions"
                placeholder="All categories"
                clearable
                style="width: 180px;"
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
import { NTag, NButton, NModal, NCard, NCode, NAlert } from 'naive-ui';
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
  dry_run: number | boolean;
  created_at: string;
}

interface RunSummary {
  totalCycles: number;
  totalActions: number;
  totalErrors: number;
  durationMs: number | null;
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

interface EventLevelCount {
  level: string;
  count: number;
}

interface RunDetailResponse {
  run: RunRecord;
  summary: RunSummary;
  latestCycle: CycleRecord | null;
  eventCountsByLevel: EventLevelCount[];
}

const route = useRoute();
const api = useApi();

const run = ref<RunRecord | null>(null);
const summary = ref<RunSummary>({ totalCycles: 0, totalActions: 0, totalErrors: 0, durationMs: null });
const latestCycle = ref<CycleRecord | null>(null);
const eventCountsByLevel = ref<EventLevelCount[]>([]);

const cycles = ref<CycleRecord[]>([]);
const cyclesTotal = ref(0);
const cyclesPage = ref(1);
const cyclesPageSize = 20;

const events = ref<EventRecord[]>([]);
const eventsTotal = ref(0);
const eventsPage = ref(1);
const eventsPageSize = 30;

const loading = ref(false);
const cyclesLoading = ref(false);
const eventsLoading = ref(false);
const pageError = ref<string | null>(null);
const eventLevelFilter = ref<string | null>(null);
const eventCategoryFilter = ref<string | null>(null);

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
  { label: 'Stuck Issue', value: 'stuck-issue' },
  { label: 'Worker Health', value: 'worker-health' },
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
    title: 'Time',
    key: 'createdAt',
    width: 160,
    render: (row) => formatTime(row.createdAt),
  },
  {
    title: 'Level',
    key: 'level',
    width: 80,
    render: (row) => h(NTag, { type: getLevelTagType(row.level), size: 'small' }, () => row.level),
  },
  {
    title: 'Category',
    key: 'category',
    width: 140,
  },
  {
    title: 'Message',
    key: 'message',
    ellipsis: { tooltip: true },
  },
  {
    title: '',
    key: 'actions',
    width: 50,
    render: (row) => row.payload
      ? h(NButton, { size: 'tiny', text: true, type: 'info', onClick: () => showJson('Event Payload', row.payload) }, () => '...')
      : null,
  },
];

async function loadRun() {
  loading.value = true;
  pageError.value = null;
  try {
    const runId = route.params.runId as string;
    const res = await api.getDispatcherRun(runId);
    if (res.success && res.data) {
      const data = res.data as RunDetailResponse;
      run.value = data.run;
      summary.value = data.summary;
      latestCycle.value = data.latestCycle;
      eventCountsByLevel.value = data.eventCountsByLevel || [];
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
    const res = await api.getDispatcherRunCycles(runId, {
      limit: cyclesPageSize,
      offset: (cyclesPage.value - 1) * cyclesPageSize,
    });
    if (res.success && res.data) {
      const data = res.data as { cycles: CycleRecord[]; total: number };
      cycles.value = data.cycles;
      cyclesTotal.value = data.total;
    }
  } catch (err) {
    console.warn('Failed to load dispatcher run cycles:', err);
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
      category: eventCategoryFilter.value || undefined,
      limit: eventsPageSize,
      offset: (eventsPage.value - 1) * eventsPageSize,
    });
    if (res.success && res.data) {
      const data = res.data as { events: EventRecord[]; total: number };
      events.value = data.events;
      eventsTotal.value = data.total;
    }
  } catch (err) {
    console.warn('Failed to load dispatcher run events:', err);
  } finally {
    eventsLoading.value = false;
  }
}

watch(eventLevelFilter, () => {
  eventsPage.value = 1;
  loadEvents();
});

watch(eventCategoryFilter, () => {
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
