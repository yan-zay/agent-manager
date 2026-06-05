import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useApi } from '../composables/useApi';
import { useSocket } from '../composables/useSocket';
import type { IssueLogRow } from './issues';
import type { WorkerSummary } from './workers';

interface DashboardState {
  projectId: string;
  states: Array<{ workflow_state: string; cnt: number }>;
  dispatcherRunning: boolean;
  recentEvents: IssueLogRow[];
  workers: WorkerSummary[];
  isLoading: boolean;
  error: string | null;
}

export const useDashboardStore = defineStore('dashboard', () => {
  const state = ref<DashboardState>({
    projectId: '',
    states: [],
    dispatcherRunning: false,
    recentEvents: [],
    workers: [],
    isLoading: false,
    error: null,
  });

  const api = useApi();
  const socket = useSocket();
  let subscribedProject: string | null = null;
  let isSubscribed = false;
  let loadGeneration = 0;

  async function loadSummary() {
    if (!state.value.projectId) return;
    state.value.isLoading = true;
    state.value.error = null;
    try {
      const res = await api.getDashboardSummary(state.value.projectId);
      if (res.success) {
        const data = res.data as Record<string, unknown>;
        state.value.states = (data.states as DashboardState['states']) || [];
        state.value.dispatcherRunning = (data.dispatcherRunning as boolean) || false;
      } else {
        state.value.error = res.error || 'Failed to load dashboard';
      }
    } catch (err) {
      state.value.error = err instanceof Error ? err.message : String(err);
    } finally {
      state.value.isLoading = false;
    }
  }

  async function loadEvents() {
    if (!state.value.projectId) return;
    try {
      const res = await api.getRecentEvents(state.value.projectId);
      if (res.success) state.value.recentEvents = (res.data as IssueLogRow[]) || [];
    } catch {
      // Non-critical: dashboard still usable without events
    }
  }

  async function loadWorkers() {
    if (!state.value.projectId) return;
    try {
      const res = await api.getWorkerSummary(state.value.projectId);
      if (res.success) {
        const data = res.data as Record<string, unknown>;
        state.value.workers = (data.workers as WorkerSummary[]) || [];
        state.value.dispatcherRunning = (data.dispatcherRunning as boolean) || false;
      }
    } catch {
      // Non-critical: dashboard still usable without worker data
    }
  }

  async function loadAll() {
    await Promise.all([loadSummary(), loadEvents(), loadWorkers()]);
  }

  function setProject(projectId: string) {
    if (!projectId || projectId === state.value.projectId) return;
    const previousProject = state.value.projectId;
    const gen = ++loadGeneration;
    state.value.projectId = projectId;
    void loadAll().then(() => {
      if (gen !== loadGeneration) return; // stale — a newer setProject superseded us
    });

    if (subscribedProject) {
      if (previousProject) socket.subscribe('dashboard:unsubscribe', { projectId: previousProject });
      socket.subscribe('dashboard:subscribe', { projectId });
      subscribedProject = projectId;
    }
  }

  const handleDashboardUpdate = (...args: unknown[]) => {
    const payload = args[0] as Partial<DashboardState> & { projectId?: string };
    if (payload.projectId && payload.projectId !== state.value.projectId) return;

    state.value.states = payload.states || [];
    state.value.workers = (payload.workers as WorkerSummary[]) || [];
    state.value.dispatcherRunning = Boolean(payload.dispatcherRunning);
    state.value.isLoading = false;
    state.value.error = null;
  };

  const handleDashboardEvents = (...args: unknown[]) => {
    const payload = args[0] as { projectId?: string; events?: unknown[] };
    if (payload.projectId && payload.projectId !== state.value.projectId) return;
    state.value.recentEvents = (payload.events as IssueLogRow[]) || [];
  };

  const handleDashboardError = (...args: unknown[]) => {
    const payload = args[0] as { message?: string };
    state.value.error = payload.message || 'Dashboard realtime update failed';
  };

  function subscribeRealtime() {
    if (!state.value.projectId) return;
    if (isSubscribed) return;
    isSubscribed = true;
    socket.connect();
    socket.onEvent('dashboard:update', handleDashboardUpdate);
    socket.onEvent('dashboard:events', handleDashboardEvents);
    socket.onEvent('dashboard:error', handleDashboardError);
    socket.subscribe('dashboard:subscribe', { projectId: state.value.projectId });
    subscribedProject = state.value.projectId;
  }

  function unsubscribeRealtime() {
    if (subscribedProject) {
      socket.subscribe('dashboard:unsubscribe', { projectId: subscribedProject });
    }
    socket.offEvent('dashboard:update', handleDashboardUpdate);
    socket.offEvent('dashboard:events', handleDashboardEvents);
    socket.offEvent('dashboard:error', handleDashboardError);
    socket.disconnect();
    subscribedProject = null;
    isSubscribed = false;
  }

  return {
    state,
    loadSummary,
    loadEvents,
    loadWorkers,
    loadAll,
    setProject,
    subscribeRealtime,
    unsubscribeRealtime,
  };
});
