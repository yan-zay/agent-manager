<template>
  <div>
    <div class="page-header">
      <h1>Alerts</h1>
      <n-space align="center">
        <n-select
          v-model:value="selectedProject"
          :options="projectsStore.projectOptions"
          style="width: 200px"
          size="small"
          @update:value="onProjectChange"
        />
        <n-button size="small" :loading="isRechecking" @click="handleRecheck">Recheck</n-button>
        <n-button size="small" @click="loadAlerts">Refresh</n-button>
      </n-space>
    </div>

    <!-- Summary cards -->
    <n-grid cols="1 m:4" responsive="screen" x-gap="12" y-gap="12" style="margin-bottom: 16px">
      <n-grid-item>
        <n-card size="small">
          <n-statistic label="Open Alerts" :value="summary.total_open" />
        </n-card>
      </n-grid-item>
      <n-grid-item>
        <n-card size="small">
          <n-statistic label="Critical">
            <template #default>
              <n-text type="error" style="font-size: 24px; font-weight: 600">
                {{ summary.by_severity.critical }}
              </n-text>
            </template>
          </n-statistic>
        </n-card>
      </n-grid-item>
      <n-grid-item>
        <n-card size="small">
          <n-statistic label="Warning">
            <template #default>
              <n-text type="warning" style="font-size: 24px; font-weight: 600">
                {{ summary.by_severity.warn }}
              </n-text>
            </template>
          </n-statistic>
        </n-card>
      </n-grid-item>
      <n-grid-item>
        <n-card size="small">
          <n-statistic label="Info">
            <template #default>
              <n-text type="info" style="font-size: 24px; font-weight: 600">
                {{ summary.by_severity.info }}
              </n-text>
            </template>
          </n-statistic>
        </n-card>
      </n-grid-item>
    </n-grid>

    <!-- Filters -->
    <n-space :size="12" style="margin-bottom: 16px" align="center">
      <n-select
        v-model:value="filters.status"
        placeholder="Status"
        clearable
        :options="statusOptions"
        style="width: 150px"
        size="small"
      />
      <n-select
        v-model:value="filters.severity"
        placeholder="Severity"
        clearable
        :options="severityOptions"
        style="width: 150px"
        size="small"
      />
      <n-select
        v-model:value="filters.category"
        placeholder="Category"
        clearable
        :options="categoryOptions"
        style="width: 180px"
        size="small"
      />
      <n-select
        v-model:value="filters.source"
        placeholder="Source"
        clearable
        :options="sourceOptions"
        style="width: 150px"
        size="small"
      />
    </n-space>

    <n-alert v-if="pageError" type="error" closable style="margin-bottom: 12px" @close="pageError = null">
      {{ pageError }}
    </n-alert>

    <n-spin :show="isLoading">
      <n-data-table
        :columns="columns"
        :data="alerts"
        :bordered="false"
        :single-line="false"
        size="small"
        :pagination="pagination"
        remote
        @update:page="onPageChange"
        @update:page-size="onPageSizeChange"
      />
    </n-spin>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, h } from 'vue';
import { NTag, NButton, NSpace, NText, useMessage } from 'naive-ui';
import type { DataTableColumns, PaginationProps } from 'naive-ui';
import { useProjectsStore } from '../stores/projects';
import { useApi } from '../composables/useApi';

interface Alert {
  id: number;
  project_id: string;
  issue_id: number | null;
  worker_id: string | null;
  severity: 'info' | 'warn' | 'critical';
  category: string;
  source: string;
  fingerprint: string | null;
  status: 'open' | 'acknowledged' | 'resolved' | 'ignored';
  title: string;
  message: string;
  created_at: string;
  first_seen_at: string | null;
  last_seen_at: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  acknowledged_by: string | null;
  resolution_note: string | null;
}

interface AlertSummary {
  total_open: number;
  by_severity: { info: number; warn: number; critical: number };
  by_status: { open: number; acknowledged: number; resolved: number };
}

