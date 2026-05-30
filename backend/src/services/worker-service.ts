import { ChildProcess } from 'child_process';
import { PATHS } from '../utils/paths';
import { spawnPowershell, isProcessAlive, killProcess } from '../utils/powershell';
import {
  addWorker, removeWorker, getManagedWorkers,
  getNextWorkerIndex, RegistryEntry,
} from './worker-registry';
import { scanWorkerHeartbeats, scanLogWorkers, checkDispatcherRunning } from './heartbeat-service';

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

export function getAllWorkers(): WorkerSummary[] {
  const managed = getManagedWorkers();
  const heartbeats = scanWorkerHeartbeats();
  const logWorkers = scanLogWorkers();
  const summary: WorkerSummary[] = [];
  const seen = new Set<string>();

  // 1. Managed workers (started by Manager)
  for (const [id, entry] of Object.entries(managed)) {
    seen.add(id);
    const hb = heartbeats.find(h => h.workerId === id);
    summary.push({
      workerId: id,
      role: entry.role,
      index: entry.index,
      status: isProcessAlive(entry.pid) ? (hb?.status || 'unknown') : 'stopped',
      managed: true,
      pid: entry.pid,
      startedAt: entry.startedAt,
      lastHeartbeat: hb?.lastHeartbeat || null,
      currentIssueId: hb?.currentIssueId || null,
    });
  }

  // 2. Workers from heartbeat files (run/workers/*.json, *.claude.json, *-heartbeat.ps1)
  for (const hb of heartbeats) {
    if (seen.has(hb.workerId)) continue;
    seen.add(hb.workerId);
    summary.push({
      workerId: hb.workerId,
      role: hb.role,
      index: hb.index,
      status: hb.status,
      managed: false,
      pid: null,
      startedAt: null,
      lastHeartbeat: hb.lastHeartbeat,
      currentIssueId: hb.currentIssueId,
    });
  }

  // 3. Workers discovered from log files (logs/{role}-{index}-{date}.log)
  for (const lw of logWorkers) {
    if (seen.has(lw.workerId)) continue;
    seen.add(lw.workerId);
    summary.push({
      workerId: lw.workerId,
      role: lw.role,
      index: lw.index,
      status: lw.status,
      managed: false,
      pid: null,
      startedAt: null,
      lastHeartbeat: lw.lastHeartbeat,
      currentIssueId: null,
    });
  }

  // Sort by role then index
  summary.sort((a, b) => {
    if (a.role !== b.role) return a.role.localeCompare(b.role);
    return parseInt(a.index) - parseInt(b.index);
  });

  return summary;
}

export interface StartWorkerResult {
  success: boolean;
  workerId?: string;
  pid?: number;
  error?: string;
}

export function startWorker(role: 'B' | 'C', projectId: string): StartWorkerResult {
  const index = getNextWorkerIndex(role);
  const workerId = `${role}-${index}`;
  const scriptPath = role === 'B' ? PATHS.bRunnerScript : PATHS.cRunnerScript;

  try {
    const child: ChildProcess = spawnPowershell({
      scriptPath,
      args: [
        '-ProjectId', projectId,
        '-Workspace', 'D:/WorkSpace/AI-Factory',
        '-WorkerIndex', index,
        '-Loop',
      ],
    });

    if (!child.pid) {
      return { success: false, error: 'Failed to get PID from spawned process' };
    }

    addWorker(workerId, {
      role,
      index,
      pid: child.pid,
      startedAt: new Date().toISOString(),
      projectId,
      managedBy: 'ai_factory-manager',
    });

    return { success: true, workerId, pid: child.pid };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message };
  }
}

export interface StopWorkerResult {
  success: boolean;
  error?: string;
}

export function stopWorker(workerId: string): StopWorkerResult {
  const managed = getManagedWorkers();
  const entry = managed[workerId];

  if (!entry) {
    return { success: false, error: `Worker ${workerId} is not managed by this Manager. Use taskkill manually if needed.` };
  }

  if (!isProcessAlive(entry.pid)) {
    removeWorker(workerId);
    return { success: true };
  }

  const killResult = killProcess(entry.pid);
  if (!killResult.success) {
    return { success: false, error: killResult.error || `Failed to stop worker ${workerId}` };
  }

  removeWorker(workerId);
  return { success: true };
}

export function restartWorker(workerId: string): StartWorkerResult {
  const managed = getManagedWorkers();
  const entry = managed[workerId];

  if (!entry) {
    return { success: false, error: `Worker ${workerId} is not managed by this Manager.` };
  }

  stopWorker(workerId);
  return startWorker(entry.role, entry.projectId || 'ZTSB');
}

export { checkDispatcherRunning };
