import { queryOne } from '../db';
import { PATHS } from '../utils/paths';
import { loadProjectsConfig } from '../config';
import { getDispatcherStatus } from './dispatcher/dispatcher-service';
import { existsSync } from 'fs';

export interface PreflightCheck {
  id: string;
  name: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  suggestion?: string;
  blocking: boolean;
  checked_at: string;
}

const REQUIRED_TABLES = [
  'issues',
  'issues_log',
  'dispatcher_events',
  'dispatcher_runs',
  'dispatcher_cycles',
];

const GITHUB_API_TIMEOUT_MS = 10_000;

// Cache for latest results (60-second TTL)
const CACHE_TTL_MS = 60_000;
let cachedResults: PreflightCheck[] | null = null;
let cachedAt: string | null = null;
let cachedAtTimestamp = 0;

export function getCachedPreflight(): { results: PreflightCheck[]; checked_at: string | null } {
  if (cachedResults && Date.now() - cachedAtTimestamp > CACHE_TTL_MS) {
    cachedResults = null;
    cachedAt = null;
  }
  return { results: cachedResults || [], checked_at: cachedAt };
}

function now(): string {
  return new Date().toISOString();
}

async function checkMysqlConnection(): Promise<PreflightCheck> {
  try {
    await queryOne('SELECT 1 AS ok');
    return {
      id: 'mysql_connection',
      name: 'MySQL Connection',
      status: 'pass',
      message: 'Database connection successful',
      blocking: true,
      checked_at: now(),
    };
  } catch (err) {
    return {
      id: 'mysql_connection',
      name: 'MySQL Connection',
      status: 'fail',
      message: 'Cannot connect to MySQL',
      suggestion: 'Check AI_FACTORY_MYSQL_* environment variables and ensure MySQL is running',
      blocking: true,
      checked_at: now(),
    };
  }
}

async function checkTablesExist(): Promise<PreflightCheck> {
  try {
    const missing: string[] = [];
    for (const table of REQUIRED_TABLES) {
      const row = await queryOne<{ found: number }>(
        'SELECT 1 AS found FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?',
        [table]
      );
      if (!row) missing.push(table);
    }

    if (missing.length === 0) {
      return {
        id: 'tables_exist',
        name: 'Database Tables',
        status: 'pass',
        message: `All ${REQUIRED_TABLES.length} required tables exist`,
        blocking: true,
        checked_at: now(),
      };
    }

    const isPartial = missing.length < REQUIRED_TABLES.length;
    return {
      id: 'tables_exist',
      name: 'Database Tables',
      status: isPartial ? 'warn' : 'fail',
      message: `Missing tables: ${missing.join(', ')}`,
      suggestion: 'Create the missing tables before starting the dispatcher',
      blocking: !isPartial,
      checked_at: now(),
    };
  } catch (err) {
    return {
      id: 'tables_exist',
      name: 'Database Tables',
      status: 'fail',
      message: 'Failed to check table existence',
      suggestion: 'Ensure the MySQL connection is working first',
      blocking: true,
      checked_at: now(),
    };
  }
}

function checkProjectConfig(projectId: string): PreflightCheck {
  try {
    const projects = loadProjectsConfig();
    const found = projects.find(p => p.project_id === projectId);

    if (found) {
      return {
        id: 'project_config',
        name: 'Project Configuration',
        status: 'pass',
        message: `Project "${projectId}" found in configuration`,
        blocking: true,
        checked_at: now(),
      };
    }

    return {
      id: 'project_config',
      name: 'Project Configuration',
      status: 'fail',
      message: `Project "${projectId}" not found in projects.yml`,
      suggestion: 'Add the project to the projects configuration file',
      blocking: true,
      checked_at: now(),
    };
  } catch (err) {
    return {
      id: 'project_config',
      name: 'Project Configuration',
      status: 'fail',
      message: 'Failed to load project configuration',
      suggestion: 'Check that projects.yml exists and is valid',
      blocking: true,
      checked_at: now(),
    };
  }
}

function checkGithubToken(): PreflightCheck {
  const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();

  if (token) {
    return {
      id: 'github_token',
      name: 'GitHub Token',
      status: 'pass',
      message: 'GitHub token is configured',
      blocking: true,
      checked_at: now(),
    };
  }

  return {
    id: 'github_token',
    name: 'GitHub Token',
    status: 'fail',
    message: 'No GitHub token found',
    suggestion: 'Set GH_TOKEN or GITHUB_TOKEN environment variable',
    blocking: true,
    checked_at: now(),
  };
}

async function checkGithubApi(): Promise<PreflightCheck> {
  const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (!token) {
    return {
      id: 'github_api',
      name: 'GitHub API',
      status: 'fail',
      message: 'Skipped — no GitHub token',
      suggestion: 'Set GH_TOKEN or GITHUB_TOKEN first',
      blocking: true,
      checked_at: now(),
    };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), GITHUB_API_TIMEOUT_MS);

    const response = await fetch('https://api.github.com/rate_limit', {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'ai-factory-manager',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!response.ok) {
      return {
        id: 'github_api',
        name: 'GitHub API',
        status: 'fail',
        message: `GitHub API returned ${response.status}`,
        suggestion: 'Check that your GitHub token is valid and not expired',
        blocking: true,
        checked_at: now(),
      };
    }

    const data = await response.json() as { rate: { remaining: number; limit: number } };
    const remaining = data.rate.remaining;

    if (remaining < 100) {
      return {
        id: 'github_api',
        name: 'GitHub API',
        status: 'warn',
        message: `Rate limit low: ${remaining}/${data.rate.limit} remaining`,
        suggestion: 'Wait for rate limit reset or use a different token',
        blocking: false,
        checked_at: now(),
      };
    }

    return {
      id: 'github_api',
      name: 'GitHub API',
      status: 'pass',
      message: `GitHub API accessible (${remaining}/${data.rate.limit} rate limit remaining)`,
      blocking: true,
      checked_at: now(),
    };
  } catch (err) {
    const msg = err instanceof Error && err.name === 'AbortError'
      ? 'Request timed out'
      : err instanceof Error ? err.message : String(err);

    return {
      id: 'github_api',
      name: 'GitHub API',
      status: 'fail',
      message: `GitHub API request failed: ${msg}`,
      suggestion: 'Check network connectivity and GitHub API status',
      blocking: true,
      checked_at: now(),
    };
  }
}

