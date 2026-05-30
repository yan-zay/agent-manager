import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useApi } from '../composables/useApi';

export const useIssuesStore = defineStore('issues', () => {
  const issues = ref<unknown[]>([]);
  const total = ref(0);
  const currentIssue = ref<unknown | null>(null);
  const issueLogs = ref<unknown[]>([]);
  const isLoading = ref(false);
  const error = ref<string | null>(null);
  const api = useApi();

  async function loadIssues(params: Record<string, string | number> = {}) {
    isLoading.value = true;
    error.value = null;
    try {
      const res = await api.getIssues({ page: 1, limit: 20, ...params });
      if (res.success) {
        issues.value = (res.data as unknown[]) || [];
        total.value = res.meta?.total || 0;
      } else {
        error.value = res.error || 'Failed to load issues';
      }
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      isLoading.value = false;
    }
  }

  async function loadIssue(id: number) {
    isLoading.value = true;
    error.value = null;
    try {
      const [issueRes, logsRes] = await Promise.all([api.getIssue(id), api.getIssueLogs(id)]);
      if (issueRes.success) currentIssue.value = issueRes.data;
      else error.value = issueRes.error || 'Issue not found';
      if (logsRes.success) issueLogs.value = (logsRes.data as unknown[]) || [];
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      isLoading.value = false;
    }
  }

  async function transitionIssue(id: number, toState: string) {
    const res = await api.transitionIssue(id, toState);
    if (res.success) await loadIssue(id);
    return res;
  }

  return { issues, total, currentIssue, issueLogs, isLoading, error, loadIssues, loadIssue, transitionIssue };
});
