<template>
  <div class="page-header">
    <h1>Dashboard</h1>
    <n-space align="center">
      <n-select
        v-model:value="projectsStore.currentProjectId"
        :options="projectsStore.projectOptions"
        style="width: 200px"
        @update:value="onProjectChange"
      />
      <n-tag :type="store.state.dispatcherRunning ? 'success' : 'error'" size="small">
        D: {{ store.state.dispatcherRunning ? 'Online' : 'Offline' }}
      </n-tag>
    </n-space>
  </div>

  <n-spin :show="store.state.isLoading">
    <div v-if="store.state.error" class="error-state">
      <n-alert type="error" :title="store.state.error" />
    </div>

    <div v-else-if="store.state.states.length === 0" class="empty-state">
      <div class="icon">📋</div>
      <p>暂无 Issues 数据</p>
      <p style="font-size: 12px; margin-top: 8px">等待 D-dispatcher 从 GitHub 同步 Issue</p>
    </div>

    <template v-else>
      <n-grid cols="1 m:3" responsive="screen" x-gap="16" y-gap="16">
        <n-grid-item span="2">
          <StatusDistribution :states="store.state.states" />
        </n-grid-item>
        <n-grid-item>
          <WorkerSummaryCard :workers="store.state.workers" />
        </n-grid-item>
      </n-grid>

      <RecentEvents :events="store.state.recentEvents" style="margin-top: 16px" />

      <!-- Dispatcher Quick Info -->
      <n-card title="Dispatcher" size="small" style="margin-top: 16px">
        <template #header-extra>
          <n-button text type="primary" @click="$router.push('/dispatcher')">Open →</n-button>
        </template>
        <n-space vertical :size="8">
          <n-space align="center">
            <n-tag :type="dispatcherStatus.status === 'running' ? 'success' : dispatcherStatus.status === 'paused' ? 'warning' : 'default'" size="small">
              {{ dispatcherStatus.status === 'running' ? 'Running' : dispatcherStatus.status === 'paused' ? 'Paused' : 'Stopped' }}
            </n-tag>
            <n-text v-if="dispatcherStatus.runId" depth="3" style="font-size: 12px;">
              runId: {{ dispatcherStatus.runId }}
            </n-text>
            <n-text v-if="dispatcherStatus.cycleCount > 0" depth="3" style="font-size: 12px;">
              cycles: {{ dispatcherStatus.cycleCount }}
            </n-text>
          </n-space>
          <n-space v-if="queueSnapshot" :size="4" wrap>
            <n-tag v-for="(count, state) in queueSnapshot" :key="state" size="tiny" :bordered="false">
              {{ state }}: {{ count }}
            </n-tag>
          </n-space>
          <n-space v-if="recentDispatcherEvents.length > 0" vertical :size="2" style="margin-top: 4px;">
            <n-text
              v-for="evt in recentDispatcherEvents"
              :key="evt.id || evt.createdAt"
              :type="evt.level === 'error' ? 'error' : evt.level === 'warn' ? 'warning' : 'default'"
              depth="3"
              style="font-size: 11px; font-family: monospace;"
            >
              {{ formatDispatcherTime(evt.createdAt) }} [{{ evt.category }}] {{ evt.message }}
            </n-text>
          </n-space>
        </n-space>
      </n-card>
    </template>
  </n-spin>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import StatusDistribution from '../components/dashboard/StatusDistribution.vue';
import WorkerSummaryCard from '../components/dashboard/WorkerSummaryCard.vue';
import RecentEvents from '../components/dashboard/RecentEvents.vue';
import { useDashboardStore } from '../stores/dashboard';
import { useProjectsStore } from '../stores/projects';
import { useApi } from '../composables/useApi';

const store = useDashboardStore();
const projectsStore = useProjectsStore();
const api = useApi();

interface DispatcherStatusSnapshot {
  status: string;
  runId: string | null;
  cycleCount: number;
}

interface DispatcherEvent {
  id?: number;
  level: string;
  category: string;
  message: string;
  createdAt: string;
}

const dispatcherStatus = ref<DispatcherStatusSnapshot>({ status: 'stopped', runId: null, cycleCount: 0 });
const queueSnapshot = ref<Record<string, number> | null>(null);
const recentDispatcherEvents = ref<DispatcherEvent[]>([]);

function formatDispatcherTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
  } catch { return iso; }
}

function onProjectChange(projectId: string) {
  projectsStore.setCurrentProjectId(projectId);
  store.setProject(projectId);
}

async function loadDispatcherInfo() {
  try {
    const [statusRes, eventsRes, queueRes] = await Promise.all([
      api.getDispatcherStatus(),
      api.getDispatcherEvents({ limit: 5 }),
      api.getDispatcherQueue(projectsStore.currentProjectId || 'ZTSB'),
    ]);
    if (statusRes.success && statusRes.data) {
      dispatcherStatus.value = statusRes.data as DispatcherStatusSnapshot;
    }
    if (eventsRes.success && Array.isArray(eventsRes.data)) {
      recentDispatcherEvents.value = (eventsRes.data as DispatcherEvent[]).reverse();
    }
    if (queueRes.success && queueRes.data) {
      queueSnapshot.value = (queueRes.data as { states: Record<string, number> }).states;
    }
  } catch { /* ignore */ }
}

onMounted(async () => {
  await projectsStore.loadProjects();
  if (projectsStore.currentProjectId) {
    store.setProject(projectsStore.currentProjectId);
  }
  await store.loadAll();
  store.subscribeRealtime();
  await loadDispatcherInfo();
});

onUnmounted(() => {
  store.unsubscribeRealtime();
});
</script>
