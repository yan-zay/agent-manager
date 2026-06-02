import { query, queryOne, execute } from '../db';

export interface ProjectSectionConfig {
  github_owner: string;
  github_repo: string;
  local_repo_path: string;
  default_branch: string;
}

export interface DispatcherConfigSection {
  interval_seconds: number;
  dry_run: boolean;
  auto_start: boolean;
}

export interface WorkersConfigSection {
  b_count: number;
  c_count: number;
  claim_ttl_seconds: number;
  max_attempts: number;
  restart_on_crash: boolean;
  max_restart_attempts: number;
}

export interface GitHubConfigSection {
  rate_limit_threshold: number;
  retry_max: number;
  retry_backoff_ms: number;
}

export interface ServicesConfigSection {
  github_sync: boolean;
  label_sync: boolean;
  claim_recovery: boolean;
  changes_recovery: boolean;
  merge_sync: boolean;
  worker_supervisor: boolean;
}

export interface AlertsConfigSection {
  stuck_issue_threshold_minutes: number;
  heartbeat_timeout_minutes: number;
  max_open_alerts: number;
}

export interface SafetyConfigSection {
  require_manual_start: boolean;
  allow_real_run: boolean;
}

export interface ProjectConfig {
  project: ProjectSectionConfig;
  dispatcher: DispatcherConfigSection;
  workers: WorkersConfigSection;
  github: GitHubConfigSection;
  services: ServicesConfigSection;
  alerts: AlertsConfigSection;
  safety: SafetyConfigSection;
}

