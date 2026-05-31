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
    </template>
  </n-spin>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import StatusDistribution from '../components/dashboard/StatusDistribution.vue';
import WorkerSummaryCard from '../components/dashboard/WorkerSummaryCard.vue';
import RecentEvents from '../components/dashboard/RecentEvents.vue';
import { useDashboardStore } from '../stores/dashboard';
import { useProjectsStore } from '../stores/projects';

const store = useDashboardStore();
const projectsStore = useProjectsStore();

function onProjectChange(projectId: string) {
  projectsStore.setCurrentProjectId(projectId);
  store.setProject(projectId);
}

onMounted(async () => {
  await projectsStore.loadProjects();
  if (projectsStore.currentProjectId) {
    store.setProject(projectsStore.currentProjectId);
  }
  await store.loadAll();
  store.subscribeRealtime();
});

onUnmounted(() => {
  store.unsubscribeRealtime();
});
</script>
