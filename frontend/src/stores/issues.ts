import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useApi } from '../composables/useApi';

export interface IssueRow {
  id: number;
  project_id: string;
  github_repo: string;
  github_issue_number: number;
  github_title: string;
  github_state: string | null;
  github_labels_json: string | null;
  github_assignees_json: string | null;
  github_updated_at: string | null;
  workflow_state: string;
  issue_type: string;
  priority: string;
  risk_level: string;
  claimed_by: string | null;
  claimed_by_role: string | null;
  claim_expires_at: string | null;
  claim_heartbeat_at: string | null;
  current_pr_number: number | null;
  current_pr_url: string | null;
  conflict_group: string | null;
  attempt_count: number;
  max_attempts: number;
  last_error: string | null;
  result_summary: string | null;
  created_at: string;
  updated_at: string;
}

export interface IssueLogRow {
  id: number;
  issue_id: number | null;
  project_id: string;
  github_repo: string;
  github_issue_number: number;
  event_type: string;
  from_state: string | null;
  to_state: string | null;
  actor_role: string | null;
  actor_name: string | null;
  message: string | null;
  created_at: string;
}

export const useIssuesStore = defineStore('issues', () => {
  const issues = ref<IssueRow[]>([]);
  const total = ref(0);
  const currentIssue = ref<IssueRow | null>(null);
  const issueLogs = ref<IssueLogRow[]>([]);
  let loadingCount = 0;
  const isLoading = ref(false);
  const error = ref<string | null>(null);
  const api = useApi();

  async function loadIssues(params: Record<string, string | number> = {}) {
    loadingCount++;
    isLoading.value = true;
    error.value = null;
    try {
      const res = await api.getIssues({ page: 1, limit: 20, ...params });
      if (res.success) {
        issues.value = (res.data as IssueRow[]) || [];
        total.value = res.meta?.total || 0;
      } else {
        error.value = res.error || 'Failed to load issues';
      }
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      loadingCount--;
      isLoading.value = loadingCount > 0;
    }
  }

  async function loadIssue(id: number) {
    loadingCount++;
    isLoading.value = true;
    error.value = null;
    try {
      const [issueRes, logsRes] = await Promise.all([api.getIssue(id), api.getIssueLogs(id)]);
      if (issueRes.success) currentIssue.value = issueRes.data as IssueRow;
      else error.value = issueRes.error || 'Issue not found';
      if (logsRes.success) issueLogs.value = (logsRes.data as IssueLogRow[]) || [];
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      loadingCount--;
      isLoading.value = loadingCount > 0;
    }
  }

  async function transitionIssue(id: number, toState: string) {
    const res = await api.transitionIssue(id, toState);
    if (res.success) await loadIssue(id);
    return res;
  }

  return { issues, total, currentIssue, issueLogs, isLoading, error, loadIssues, loadIssue, transitionIssue };
});
