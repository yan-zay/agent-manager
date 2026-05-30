<template>
  <div class="page-header">
    <h1>Issues</h1>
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
    :row-key="(row: any) => row.id"
    size="small"
    @update:page="onPageChange"
    @update:page-size="onPageSizeChange"
  />
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, h } from 'vue';
import { useRouter } from 'vue-router';
import { NTag } from 'naive-ui';
import IssueFilters from '../components/issues/IssueFilters.vue';
import { useIssuesStore } from '../stores/issues';

const store = useIssuesStore();
const router = useRouter();

const currentPage = ref(1);
const pageSize = ref(20);

const pagination = computed(() => ({
  page: currentPage.value,
  pageSize: pageSize.value,
  itemCount: store.total,
  showSizePicker: true,
  pageSizes: [10, 20, 50],
}));

const columns = [
  { title: '#', key: 'id', width: 60 },
  { title: 'Title', key: 'github_title', ellipsis: { tooltip: true },
    render(row: any) { return row.github_title || `Issue #${row.github_issue_number}`; } },
  { title: 'State', key: 'workflow_state', width: 150,
    render(row: any) {
      const colorMap: Record<string, string> = {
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
    render(row: any) {
      const colorMap: Record<string, string> = { P0: 'error', P1: 'warning', P2: 'info', P3: 'default' };
      return h(NTag, { bordered: false, size: 'tiny', type: colorMap[row.priority] || 'default' },
        () => row.priority);
    }
  },
  { title: 'Claimed', key: 'claimed_by', width: 100,
    render(row: any) { return row.claimed_by || '-'; } },
];

const currentFilters = ref({} as Record<string, string>);

function loadCurrentPage() {
  store.loadIssues({
    ...currentFilters.value,
    page: currentPage.value,
    limit: pageSize.value,
  });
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

onMounted(() => {
  loadCurrentPage();
});
</script>
