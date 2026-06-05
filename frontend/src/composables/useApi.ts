interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  meta?: { page?: number; limit?: number; total?: number };
}

const BASE = '/api/v1';

async function request<T>(url: string, options?: RequestInit): Promise<ApiResponse<T>> {
  try {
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
  } catch {
    return { success: false, error: 'Network error' };
  }
}

export function useApi() {
  return {
    getDashboardSummary: (projectId: string) => request(`/dashboard/summary?${new URLSearchParams({ project_id: projectId }).toString()}`),
    getRecentEvents: (projectId: string, limit = 20) =>
      request(`/dashboard/recent-events?${new URLSearchParams({ project_id: projectId, limit: String(limit) }).toString()}`),
    getWorkerSummary: (projectId: string) => request(`/dashboard/worker-summary?${new URLSearchParams({ project_id: projectId }).toString()}`),

    getIssues: (params: Record<string, string | number>) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => { if (v != null && v !== '') qs.set(k, String(v)); });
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
    deleteWorker: (workerId: string) => request(`/workers/${workerId}`, { method: 'DELETE' }),
    batchDeleteWorkers: (workerIds: string[]) =>
      request('/workers/batch-delete', { method: 'POST', body: JSON.stringify({ worker_ids: workerIds }) }),
    getWorkerLogs: (workerId: string, lines?: number) =>
      request(`/workers/${workerId}/logs${lines ? `?lines=${lines}` : ''}`),

    getLogFiles: () => request('/logs/files'),
    getLogWorkers: () => request('/logs/workers'),

    getProjects: () => request('/projects'),
    getProject: (id: string) => request(`/projects/${id}`),

    getRequirements: () => request('/requirements'),
    getRequirement: (name: string) => request(`/requirements/${encodeURIComponent(name)}`),
    createRequirement: (title: string, content: string) =>
      request('/requirements', { method: 'POST', body: JSON.stringify({ title, content }) }),

    getSettingsStatus: () => request('/settings/status'),

    // Dispatcher
    getDispatcherStatus: () => request('/dispatcher/status'),
    startDispatcher: (projectId: string, options?: { interval_seconds?: number; dry_run?: boolean }) =>
      request('/dispatcher/start', { method: 'POST', body: JSON.stringify({ project_id: projectId, ...options }) }),
    stopDispatcher: () => request('/dispatcher/stop', { method: 'POST' }),
    pauseDispatcher: () => request('/dispatcher/pause', { method: 'POST' }),
    resumeDispatcher: () => request('/dispatcher/resume', { method: 'POST' }),
    runOnceDispatcher: (projectId: string, dryRun = true) =>
      request('/dispatcher/run-once', { method: 'POST', body: JSON.stringify({ project_id: projectId, dry_run: dryRun }) }),
    getDispatcherEvents: (params?: { project_id?: string; level?: string; category?: string; limit?: number }) => {
      const qs = new URLSearchParams();
      if (params?.project_id) qs.set('project_id', params.project_id);
      if (params?.level) qs.set('level', params.level);
      if (params?.category) qs.set('category', params.category);
      if (params?.limit) qs.set('limit', String(params.limit));
      return request(`/dispatcher/events?${qs.toString()}`);
    },
    getDispatcherConfig: () => request('/dispatcher/config'),
    getDispatcherQueue: (projectId?: string) =>
      request(`/dispatcher/queue${projectId ? `?${new URLSearchParams({ project_id: projectId }).toString()}` : ''}`),

    getDispatcherRuns: (params?: { project_id?: string; status?: string; limit?: number; offset?: number }) => {
      const qs = new URLSearchParams();
      if (params?.project_id) qs.set('project_id', params.project_id);
      if (params?.status) qs.set('status', params.status);
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.offset != null) qs.set('offset', String(params.offset));
      return request(`/dispatcher/runs?${qs.toString()}`);
    },
    getDispatcherRun: (runId: string) => request(`/dispatcher/runs/${runId}`),
    getDispatcherRunCycles: (runId: string, params?: { limit?: number; offset?: number }) => {
      const qs = new URLSearchParams();
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.offset != null) qs.set('offset', String(params.offset));
      const query = qs.toString();
      return request(`/dispatcher/runs/${runId}/cycles${query ? `?${query}` : ''}`);
    },
    getDispatcherRunEvents: (runId: string, params?: { level?: string; category?: string; limit?: number; offset?: number }) => {
      const qs = new URLSearchParams();
      if (params?.level) qs.set('level', params.level);
      if (params?.category) qs.set('category', params.category);
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.offset != null) qs.set('offset', String(params.offset));
      return request(`/dispatcher/runs/${runId}/events?${qs.toString()}`);
    },

    getGitHubStats: () => request('/dispatcher/github-stats'),
    resetGitHubStats: () => request('/dispatcher/github-stats/reset', { method: 'POST' }),

    // Project Config
    listProjectConfigs: () => request('/projects/configs'),
    getProjectConfig: (projectId: string) => request(`/projects/${projectId}/config`),
    getEffectiveProjectConfig: (projectId: string) => request(`/projects/${projectId}/config/effective`),
    updateProjectConfig: (projectId: string, config: unknown) =>
      request(`/projects/${projectId}/config`, { method: 'PUT', body: JSON.stringify(config) }),
    validateProjectConfig: (projectId: string, config: unknown) =>
      request(`/projects/${projectId}/config/validate`, { method: 'POST', body: JSON.stringify(config) }),
    resetProjectConfig: (projectId: string) =>
      request(`/projects/${projectId}/config/reset`, { method: 'POST' }),
    deleteProjectConfig: (projectId: string) =>
      request(`/projects/${projectId}/config`, { method: 'DELETE' }),
    exportProjectConfigUrl: (projectId: string) => `/api/v1/projects/${projectId}/config/export`,

    // Alerts
    getAlerts: (params?: { project_id?: string; status?: string; severity?: string; category?: string; source?: string; fingerprint?: string; limit?: number; offset?: number }) => {
      const qs = new URLSearchParams();
      if (params?.project_id) qs.set('project_id', params.project_id);
      if (params?.status) qs.set('status', params.status);
      if (params?.severity) qs.set('severity', params.severity);
      if (params?.category) qs.set('category', params.category);
      if (params?.source) qs.set('source', params.source);
      if (params?.fingerprint) qs.set('fingerprint', params.fingerprint);
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.offset != null) qs.set('offset', String(params.offset));
      return request(`/alerts?${qs.toString()}`);
    },
    getAlertSummary: (projectId?: string) => {
      const qs = projectId ? `?${new URLSearchParams({ project_id: projectId }).toString()}` : '';
      return request(`/alerts/summary${qs}`);
    },
    resolveAlert: (id: number, resolvedBy: string) =>
      request(`/alerts/${id}/resolve`, { method: 'POST', body: JSON.stringify({ resolved_by: resolvedBy }) }),
    acknowledgeAlert: (id: number, acknowledgedBy: string) =>
      request(`/alerts/${id}/ack`, { method: 'POST', body: JSON.stringify({ acknowledged_by: acknowledgedBy }) }),
    ignoreAlert: (id: number) =>
      request(`/alerts/${id}/ignore`, { method: 'POST' }),
    recheckAlerts: (projectId: string) =>
      request('/alerts/recheck', { method: 'POST', body: JSON.stringify({ project_id: projectId }) }),

    // Preflight
    runPreflight: (projectId: string) =>
      request('/preflight/run', { method: 'POST', body: JSON.stringify({ project_id: projectId }) }),
    getPreflightResults: () => request('/preflight'),

    // Issue retry
    retryIssue: (id: number, reason: string) =>
      request(`/issues/${id}/retry`, { method: 'POST', body: JSON.stringify({ reason }) }),

    // Issue refresh from GitHub
    refreshIssue: (id: number) =>
      request(`/issues/${id}/refresh`, { method: 'POST' }),

    // Worker health
    getWorkerHealth: (projectId?: string) => {
      const qs = projectId ? `?${new URLSearchParams({ project_id: projectId }).toString()}` : '';
      return request(`/workers/health${qs}`);
    },
    recoverWorker: (workerId: string, action: string) =>
      request(`/workers/${workerId}/recover`, { method: 'POST', body: JSON.stringify({ action }) }),

    health: () => request('/health'),
  };
}
