interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  meta?: { page?: number; limit?: number; total?: number };
}

const BASE = '/api/v1';

async function request<T>(url: string, options?: RequestInit): Promise<ApiResponse<T>> {
  const res = await fetch(`${BASE}${url}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const payload = await res.json().catch(() => null);
  if (payload) return payload;
  return {
    success: false,
    error: res.ok ? 'Empty response' : `HTTP ${res.status}`,
  };
}

export function useApi() {
  return {
    getDashboardSummary: (projectId: string) => request(`/dashboard/summary?${new URLSearchParams({ project_id: projectId }).toString()}`),
    getRecentEvents: (projectId: string, limit = 20) =>
      request(`/dashboard/recent-events?${new URLSearchParams({ project_id: projectId, limit: String(limit) }).toString()}`),
    getWorkerSummary: (projectId: string) => request(`/dashboard/worker-summary?${new URLSearchParams({ project_id: projectId }).toString()}`),

    getIssues: (params: Record<string, string | number>) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => { if (v) qs.set(k, String(v)); });
      return request(`/issues?${qs.toString()}`);
    },
    getIssue: (id: number) => request(`/issues/${id}`),
    getIssueLogs: (id: number) => request(`/issues/${id}/logs`),
    getIssueTransitions: (id: number) => request(`/issues/${id}/transitions`),
    transitionIssue: (id: number, toState: string) =>
      request(`/issues/${id}/transition`, { method: 'POST', body: JSON.stringify({ to_state: toState }) }),

    getWorkers: () => request('/workers'),
    startWorker: (role: string, projectId: string) =>
      request(`/workers/${role}/start`, { method: 'POST', body: JSON.stringify({ project_id: projectId }) }),
    stopWorker: (workerId: string) => request(`/workers/${workerId}/stop`, { method: 'POST' }),
    restartWorker: (workerId: string) => request(`/workers/${workerId}/restart`, { method: 'POST' }),

    getLogFiles: () => request('/logs/files'),
    getLogWorkers: () => request('/logs/workers'),

    getProjects: () => request('/projects'),
    getProject: (id: string) => request(`/projects/${id}`),

    getRequirements: () => request('/requirements'),
    getRequirement: (name: string) => request(`/requirements/${encodeURIComponent(name)}`),
    createRequirement: (title: string, content: string) =>
      request('/requirements', { method: 'POST', body: JSON.stringify({ title, content }) }),

    getSettingsStatus: () => request('/settings/status'),

    health: () => fetch('/api/health').then(r => r.json()),
  };
}