const projectsStore = useProjectsStore();
const api = useApi();
const message = useMessage();

const selectedProject = ref(projectsStore.currentProjectId);
const alerts = ref<Alert[]>([]);
const isLoading = ref(false);
const isRechecking = ref(false);
const pageError = ref<string | null>(null);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);

watch(() => projectsStore.currentProjectId, (v) => {
  selectedProject.value = v;
});

const summary = ref<AlertSummary>({
  total_open: 0,
  by_severity: { info: 0, warn: 0, critical: 0 },
  by_status: { open: 0, acknowledged: 0, resolved: 0 },
});

const filters = reactive({
  status: null as string | null,
  severity: null as string | null,
  category: null as string | null,
  source: null as string | null,
});

const statusOptions = [
  { label: 'Open', value: 'open' },
  { label: 'Acknowledged', value: 'acknowledged' },
  { label: 'Resolved', value: 'resolved' },
  { label: 'Ignored', value: 'ignored' },
];

const severityOptions = [
  { label: 'Critical', value: 'critical' },
  { label: 'Warning', value: 'warn' },
  { label: 'Info', value: 'info' },
];

const categoryOptions = [
  { label: 'Stuck Issue', value: 'stuck-issue' },
  { label: 'Worker Health', value: 'worker-health' },
  { label: 'Dispatcher', value: 'dispatcher' },
  { label: 'GitHub', value: 'github' },
  { label: 'Config', value: 'config' },
];

const sourceOptions = [
  { label: 'Dispatcher', value: 'dispatcher' },
  { label: 'Recheck', value: 'recheck' },
  { label: 'Manual', value: 'manual' },
];

const severityColorMap: Record<string, 'error' | 'warning' | 'default'> = {
  critical: 'error',
  warn: 'warning',
  info: 'default',
};

const statusColorMap: Record<string, 'error' | 'warning' | 'success' | 'info' | 'default'> = {
  open: 'warning',
  acknowledged: 'info',
  resolved: 'success',
  ignored: 'default',
};

