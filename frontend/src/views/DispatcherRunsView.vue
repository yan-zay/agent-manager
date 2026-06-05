<template>
  <div class="dispatcher-runs-view">
    <div class="page-header">
      <n-space align="center">
        <n-button text @click="$router.push('/dispatcher')">
          ← Back to Dispatcher
        </n-button>
        <h1>Dispatcher Runs</h1>
      </n-space>
      <n-space align="center">
        <n-select
          v-model:value="statusFilter"
          :options="statusOptions"
          placeholder="All statuses"
          clearable
          style="width: 160px;"
          size="small"
        />
      </n-space>
    </div>

    <n-alert v-if="pageError" type="error" style="margin-top: 16px;">
      {{ pageError }}
    </n-alert>

    <n-data-table
      :columns="columns"
      :data="runs"
      :loading="loading"
      :row-key="(row: RunRecord) => row.run_id"
      :row-props="rowProps"
      size="small"
      style="margin-top: 16px;"
    />

    <n-space justify="end" style="margin-top: 12px;">
      <n-text depth="3" style="font-size: 12px;">
        Total: {{ total }}
      </n-text>
      <n-pagination
        v-model:page="currentPage"
        :page-size="pageSize"
        :item-count="total"
        :page-slot="7"
        size="small"
        @update:page="onPageChange"
      />
    </n-space>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, watch, h } from 'vue';
import { useRouter } from 'vue-router';
import { NButton, NTag, NText } from 'naive-ui';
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

const router = useRouter();
const api = useApi();

const runs = ref<RunRecord[]>([]);
const total = ref(0);
const loading = ref(false);
const pageError = ref<string | null>(null);
const statusFilter = ref<string | null>(null);
const currentPage = ref(1);
const pageSize = 20;

const statusOptions = [
  { label: 'Running', value: 'running' },
  { label: 'Stopped', value: 'stopped' },
  { label: 'Failed', value: 'failed' },
];

function getStatusTagType(status: string): 'success' | 'error' | 'default' {
  if (status === 'running') return 'success';
  if (status === 'failed') return 'error';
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

const columns: DataTableColumns<RunRecord> = [
  {
    title: 'Run ID',
    key: 'run_id',
    width: 180,
    render: (row) => h(NText, { code: true, style: 'font-size: 11px;' }, () => row.run_id.slice(0, 12) + '...'),
  },
  {
    title: 'Project',
    key: 'project_id',
    width: 80,
    render: (row) => h(NTag, { size: 'small', bordered: false }, () => row.project_id),
  },
  {
    title: 'Status',
    key: 'status',
    width: 90,
    render: (row) => h(NTag, { type: getStatusTagType(row.status), size: 'small' }, () => row.status),
  },
  {
    title: 'Started At',
    key: 'started_at',
    width: 160,
    render: (row) => formatTime(row.started_at),
  },
  {
    title: 'Stopped At',
    key: 'stopped_at',
    width: 160,
    render: (row) => formatTime(row.stopped_at),
  },
  {
    title: 'Duration',
    key: 'duration_ms',
    width: 100,
    render: (row) => formatDuration(row.duration_ms),
  },
  {
    title: 'Cycles',
    key: 'cycle_count',
    width: 70,
    align: 'right',
  },
  {
    title: 'Actions',
    key: 'action_count',
    width: 70,
    align: 'right',
  },
  {
    title: 'Errors',
    key: 'error_count',
    width: 70,
    align: 'right',
    render: (row) => row.error_count > 0
      ? h(NTag, { type: 'error', size: 'small', bordered: false }, () => String(row.error_count))
      : h('span', { style: 'color: #999;' }, '0'),
  },
  {
    title: 'Action',
    key: 'action',
    width: 80,
    render: (row) => h(
      NButton,
      { size: 'small', text: true, type: 'primary', onClick: () => goToDetail(row.run_id) },
      () => 'View'
    ),
  },
];

const rowProps = (row: RunRecord) => ({
  style: 'cursor: pointer;',
  onClick: (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('.n-button')) return;
    goToDetail(row.run_id);
  },
});

function goToDetail(runId: string) {
  router.push(`/dispatcher/runs/${runId}`);
}

function onPageChange(page: number) {
  currentPage.value = page;
  loadRuns();
}

async function loadRuns() {
  loading.value = true;
  pageError.value = null;
  try {
    const res = await api.getDispatcherRuns({
      status: statusFilter.value || undefined,
      limit: pageSize,
      offset: (currentPage.value - 1) * pageSize,
    });
    if (res.success && res.data) {
      const data = res.data as { runs: RunRecord[]; total: number };
      runs.value = data.runs;
      total.value = data.total;
    } else {
      pageError.value = res.error || 'Failed to load runs';
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Failed to load runs';
  } finally {
    loading.value = false;
  }
}

watch(statusFilter, () => {
  currentPage.value = 1;
  loadRuns();
});

onMounted(() => {
  loadRuns();
});
</script>

<style scoped>
.dispatcher-runs-view {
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
