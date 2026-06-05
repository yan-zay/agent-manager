import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useApi } from '../composables/useApi';

export interface WorkerSummary {
  workerId: string;
  role: string;
  index: string;
  status: string;
  managed: boolean;
  pid: number | null;
  startedAt: string | null;
  lastHeartbeat: string | null;
  currentIssueId: number | null;
}

export const useWorkersStore = defineStore('workers', () => {
  const workers = ref<WorkerSummary[]>([]);
  const isLoading = ref(false);
  const error = ref<string | null>(null);
  const api = useApi();

  async function loadWorkers() {
    isLoading.value = true;
    error.value = null;
    try {
      const res = await api.getWorkers();
      if (res.success) workers.value = (res.data as WorkerSummary[]) || [];
      else error.value = res.error || 'Failed';
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      isLoading.value = false;
    }
  }

  async function startWorker(role: string, projectId: string) {
    const res = await api.startWorker(role, projectId);
    if (res.success) await loadWorkers();
    else error.value = res.error || 'Failed to start worker';
    return res;
  }

  async function stopWorker(workerId: string) {
    const res = await api.stopWorker(workerId);
    if (res.success) await loadWorkers();
    else error.value = res.error || 'Failed to stop worker';
    return res;
  }

  async function restartWorker(workerId: string) {
    const res = await api.restartWorker(workerId);
    if (res.success) await loadWorkers();
    else error.value = res.error || 'Failed to restart worker';
    return res;
  }

  return { workers, isLoading, error, loadWorkers, startWorker, stopWorker, restartWorker };
});