interface ProjectConfigRow {
  id: number;
  project_id: string;
  config_json: string;
  version: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export function getDefaultConfig(): ProjectConfig {
  return {
    project: {
      github_owner: '',
      github_repo: '',
      local_repo_path: '',
      default_branch: 'master',
    },
    dispatcher: {
      interval_seconds: 30,
      dry_run: false,
      auto_start: false,
    },
    workers: {
      b_count: 1,
      c_count: 1,
      claim_ttl_seconds: 300,
      max_attempts: 3,
      restart_on_crash: false,
      max_restart_attempts: 2,
    },
    github: {
      rate_limit_threshold: 100,
      retry_max: 2,
      retry_backoff_ms: 500,
    },
    services: {
      github_sync: true,
      label_sync: true,
      claim_recovery: true,
      changes_recovery: true,
      merge_sync: true,
      worker_supervisor: true,
    },
    alerts: {
      stuck_issue_threshold_minutes: 60,
      heartbeat_timeout_minutes: 5,
      max_open_alerts: 100,
    },
    safety: {
      require_manual_start: true,
      allow_real_run: true,
    },
  };
}

export async function getProjectConfig(projectId: string): Promise<ProjectConfig | null> {
  const row = await queryOne<ProjectConfigRow>(
    'SELECT config_json FROM project_configs WHERE project_id = ?',
    [projectId]
  );
  if (!row) return null;
  try {
    return JSON.parse(row.config_json) as ProjectConfig;
  } catch {
    return null;
  }
}

export async function getEffectiveConfig(projectId: string): Promise<ProjectConfig> {
  const saved = await getProjectConfig(projectId);
  if (!saved) return getDefaultConfig();
  return mergeConfig(getDefaultConfig(), saved);
}

function mergeConfig(base: ProjectConfig, override: Partial<ProjectConfig>): ProjectConfig {
  return {
    project: { ...base.project, ...(override.project || {}) },
    dispatcher: { ...base.dispatcher, ...(override.dispatcher || {}) },
    workers: { ...base.workers, ...(override.workers || {}) },
    github: { ...base.github, ...(override.github || {}) },
    services: { ...base.services, ...(override.services || {}) },
    alerts: { ...base.alerts, ...(override.alerts || {}) },
    safety: { ...base.safety, ...(override.safety || {}) },
  };
}

export function validateProjectConfig(config: unknown): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!config || typeof config !== 'object') {
    return { valid: false, errors: ['Config must be an object'] };
  }

  const c = config as Record<string, unknown>;

  // Validate project section
  if (c.project && typeof c.project === 'object') {
    const p = c.project as Record<string, unknown>;
    if (p.github_owner !== undefined && typeof p.github_owner !== 'string') {
      errors.push('project.github_owner must be a string');
    }
    if (p.github_repo !== undefined && typeof p.github_repo !== 'string') {
      errors.push('project.github_repo must be a string');
    }
    if (p.local_repo_path !== undefined && typeof p.local_repo_path !== 'string') {
      errors.push('project.local_repo_path must be a string');
    }
    if (p.default_branch !== undefined && typeof p.default_branch !== 'string') {
      errors.push('project.default_branch must be a string');
    }
  } else if (c.project !== undefined) {
    errors.push('project must be an object');
  }

  // Validate dispatcher section
  if (c.dispatcher && typeof c.dispatcher === 'object') {
    const d = c.dispatcher as Record<string, unknown>;
    if (d.interval_seconds !== undefined) {
      if (typeof d.interval_seconds !== 'number' || !Number.isInteger(d.interval_seconds)) {
        errors.push('dispatcher.interval_seconds must be an integer');
      } else if (d.interval_seconds < 5 || d.interval_seconds > 3600) {
        errors.push('dispatcher.interval_seconds must be between 5 and 3600');
      }
    }
    if (d.dry_run !== undefined && typeof d.dry_run !== 'boolean') {
      errors.push('dispatcher.dry_run must be a boolean');
    }
    if (d.auto_start !== undefined && typeof d.auto_start !== 'boolean') {
      errors.push('dispatcher.auto_start must be a boolean');
    }
  } else if (c.dispatcher !== undefined) {
    errors.push('dispatcher must be an object');
  }

  // Validate workers section
  if (c.workers && typeof c.workers === 'object') {
    const w = c.workers as Record<string, unknown>;
    if (w.b_count !== undefined) {
      if (typeof w.b_count !== 'number' || !Number.isInteger(w.b_count)) {
        errors.push('workers.b_count must be an integer');
      } else if (w.b_count < 0 || w.b_count > 10) {
        errors.push('workers.b_count must be between 0 and 10');
      }
    }
    if (w.c_count !== undefined) {
      if (typeof w.c_count !== 'number' || !Number.isInteger(w.c_count)) {
        errors.push('workers.c_count must be an integer');
      } else if (w.c_count < 0 || w.c_count > 10) {
        errors.push('workers.c_count must be between 0 and 10');
      }
    }
    if (w.claim_ttl_seconds !== undefined) {
      if (typeof w.claim_ttl_seconds !== 'number' || !Number.isInteger(w.claim_ttl_seconds)) {
        errors.push('workers.claim_ttl_seconds must be an integer');
      } else if (w.claim_ttl_seconds < 60 || w.claim_ttl_seconds > 86400) {
        errors.push('workers.claim_ttl_seconds must be between 60 and 86400');
      }
    }
    if (w.max_attempts !== undefined) {
      if (typeof w.max_attempts !== 'number' || !Number.isInteger(w.max_attempts)) {
        errors.push('workers.max_attempts must be an integer');
      } else if (w.max_attempts < 1 || w.max_attempts > 10) {
        errors.push('workers.max_attempts must be between 1 and 10');
      }
    }
    if (w.restart_on_crash !== undefined && typeof w.restart_on_crash !== 'boolean') {
      errors.push('workers.restart_on_crash must be a boolean');
    }
    if (w.max_restart_attempts !== undefined) {
      if (typeof w.max_restart_attempts !== 'number' || !Number.isInteger(w.max_restart_attempts)) {
        errors.push('workers.max_restart_attempts must be an integer');
      } else if (w.max_restart_attempts < 0 || w.max_restart_attempts > 5) {
        errors.push('workers.max_restart_attempts must be between 0 and 5');
      }
    }
  } else if (c.workers !== undefined) {
    errors.push('workers must be an object');
  }

  // Validate github section
  if (c.github && typeof c.github === 'object') {
    const g = c.github as Record<string, unknown>;
    if (g.rate_limit_threshold !== undefined) {
      if (typeof g.rate_limit_threshold !== 'number' || !Number.isInteger(g.rate_limit_threshold)) {
        errors.push('github.rate_limit_threshold must be an integer');
      } else if (g.rate_limit_threshold < 10 || g.rate_limit_threshold > 5000) {
        errors.push('github.rate_limit_threshold must be between 10 and 5000');
      }
    }
    if (g.retry_max !== undefined) {
      if (typeof g.retry_max !== 'number' || !Number.isInteger(g.retry_max)) {
        errors.push('github.retry_max must be an integer');
      } else if (g.retry_max < 0 || g.retry_max > 5) {
        errors.push('github.retry_max must be between 0 and 5');
      }
    }
    if (g.retry_backoff_ms !== undefined) {
      if (typeof g.retry_backoff_ms !== 'number' || !Number.isInteger(g.retry_backoff_ms)) {
        errors.push('github.retry_backoff_ms must be an integer');
      } else if (g.retry_backoff_ms < 100 || g.retry_backoff_ms > 30000) {
        errors.push('github.retry_backoff_ms must be between 100 and 30000');
      }
    }
  } else if (c.github !== undefined) {
    errors.push('github must be an object');
  }

  // Validate services section
  if (c.services && typeof c.services === 'object') {
    const s = c.services as Record<string, unknown>;
    const serviceKeys = ['github_sync', 'label_sync', 'claim_recovery', 'changes_recovery', 'merge_sync', 'worker_supervisor'];
    for (const key of serviceKeys) {
      if (s[key] !== undefined && typeof s[key] !== 'boolean') {
        errors.push(`services.${key} must be a boolean`);
      }
    }
  } else if (c.services !== undefined) {
    errors.push('services must be an object');
  }

  // Validate alerts section
  if (c.alerts && typeof c.alerts === 'object') {
    const a = c.alerts as Record<string, unknown>;
    if (a.stuck_issue_threshold_minutes !== undefined) {
      if (typeof a.stuck_issue_threshold_minutes !== 'number' || !Number.isInteger(a.stuck_issue_threshold_minutes)) {
        errors.push('alerts.stuck_issue_threshold_minutes must be an integer');
      } else if (a.stuck_issue_threshold_minutes < 5 || a.stuck_issue_threshold_minutes > 1440) {
        errors.push('alerts.stuck_issue_threshold_minutes must be between 5 and 1440');
      }
    }
    if (a.heartbeat_timeout_minutes !== undefined) {
      if (typeof a.heartbeat_timeout_minutes !== 'number' || !Number.isInteger(a.heartbeat_timeout_minutes)) {
        errors.push('alerts.heartbeat_timeout_minutes must be an integer');
      } else if (a.heartbeat_timeout_minutes < 1 || a.heartbeat_timeout_minutes > 60) {
        errors.push('alerts.heartbeat_timeout_minutes must be between 1 and 60');
      }
    }
    if (a.max_open_alerts !== undefined) {
      if (typeof a.max_open_alerts !== 'number' || !Number.isInteger(a.max_open_alerts)) {
        errors.push('alerts.max_open_alerts must be an integer');
      } else if (a.max_open_alerts < 10 || a.max_open_alerts > 1000) {
        errors.push('alerts.max_open_alerts must be between 10 and 1000');
      }
    }
  } else if (c.alerts !== undefined) {
    errors.push('alerts must be an object');
  }

  // Validate safety section
  if (c.safety && typeof c.safety === 'object') {
    const s = c.safety as Record<string, unknown>;
    if (s.require_manual_start !== undefined && typeof s.require_manual_start !== 'boolean') {
      errors.push('safety.require_manual_start must be a boolean');
    }
    if (s.allow_real_run !== undefined && typeof s.allow_real_run !== 'boolean') {
      errors.push('safety.allow_real_run must be a boolean');
    }
  } else if (c.safety !== undefined) {
    errors.push('safety must be an object');
  }

  return { valid: errors.length === 0, errors };
}