function formatTime(value: string | null): string {
  if (!value) return '-';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

const columns: DataTableColumns<Alert> = [
  {
    title: 'Severity',
    key: 'severity',
    width: 90,
    render(row) {
      return h(NTag, {
        type: severityColorMap[row.severity] || 'default',
        size: 'small',
        bordered: false,
      }, { default: () => row.severity });
    },
  },
  {
    title: 'Category',
    key: 'category',
    width: 120,
  },
  {
    title: 'Source',
    key: 'source',
    width: 90,
    render(row) {
      return h(NTag, { size: 'small', bordered: false }, { default: () => row.source || 'dispatcher' });
    },
  },
  {
    title: 'Title',
    key: 'title',
    ellipsis: { tooltip: true },
  },
  {
    title: 'Status',
    key: 'status',
    width: 120,
    render(row) {
      return h(NTag, {
        type: statusColorMap[row.status] || 'default',
        size: 'small',
        bordered: false,
      }, { default: () => row.status });
    },
  },
  {
    title: 'First Seen',
    key: 'first_seen_at',
    width: 160,
    render(row) {
      return formatTime(row.first_seen_at);
    },
  },
  {
    title: 'Last Seen',
    key: 'last_seen_at',
    width: 160,
    render(row) {
      return formatTime(row.last_seen_at);
    },
  },
  {
    title: 'Ack By',
    key: 'acknowledged_by',
    width: 100,
    render(row) {
      if (row.status === 'acknowledged' && row.acknowledged_by) {
        return row.acknowledged_by;
      }
      return '';
    },
  },
  {
    title: 'Actions',
    key: 'actions',
    width: 220,
    render(row) {
      if (row.status === 'resolved' || row.status === 'ignored') return null;

      const buttons: ReturnType<typeof h>[] = [];

      if (row.status === 'open') {
        buttons.push(
          h(NButton, {
            size: 'tiny',
            type: 'info',
            style: 'margin-right: 6px',
            onClick: () => handleAcknowledge(row.id),
          }, { default: () => 'Ack' })
        );
      }

      buttons.push(
        h(NButton, {
          size: 'tiny',
          type: 'primary',
          style: 'margin-right: 6px',
          onClick: () => handleResolve(row.id),
        }, { default: () => 'Resolve' })
      );

      buttons.push(
        h(NButton, {
          size: 'tiny',
          type: 'warning',
          onClick: () => handleIgnore(row.id),
        }, { default: () => 'Ignore' })
      );

      return h(NSpace, { size: 4 }, { default: () => buttons });
    },
  },
];

const pagination = computed<PaginationProps>(() => ({
  page: page.value,
  pageSize: pageSize.value,
  itemCount: total.value,
  showSizePicker: true,
  pageSizes: [10, 20, 50],
}));

async function loadAlerts() {
  isLoading.value = true;
  pageError.value = null;
  try {
    const params: Record<string, string | number> = {
      limit: pageSize.value,
      offset: (page.value - 1) * pageSize.value,
    };
    if (projectsStore.currentProjectId) params.project_id = projectsStore.currentProjectId;
    if (filters.status) params.status = filters.status;
    if (filters.severity) params.severity = filters.severity;
    if (filters.category) params.category = filters.category;
    if (filters.source) params.source = filters.source;

    const [alertsRes, summaryRes] = await Promise.all([
      api.getAlerts(params),
      api.getAlertSummary(projectsStore.currentProjectId || undefined),
    ]);

    if (alertsRes.success) {
      alerts.value = (alertsRes.data as Alert[]) || [];
      total.value = alertsRes.meta?.total || 0;
    }
    if (summaryRes.success && summaryRes.data) {
      summary.value = summaryRes.data as AlertSummary;
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Failed to load alerts';
  } finally {
    isLoading.value = false;
  }
}

async function handleResolve(id: number) {
  try {
    const res = await api.resolveAlert(id, 'user');
    if (res.success) {
      message.success('Alert resolved');
      await loadAlerts();
    } else {
      message.error(res.error || 'Failed to resolve alert');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed');
  }
}

async function handleAcknowledge(id: number) {
  try {
    const res = await api.acknowledgeAlert(id, 'user');
    if (res.success) {
      message.success('Alert acknowledged');
      await loadAlerts();
    } else {
      message.error(res.error || 'Failed to acknowledge alert');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed');
  }
}

async function handleIgnore(id: number) {
  try {
    const res = await api.ignoreAlert(id);
    if (res.success) {
      message.success('Alert ignored');
      await loadAlerts();
    } else {
      message.error(res.error || 'Failed to ignore alert');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed');
  }
}

async function handleRecheck() {
  if (!projectsStore.currentProjectId) {
    message.warning('Select a project first');
    return;
  }
  isRechecking.value = true;
  try {
    const res = await api.recheckAlerts(projectsStore.currentProjectId);
    if (res.success) {
      const created = (res.data as { created: number })?.created ?? 0;
      message.success(`Recheck complete: ${created} alert(s) generated`);
      await loadAlerts();
    } else {
      message.error(res.error || 'Recheck failed');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Recheck failed');
  } finally {
    isRechecking.value = false;
  }
}

function onProjectChange(value: string) {
  projectsStore.setCurrentProjectId(value);
  page.value = 1;
  loadAlerts();
}

function onPageChange(p: number) {
  page.value = p;
  loadAlerts();
}

function onPageSizeChange(size: number) {
  pageSize.value = size;
  page.value = 1;
  loadAlerts();
}

watch(filters, () => {
  page.value = 1;
  loadAlerts();
}, { deep: true });

onMounted(async () => {
  await projectsStore.loadProjects();
  await loadAlerts();
});
</script>
