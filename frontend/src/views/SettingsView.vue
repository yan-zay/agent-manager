<template>
  <div>
    <div class="page-header">
      <h1>Settings</h1>
    </div>

    <n-spin :show="loading">
      <div v-if="error" class="error-state">
        <n-alert type="error" :title="error" />
      </div>

      <template v-else>
        <n-card title="Runtime" size="small" style="margin-bottom:16px">
          <n-descriptions :column="1" size="small" bordered>
            <n-descriptions-item label="Manager Root">{{ status?.managerRoot || '-' }}</n-descriptions-item>
            <n-descriptions-item label="AI-Factory Root">{{ status?.aiFactoryRoot || '-' }}</n-descriptions-item>
            <n-descriptions-item label="Backend">{{ status?.backendUrl || '-' }}</n-descriptions-item>
            <n-descriptions-item label="Frontend">{{ frontendUrl }}</n-descriptions-item>
            <n-descriptions-item label="Default Project">{{ status?.defaultProjectId || '-' }}</n-descriptions-item>
          </n-descriptions>
        </n-card>

        <n-card title="Health Checks" size="small" style="margin-bottom:16px">
          <n-data-table :columns="checkColumns" :data="status?.checks || []" size="small" />
        </n-card>

        <n-card title="Projects" size="small">
          <n-data-table :columns="projectColumns" :data="status?.projects || []" size="small" />
        </n-card>
      </template>
    </n-spin>
  </div>
</template>

<script setup lang="ts">
import { h, onMounted, ref } from 'vue';
import { NTag } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { useApi } from '../composables/useApi';

interface CheckResult {
  key: string;
  label: string;
  ok: boolean;
  value?: string | number | boolean;
  message?: string;
}

interface ProjectStatus {
  project_id: string;
  display_name?: string;
  github_repo?: string;
  default_branch?: string;
}

interface SettingsStatus {
  managerRoot: string;
  aiFactoryRoot: string;
  backendUrl: string;
  defaultProjectId: string;
  ok: boolean;
  checks: CheckResult[];
  projects: ProjectStatus[];
}

const api = useApi();
const loading = ref(false);
const error = ref<string | null>(null);
const status = ref<SettingsStatus | null>(null);

const frontendUrl = window.location.origin;

const checkColumns: DataTableColumns<CheckResult> = [
  { title: 'Check', key: 'label', width: 220 },
  {
    title: 'Status',
    key: 'ok',
    width: 100,
    render(row) {
      return h(NTag, {
        type: row.ok ? 'success' : 'error',
        bordered: false,
        size: 'tiny',
      }, () => row.ok ? 'OK' : 'Fail');
    },
  },
  {
    title: 'Value',
    key: 'value',
    ellipsis: { tooltip: true },
    render(row) {
      return row.value === undefined ? '-' : String(row.value);
    },
  },
  {
    title: 'Message',
    key: 'message',
    ellipsis: { tooltip: true },
    render(row) {
      return row.message || '-';
    },
  },
];

const projectColumns: DataTableColumns<ProjectStatus> = [
  { title: 'Project', key: 'project_id', width: 120 },
  { title: 'Name', key: 'display_name', ellipsis: { tooltip: true } },
  { title: 'Repository', key: 'github_repo', ellipsis: { tooltip: true } },
  { title: 'Branch', key: 'default_branch', width: 120 },
];

async function loadStatus() {
  loading.value = true;
  error.value = null;
  try {
    const res = await api.getSettingsStatus();
    if (res.success) {
      status.value = res.data as SettingsStatus;
    } else {
      error.value = res.error || 'Failed to load settings status';
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

onMounted(loadStatus);
</script>
