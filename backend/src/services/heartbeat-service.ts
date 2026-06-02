import fs from 'fs';
import path from 'path';
import { PATHS } from '../utils/paths';

export interface WorkerHeartbeat {
  workerId: string;
  role: string;
  index: string;
  status: 'starting' | 'idle' | 'working' | 'halted' | 'stopped' | 'unknown';
  lastHeartbeat: string;
  currentIssueId: number | null;
  projectId: string | null;
}

/**
 * Scan run/workers/ for heartbeat JSON files.
 * Supports both .json and .claude.json formats.
 * Also discovers workers from .ps1 heartbeat scripts.
 */
export async function scanWorkerHeartbeats(): Promise<WorkerHeartbeat[]> {
  const workers: WorkerHeartbeat[] = [];
  const seen = new Set<string>();

  if (!fs.existsSync(PATHS.workerStatusDir)) {
    return workers;
  }

  const files = await fs.promises.readdir(PATHS.workerStatusDir);

  // 1. Read .json and .claude.json status files
  for (const file of files) {
    if (!file.endsWith('.json') && !file.endsWith('.claude.json')) continue;
    try {
      const raw = await fs.promises.readFile(path.join(PATHS.workerStatusDir, file), 'utf-8');
      const data = JSON.parse(raw);
      // Extract worker ID: "B-54.claude.json" → "B-54", "B-54.status.json" → "B-54", "B-54.json" → "B-54"
      const workerId = file.replace(/\.claude\.json$/, '').replace(/\.status\.json$/, '').replace(/\.json$/, '');
      if (seen.has(workerId)) continue;
      seen.add(workerId);

      const parts = workerId.split('-');
      workers.push({
        workerId,
        role: data.role || parts[0] || '?',
        index: data.index || parts[1] || '??',
        status: data.status || 'unknown',
        lastHeartbeat: data.last_heartbeat || data.lastHeartbeat || '',
        currentIssueId: data.currentIssueId || data.current_task || null,
        projectId: data.project_id || data.projectId || null,
      });
    } catch {
      // Skip unparseable files
    }
  }

  // 2. Discover workers from .ps1 heartbeat scripts
  for (const file of files) {
    if (!file.endsWith('-heartbeat.ps1')) continue;
    const workerId = file.replace('-heartbeat.ps1', '');
    if (seen.has(workerId)) continue;
    seen.add(workerId);

    const parts = workerId.split('-');
    const role = parts[0] || '?';
    const index = parts[1] || '??';

    // Check if the .ps1 file was recently modified (within 2 minutes)
    const stat = await fs.promises.stat(path.join(PATHS.workerStatusDir, file));
    const age = Date.now() - stat.mtimeMs;
    const isRecent = age < 2 * 60 * 1000;

    workers.push({
      workerId,
      role,
      index,
      status: isRecent ? 'idle' : 'stopped',
      lastHeartbeat: stat.mtime.toISOString(),
      currentIssueId: null,
      projectId: null,
    });
  }

  return workers;
}

/**
 * Scan logs directory for worker log files to discover historical workers.
 * Log file format: {role}-{index}-{date}.log (e.g., D-50-20260530.log)
 */
export async function scanLogWorkers(): Promise<WorkerHeartbeat[]> {
  const workers: WorkerHeartbeat[] = [];

  if (!fs.existsSync(PATHS.logsDir)) {
    return workers;
  }

  const files = await fs.promises.readdir(PATHS.logsDir);
  const logPattern = /^([A-Z])-(\d+)-\d{8}\.log$/;

  const seen = new Set<string>();

  for (const file of files) {
    const match = file.match(logPattern);
    if (!match) continue;

    const role = match[1];
    const index = match[2].padStart(2, '0');
    const workerId = `${role}-${index}`;

    if (seen.has(workerId)) continue;
    seen.add(workerId);

    const stat = await fs.promises.stat(path.join(PATHS.logsDir, file));
    const age = Date.now() - stat.mtimeMs;
    const isRecent = age < 5 * 60 * 1000; // 5 minutes

    workers.push({
      workerId,
      role,
      index,
      status: isRecent ? 'working' : 'stopped',
      lastHeartbeat: stat.mtime.toISOString(),
      currentIssueId: null,
      projectId: null,
    });
  }

  return workers;
}

/**
 * @deprecated V2 dispatcher uses MySQL GET_LOCK, not file locks.
 * Kept for backward compatibility. Always returns false.
 */
export function checkDispatcherRunning(): boolean {
  return false;
}
