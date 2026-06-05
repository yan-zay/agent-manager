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

      <!-- Alerts Summary -->
      <n-card title="Alerts" size="small" style="margin-top: 16px">
        <template #header-extra>
          <n-button text type="primary" @click="$router.push('/alerts')">View All →</n-button>
        </template>
        <n-space :size="16" align="center">
          <n-tag :type="alertSummary.total_open > 0 ? 'warning' : 'success'" size="medium" :bordered="false">
            Open: {{ alertSummary.total_open }}
          </n-tag>
          <n-tag v-if="alertSummary.by_severity.critical > 0" type="error" size="medium" :bordered="false">
            Critical: {{ alertSummary.by_severity.critical }}
          </n-tag>
          <n-tag v-if="alertSummary.by_severity.warn > 0" type="warning" size="medium" :bordered="false">
            Warning: {{ alertSummary.by_severity.warn }}
          </n-tag>
          <n-text v-if="alertSummary.total_open === 0" depth="3" style="font-size: 13px">No open alerts</n-text>
        </n-space>
      </n-card>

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

      <!-- Run History & GitHub Stats Summary -->
      <n-grid cols="1 m:2" responsive="screen" x-gap="16" style="margin-top: 16px;">
        <n-grid-item>
          <n-card title="Last Run" size="small">
            <template #header-extra>
              <n-button text type="primary" size="small" @click="$router.push('/dispatcher/runs')">All Runs →</n-button>
            </template>
            <template v-if="lastRun">
              <n-descriptions bordered :column="2" size="small">
                <n-descriptions-item label="Status">
                  <n-tag :type="lastRun.status === 'running' ? 'success' : lastRun.status === 'failed' ? 'error' : 'default'" size="small">
                    {{ lastRun.status }}
                  </n-tag>
                </n-descriptions-item>
                <n-descriptions-item label="Project">
                  <n-tag size="small">{{ lastRun.project_id }}</n-tag>
                </n-descriptions-item>
                <n-descriptions-item label="Started">
                  {{ formatDispatcherTime(lastRun.started_at) }}
                </n-descriptions-item>
                <n-descriptions-item label="Duration">
                  {{ formatRunDuration(lastRun.duration_ms) }}
                </n-descriptions-item>
                <n-descriptions-item label="Cycles">
                  {{ lastRun.cycle_count }}
                </n-descriptions-item>
                <n-descriptions-item label="Actions / Errors">
                  {{ lastRun.action_count }} / {{ lastRun.error_count }}
                </n-descriptions-item>
              </n-descriptions>
            </template>
            <template v-else>
              <n-text depth="3">No runs recorded yet</n-text>
            </template>
          </n-card>
        </n-grid-item>
        <n-grid-item>
          <n-card title="GitHub API Stats" size="small">
            <template v-if="githubStats">
              <n-descriptions bordered :column="2" size="small">
                <n-descriptions-item label="Total Calls">
                  {{ githubStats.totalCalls }}
                </n-descriptions-item>
                <n-descriptions-item label="Errors">
                  <n-tag :type="githubStats.errorCalls > 0 ? 'error' : 'default'" size="small">
                    {{ githubStats.errorCalls }}
                  </n-tag>
                </n-descriptions-item>
                <n-descriptions-item label="Rate Limit Remaining">
                  <n-tag :type="githubStats.rateLimit && githubStats.rateLimit.remaining < 100 ? 'warning' : 'success'" size="small">
                    {{ githubStats.rateLimit ? githubStats.rateLimit.remaining : '—' }}
                  </n-tag>
                  <n-text v-if="githubStats.rateLimit" depth="3" style="font-size: 11px; margin-left: 4px;">
                    / {{ githubStats.rateLimit.limit }}
                  </n-text>
                </n-descriptions-item>
                <n-descriptions-item label="Last Call">
                  {{ githubStats.lastCallAt ? formatDispatcherTime(githubStats.lastCallAt) : '—' }}
                </n-descriptions-item>
              </n-descriptions>
            </template>
            <template v-else>
              <n-text depth="3">No API calls recorded</n-text>
            </template>
          </n-card>
        </n-grid-item>
      </n-grid>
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

interface RunRecord {
  run_id: string;
  project_id: string;
  status: 'running' | 'stopped' | 'failed';
  started_at: string;
  duration_ms: number | null;
  cycle_count: number;
  action_count: number;
  error_count: number;
}

interface GitHubApiStats {
  totalCalls: number;
  errorCalls: number;
  rateLimit: { limit: number; remaining: number } | null;
  lastCallAt: string | null;
}

interface AlertSummary {
  total_open: number;
  by_severity: { info: number; warn: number; critical: number };
}

const dispatcherStatus = ref<DispatcherStatusSnapshot>({ status: 'stopped', runId: null, cycleCount: 0 });
const queueSnapshot = ref<Record<string, number> | null>(null);
const recentDispatcherEvents = ref<DispatcherEvent[]>([]);
const lastRun = ref<RunRecord | null>(null);
const githubStats = ref<GitHubApiStats | null>(null);
const alertSummary = ref<AlertSummary>({ total_open: 0, by_severity: { info: 0, warn: 0, critical: 0 } });

function formatDispatcherTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
  } catch { return iso; }
}

function formatRunDuration(ms: number | null): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function onProjectChange(projectId: string) {
  projectsStore.setCurrentProjectId(projectId);
  store.setProject(projectId);
}

async function loadDispatcherInfo() {
  try {
    const [statusRes, eventsRes, queueRes, runsRes, statsRes, alertsRes] = await Promise.all([
      api.getDispatcherStatus(),
      api.getDispatcherEvents({ limit: 5 }),
      api.getDispatcherQueue(projectsStore.currentProjectId || undefined),
      api.getDispatcherRuns({ limit: 1 }),
      api.getGitHubStats(),
      api.getAlertSummary(projectsStore.currentProjectId || undefined),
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
    if (runsRes.success && runsRes.data) {
      const runsData = runsRes.data as { runs: RunRecord[]; total: number };
      lastRun.value = runsData.runs.length > 0 ? runsData.runs[0] : null;
    }
    if (statsRes.success && statsRes.data) {
      githubStats.value = statsRes.data as GitHubApiStats;
    }
    if (alertsRes.success && alertsRes.data) {
      alertSummary.value = alertsRes.data as AlertSummary;
    }
  } catch (err) { console.warn('Failed to load dispatcher info:', err); }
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