export async function updateProjectConfig(
  projectId: string,
  config: ProjectConfig,
  updatedBy?: string
): Promise<void> {
  const configJson = JSON.stringify(config);
  await execute(
    `INSERT INTO project_configs (project_id, config_json, version, updated_by)
     VALUES (?, ?, 1, ?)
     ON DUPLICATE KEY UPDATE
       config_json = VALUES(config_json),
       version = version + 1,
       updated_by = VALUES(updated_by)`,
    [projectId, configJson, updatedBy || null]
  );
}

export async function resetProjectConfig(projectId: string): Promise<void> {
  await execute(
    'DELETE FROM project_configs WHERE project_id = ?',
    [projectId]
  );
}

export async function listProjectConfigs(): Promise<Array<{ project_id: string; config: ProjectConfig }>> {
  const rows = await query<ProjectConfigRow>(
    'SELECT project_id, config_json FROM project_configs ORDER BY project_id'
  );
  return rows.map(row => {
    let config: ProjectConfig;
    try {
      config = JSON.parse(row.config_json) as ProjectConfig;
    } catch {
      config = getDefaultConfig();
    }
    return { project_id: row.project_id, config };
  });
}

export async function exportProjectConfig(projectId: string): Promise<string> {
  const config = await getEffectiveConfig(projectId);
  return JSON.stringify(config, null, 2);
}
