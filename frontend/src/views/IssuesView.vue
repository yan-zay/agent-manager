<template>
  <div class="page-header">
    <h1>Issues</h1>
    <n-select
      v-model:value="projectsStore.currentProjectId"
      :options="projectsStore.projectOptions"
      style="width: 220px"
      size="small"
      @update:value="onProjectChange"
    />
  </div>

  <IssueFilters @search="onSearch" style="margin-bottom:16px" />

  <div v-if="store.error" class="error-state">
    <n-alert type="error" :title="store.error" />
  </div>

  <div v-else-if="!store.isLoading && store.issues.length === 0" class="empty-state">
    <div class="icon">📋</div>
    <p>暂无 Issues</p>
    <p style="font-size:12px; margin-top:8px">等待 D-dispatcher 从 GitHub 同步</p>
  </div>

  <n-data-table
    v-else
    :columns="columns"
    :data="store.issues"
    :loading="store.isLoading"
    :pagination="pagination"
    :row-key="(row: IssueRow) => row.id"
    :row-props="rowProps"
    size="small"
    @update:page="onPageChange"
    @update:page-size="onPageSizeChange"
  />
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, h } from 'vue';
import { useRouter } from 'vue-router';
import { NButton, NTag } from 'naive-ui';
import type { DataTableColumns, TagProps } from 'naive-ui';
import IssueFilters from '../components/issues/IssueFilters.vue';
import { useIssuesStore, type IssueRow } from '../stores/issues';
import { useProjectsStore } from '../stores/projects';
import { useSocket } from '../composables/useSocket';

const store = useIssuesStore();
const projectsStore = useProjectsStore();
const router = useRouter();
const socket = useSocket();

const currentPage = ref(1);
const pageSize = ref(20);
type TagType = NonNullable<TagProps['type']>;

const pagination = computed(() => ({
  page: currentPage.value,
  pageSize: pageSize.value,
  itemCount: store.total,
  showSizePicker: true,
  pageSizes: [10, 20, 50],
}));

const columns: DataTableColumns<IssueRow> = [
  { title: '#', key: 'id', width: 60 },
  { title: 'Title', key: 'github_title', ellipsis: { tooltip: true },
    render(row) { return row.github_title || `Issue #${row.github_issue_number}`; } },
  { title: 'State', key: 'workflow_state', width: 150,
    render(row) {
      const colorMap: Record<string, TagType> = {
        'ready_dev': 'info', 'ready_review': 'info', 'dev_ing': 'info', 'review_ing': 'info',
        'changes_requested': 'warning', 'waiting_merge': 'success',
        'completed': 'default', 'blocked': 'error', 'cancelled': 'default', 'new': 'default',
      };
      return h(NTag, { bordered: false, size: 'tiny', type: colorMap[row.workflow_state] || 'default' },
        () => row.workflow_state);
    }
  },
  { title: 'Type', key: 'issue_type', width: 80 },
  { title: 'Priority', key: 'priority', width: 80,
    render(row) {
      const colorMap: Record<string, TagType> = { P0: 'error', P1: 'warning', P2: 'info', P3: 'default' };
      return h(NTag, { bordered: false, size: 'tiny', type: colorMap[row.priority] || 'default' },
        () => row.priority);
    }
  },
  { title: 'Claimed', key: 'claimed_by', width: 100,
    render(row) { return row.claimed_by || '-'; } },
  { title: '', key: 'actions', width: 90,
    render(row) {
      return h(NButton, {
        text: true,
        type: 'primary',
        size: 'tiny',
        onClick: (event: MouseEvent) => {
          event.stopPropagation();
          router.push(`/issues/${row.id}`);
        },
      }, () => 'Details');
    }
  },
];

const currentFilters = ref({} as Record<string, string>);

function loadCurrentPage() {
  store.loadIssues({
    ...currentFilters.value,
    ...(projectsStore.currentProjectId ? { project_id: projectsStore.currentProjectId } : {}),
    page: currentPage.value,
    limit: pageSize.value,
  });
}

function onProjectChange(projectId: string) {
  projectsStore.setCurrentProjectId(projectId);
  currentPage.value = 1;
  loadCurrentPage();
}

function onSearch(filters: Record<string, string>) {
  currentFilters.value = filters;
  currentPage.value = 1;
  loadCurrentPage();
}

function onPageChange(page: number) {
  currentPage.value = page;
  loadCurrentPage();
}

function onPageSizeChange(size: number) {
  pageSize.value = size;
  currentPage.value = 1;
  loadCurrentPage();
}

function rowProps(row: IssueRow) {
  return {
    style: 'cursor:pointer',
    onClick: () => router.push(`/issues/${row.id}`),
  };
}

function handleIssueChanged() {
  loadCurrentPage();
}

onMounted(async () => {
  await projectsStore.loadProjects();
  loadCurrentPage();
  socket.connect();
  socket.onEvent('issue:changed', handleIssueChanged);
});

onUnmounted(() => {
  socket.offEvent('issue:changed', handleIssueChanged);
  socket.disconnect();
});
</script>
