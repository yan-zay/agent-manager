import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useApi } from '../composables/useApi';

interface DashboardState {
  projectId: string;
  states: Array<{ workflow_state: string; cnt: number }>;
  dispatcherRunning: boolean;
  recentEvents: unknown[];
  workers: unknown[];
  isLoading: boolean;
  error: string | null;
}

export const useDashboardStore = defineStore('dashboard', () => {
  const state = ref<DashboardState>({
    projectId: 'ZTSB',
    states: [],
    dispatcherRunning: false,
    recentEvents: [],
    workers: [],
    isLoading: false,
    error: null,
  });

  const api = useApi();

  async function loadSummary() {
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
    try {
      const res = await api.getRecentEvents(state.value.projectId);
      if (res.success) state.value.recentEvents = (res.data as unknown[]) || [];
    } catch {
      // Non-critical: dashboard still usable without events
    }
  }

  async function loadWorkers() {
    try {
      const res = await api.getWorkerSummary(state.value.projectId);
      if (res.success) {
        const data = res.data as Record<string, unknown>;
        state.value.workers = (data.workers as unknown[]) || [];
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
    state.value.projectId = projectId;
    loadAll();
  }

  return { state, loadSummary, loadEvents, loadWorkers, loadAll, setProject };
});