async function checkGithubRepo(projectId: string): Promise<PreflightCheck> {
  const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (!token) {
    return {
      id: 'github_repo',
      name: 'GitHub Repository',
      status: 'fail',
      message: 'Skipped — no GitHub token',
      blocking: true,
      checked_at: now(),
    };
  }

  let repo: string | undefined;
  try {
    const projects = loadProjectsConfig();
    repo = projects.find(p => p.project_id === projectId)?.github_repo;
  } catch {
    // ignore
  }

  if (!repo) {
    return {
      id: 'github_repo',
      name: 'GitHub Repository',
      status: 'fail',
      message: 'Cannot determine repo — project config not found',
      suggestion: 'Ensure the project is configured in projects.yml',
      blocking: true,
      checked_at: now(),
    };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), GITHUB_API_TIMEOUT_MS);

    const response = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'ai-factory-manager',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (response.ok) {
      return {
        id: 'github_repo',
        name: 'GitHub Repository',
        status: 'pass',
        message: `Repository "${repo}" is accessible`,
        blocking: true,
        checked_at: now(),
      };
    }

    if (response.status === 404) {
      return {
        id: 'github_repo',
        name: 'GitHub Repository',
        status: 'fail',
        message: `Repository "${repo}" not found (404)`,
        suggestion: 'Check the repo name in projects.yml and ensure the token has access',
        blocking: true,
        checked_at: now(),
      };
    }

    return {
      id: 'github_repo',
      name: 'GitHub Repository',
      status: 'fail',
      message: `Repository check failed (${response.status})`,
      blocking: true,
      checked_at: now(),
    };
  } catch (err) {
    const msg = err instanceof Error && err.name === 'AbortError'
      ? 'Request timed out'
      : err instanceof Error ? err.message : String(err);

    return {
      id: 'github_repo',
      name: 'GitHub Repository',
      status: 'fail',
      message: `Repository check failed: ${msg}`,
      blocking: true,
      checked_at: now(),
    };
  }
}

function checkWorkerScripts(): PreflightCheck {
  const bExists = existsSync(PATHS.bRunnerScript);
  const cExists = existsSync(PATHS.cRunnerScript);

  if (bExists && cExists) {
    return {
      id: 'worker_scripts',
      name: 'Worker Scripts',
      status: 'pass',
      message: 'B and C runner scripts found',
      blocking: true,
      checked_at: now(),
    };
  }

  const missing: string[] = [];
  if (!bExists) missing.push('B runner');
  if (!cExists) missing.push('C runner');

  return {
    id: 'worker_scripts',
    name: 'Worker Scripts',
    status: 'fail',
    message: `Missing scripts: ${missing.join(', ')}`,
    suggestion: `Expected at: ${PATHS.scriptsDir}`,
    blocking: true,
    checked_at: now(),
  };
}

function checkDispatcherRunning(): PreflightCheck {
  try {
    const status = getDispatcherStatus();

    if (status.status === 'running' || status.status === 'paused') {
      return {
        id: 'dispatcher_running',
        name: 'Dispatcher Status',
        status: 'warn',
        message: `Dispatcher is currently ${status.status}`,
        suggestion: 'Stop the existing dispatcher before starting a new one',
        blocking: false,
        checked_at: now(),
      };
    }

    return {
      id: 'dispatcher_running',
      name: 'Dispatcher Status',
      status: 'pass',
      message: 'Dispatcher is not running',
      blocking: false,
      checked_at: now(),
    };
  } catch {
    return {
      id: 'dispatcher_running',
      name: 'Dispatcher Status',
      status: 'pass',
      message: 'Dispatcher is not running',
      blocking: false,
      checked_at: now(),
    };
  }
}

export async function runPreflight(projectId: string): Promise<PreflightCheck[]> {
  const results: PreflightCheck[] = [];

  // Run checks sequentially to avoid overwhelming the system
  // Each check is isolated — a failure in one doesn't crash others

  const mysqlResult = await checkMysqlConnection();
  results.push(mysqlResult);

  // Only check tables if MySQL is connected
  if (mysqlResult.status === 'pass') {
    results.push(await checkTablesExist());
  } else {
    results.push({
      id: 'tables_exist',
      name: 'Database Tables',
      status: 'fail',
      message: 'Skipped — MySQL connection failed',
      blocking: true,
      checked_at: now(),
    });
  }

  results.push(checkProjectConfig(projectId));
  results.push(checkGithubToken());
  results.push(await checkGithubApi());
  results.push(await checkGithubRepo(projectId));
  results.push(checkWorkerScripts());
  results.push(checkDispatcherRunning());

  // Cache results
  cachedResults = results;
  cachedAt = now();
  cachedAtTimestamp = Date.now();

  return results;
}
