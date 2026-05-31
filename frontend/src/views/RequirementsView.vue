<template>
  <div>
    <div class="page-header">
      <h1>Requirements</h1>
      <n-button type="primary" size="small" @click="router.push('/requirements/new')">
        New Requirement
      </n-button>
    </div>

    <n-spin :show="loading">
      <div v-if="error">
        <n-alert type="error" :title="error" />
      </div>

      <div v-else-if="files.length === 0" class="empty-state">
        <div class="icon">📝</div>
        <p>暂无需求文件</p>
        <p style="font-size:12px; margin-top:8px">点击上方按钮创建新需求</p>
      </div>

      <n-data-table v-else :columns="columns" :data="files" size="small" :bordered="false" />
    </n-spin>

    <n-modal v-model:show="previewVisible" preset="card" :title="previewTitle" style="width:min(860px, 92vw)">
      <n-spin :show="previewLoading">
        <n-alert v-if="previewError" type="error" :title="previewError" style="margin-bottom:12px" />
        <pre v-else class="preview-content">{{ previewContent }}</pre>
      </n-spin>
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { h, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { NButton } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import dayjs from 'dayjs';
import { useApi } from '../composables/useApi';

interface RequirementFile {
  name: string;
  path: string;
  size: number;
  modifiedAt: string;
}

const router = useRouter();
const api = useApi();
const loading = ref(false);
const error = ref<string | null>(null);
const files = ref<RequirementFile[]>([]);
const previewVisible = ref(false);
const previewLoading = ref(false);
const previewTitle = ref('');
const previewContent = ref('');
const previewError = ref<string | null>(null);

const columns: DataTableColumns<RequirementFile> = [
  {
    title: 'Name',
    key: 'name',
    ellipsis: { tooltip: true },
    render(row) {
      return row.name.replace(/\.md$/, '');
    },
  },
  {
    title: 'Size',
    key: 'size',
    width: 100,
    render(row) {
      if (row.size < 1024) return `${row.size} B`;
      return `${(row.size / 1024).toFixed(1)} KB`;
    },
  },
  {
    title: 'Modified',
    key: 'modifiedAt',
    width: 160,
    render(row) {
      return dayjs(row.modifiedAt).format('YYYY-MM-DD HH:mm');
    },
  },
  {
    title: '',
    key: 'actions',
    width: 80,
    render(row) {
      return h(NButton, {
        size: 'tiny',
        quaternary: true,
        onClick: () => openPreview(row),
      }, () => 'View');
    },
  },
];

async function openPreview(row: RequirementFile) {
  previewVisible.value = true;
  previewLoading.value = true;
  previewTitle.value = row.name;
  previewContent.value = '';
  previewError.value = null;

  try {
    const res = await api.getRequirement(row.name);
    if (res.success) {
      previewContent.value = ((res.data as { content?: string })?.content) || '';
    } else {
      previewError.value = res.error || 'Failed to load requirement';
    }
  } catch (err) {
    previewError.value = err instanceof Error ? err.message : String(err);
  } finally {
    previewLoading.value = false;
  }
}

async function loadFiles() {
  loading.value = true;
  error.value = null;
  try {
    const res = await api.getRequirements();
    if (res.success) {
      files.value = (res.data as RequirementFile[]) || [];
    } else {
      error.value = res.error || 'Failed to load requirements';
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

onMounted(loadFiles);
</script>

<style scoped>
.preview-content {
  max-height: 62vh;
  margin: 0;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace;
  font-size: 13px;
  line-height: 1.6;
}
</style>
