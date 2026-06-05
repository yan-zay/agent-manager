<template>
  <div>
    <div class="page-header">
      <h1>Preflight Check</h1>
      <n-space align="center">
        <n-select
          v-model:value="selectedProject"
          :options="projectsStore.projectOptions"
          style="width: 200px"
          size="small"
          @update:value="onProjectChange"
        />
        <n-button
          type="primary"
          size="small"
          :loading="isRunning"
          @click="runChecks"
        >
          Run Checks
        </n-button>
      </n-space>
    </div>

    <!-- Blocking failure alert -->
    <n-alert
      v-if="hasBlockingFailure"
      title="Blocking Issues Detected"
      type="error"
      :bordered="false"
      style="margin-bottom: 16px"
    >
      One or more critical checks failed. The dispatcher cannot start until these are resolved.
    </n-alert>

    <!-- Summary cards -->
    <n-grid cols="1 m:3" responsive="screen" x-gap="12" y-gap="12" style="margin-bottom: 16px">
      <n-grid-item>
        <n-card size="small">
          <n-statistic label="Passed">
            <template #default>
              <n-text type="success" style="font-size: 24px; font-weight: 600">
                {{ summary.pass }}
              </n-text>
            </template>
          </n-statistic>
        </n-card>
      </n-grid-item>
      <n-grid-item>
        <n-card size="small">
          <n-statistic label="Warnings">
            <template #default>
              <n-text type="warning" style="font-size: 24px; font-weight: 600">
                {{ summary.warn }}
              </n-text>
            </template>
          </n-statistic>
        </n-card>
      </n-grid-item>
      <n-grid-item>
        <n-card size="small">
          <n-statistic label="Failed">
            <template #default>
              <n-text type="error" style="font-size: 24px; font-weight: 600">
                {{ summary.fail }}
              </n-text>
            </template>
          </n-statistic>
        </n-card>
      </n-grid-item>
    </n-grid>

    <!-- Results table -->
    <n-spin :show="isRunning">
      <n-data-table
        :columns="columns"
        :data="results"
        :bordered="false"
        :single-line="false"
        size="small"
        :pagination="false"
      />
    </n-spin>

    <!-- Last checked timestamp -->
    <div v-if="checkedAt" class="checked-at">
      Last checked: {{ formatTime(checkedAt) }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, h } from 'vue';
import { NTag, NText, useMessage } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { useProjectsStore } from '../stores/projects';
import { useApi } from '../composables/useApi';

interface PreflightCheck {
  id: string;
  name: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  suggestion?: string;
  blocking: boolean;
  checked_at: string;
}

const projectsStore = useProjectsStore();
const api = useApi();
const message = useMessage();

const selectedProject = ref(projectsStore.currentProjectId);
const results = ref<PreflightCheck[]>([]);
const isRunning = ref(false);
const checkedAt = ref<string | null>(null);

watch(() => projectsStore.currentProjectId, (v) => {
  selectedProject.value = v;
});

const summary = computed(() => {
  const pass = results.value.filter(r => r.status === 'pass').length;
  const warn = results.value.filter(r => r.status === 'warn').length;
  const fail = results.value.filter(r => r.status === 'fail').length;
  return { pass, warn, fail };
});

const hasBlockingFailure = computed(() =>
  results.value.some(r => r.status === 'fail' && r.blocking)
);

const statusColorMap: Record<string, 'success' | 'warning' | 'error'> = {
  pass: 'success',
  warn: 'warning',
  fail: 'error',
};

const statusIconMap: Record<string, string> = {
  pass: '✓',
  warn: '⚠',
  fail: '✗',
};

const columns: DataTableColumns<PreflightCheck> = [
  {
    title: 'Status',
    key: 'status',
    width: 80,
    render(row) {
      return h(NTag, {
        type: statusColorMap[row.status],
        size: 'small',
        bordered: false,
      }, { default: () => `${statusIconMap[row.status]} ${row.status}` });
    },
  },
  {
    title: 'Check',
    key: 'name',
    width: 180,
    render(row) {
      return h('span', { style: 'font-weight: 500' }, row.name);
    },
  },
  {
    title: 'Message',
    key: 'message',
  },
  {
    title: 'Suggestion',
    key: 'suggestion',
    render(row) {
      if (!row.suggestion) return h('span', { style: 'color: #94a3b8' }, '—');
      return h('span', { style: 'color: #f59e0b' }, row.suggestion);
    },
  },
  {
    title: 'Blocking',
    key: 'blocking',
    width: 90,
    render(row) {
      if (!row.blocking) return null;
      return h(NTag, {
        type: 'error',
        size: 'tiny',
        bordered: false,
      }, { default: () => 'Yes' });
    },
  },
];

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { hour12: false });
}

function onProjectChange(value: string) {
  projectsStore.setCurrentProjectId(value);
  results.value = [];
  checkedAt.value = null;
}

async function loadCached() {
  try {
    const res = await api.getPreflightResults();
    if (res.success && res.data) {
      const data = res.data as { results: PreflightCheck[]; checked_at: string | null };
      results.value = data.results || [];
      checkedAt.value = data.checked_at;
    }
  } catch {
    // ignore — no cached results yet
  }
}

async function runChecks() {
  if (!projectsStore.currentProjectId) {
    message.warning('Select a project first');
    return;
  }

  isRunning.value = true;
  try {
    const res = await api.runPreflight(projectsStore.currentProjectId);
    if (res.success && res.data) {
      const data = res.data as { results: PreflightCheck[]; checked_at: string | null };
      results.value = data.results || [];
      checkedAt.value = data.checked_at;

      const { pass, fail } = summary.value;
      if (fail === 0) {
        message.success(`All ${pass} checks passed`);
      } else {
        message.warning(`${fail} check(s) failed`);
      }
    } else {
      message.error(res.error || 'Failed to run preflight checks');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Failed to run preflight checks');
  } finally {
    isRunning.value = false;
  }
}

onMounted(async () => {
  await projectsStore.loadProjects();
  await loadCached();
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
  font-weight: 600;
}

.checked-at {
  margin-top: 12px;
  font-size: 12px;
  color: #64748b;
  text-align: right;
}
</style>
