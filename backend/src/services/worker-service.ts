import fs from 'fs';
import { getDefaultProjectId } from '../config';
import { PATHS } from '../utils/paths';
import { spawnPowershell, isProcessAlive, killProcess, type SpawnResult } from '../utils/powershell';
import {
  addWorker, removeWorker, getManagedWorkers,
  getNextWorkerIndex, cleanupDeadWorkers,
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
  projectId: string | null;
}

export async function getAllWorkers(): Promise<WorkerSummary[]> {
  // Cleanup dead managed workers first
  await cleanupDeadWorkers();

  const [managed, heartbeats, logWorkers] = await Promise.all([
    getManagedWorkers(),
    scanWorkerHeartbeats(),
    scanLogWorkers(),
  ]);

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
      projectId: entry.projectId || null,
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
      projectId: hb.projectId || null,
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
      projectId: null,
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
  warning?: string;
  error?: string;
}

let startQueue = Promise.resolve();

async function withStartLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = startQueue;
  let release!: () => void;
  startQueue = new Promise<void>(resolve => {
    release = resolve;
  });

  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function getNextAvailableWorkerIndex(role: 'B' | 'C'): Promise<string> {
  const [registryIndex, managed, heartbeats, logWorkers] = await Promise.all([
    getNextWorkerIndex(role),
    getManagedWorkers(),
    scanWorkerHeartbeats(),
    scanLogWorkers(),
  ]);

  const indexes = new Set<number>();
  const collect = (workerId: string, workerRole?: string) => {
    if (workerRole && workerRole !== role) return;
    const parts = workerId.split('-');
    if (parts[0] !== role) return;
    const parsed = parseInt(parts[1], 10);
    if (!isNaN(parsed)) indexes.add(parsed);
  };

  for (const [id, entry] of Object.entries(managed)) collect(id, entry.role);
  for (const worker of heartbeats) collect(worker.workerId, worker.role);
  for (const worker of logWorkers) collect(worker.workerId, worker.role);

  const registryParsed = parseInt(registryIndex, 10);
  if (!isNaN(registryParsed)) indexes.add(registryParsed - 1);

  const maxIndex = indexes.size > 0 ? Math.max(...indexes) : 0;
  return String(maxIndex + 1).padStart(2, '0');
}

async function waitForWorkerHeartbeat(workerId: string, timeoutMs = 10000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const heartbeats = await scanWorkerHeartbeats();
    if (heartbeats.some(worker => worker.workerId === workerId)) {
      return true;
    }
    await delay(500);
  }
  return false;
}

export async function startWorker(role: 'B' | 'C', projectId: string): Promise<StartWorkerResult> {
  return withStartLock(async () => {
    const index = await getNextAvailableWorkerIndex(role);
    const workerId = `${role}-${index}`;
    const scriptPath = role === 'B' ? PATHS.bRunnerScript : PATHS.cRunnerScript;

    try {
      if (!fs.existsSync(scriptPath)) {
        return { success: false, error: `Worker runner script not found: ${scriptPath}` };
      }

      const spawnResult: SpawnResult = spawnPowershell({
        scriptPath,
        args: [
          '-ProjectId', projectId,
          '-Workspace', PATHS.aiFactoryRoot,
          '-WorkerIndex', index,
          '-Loop',
        ],
      });
      const child = spawnResult.process;

      if (!child.pid) {
        return { success: false, error: 'Failed to get PID from spawned process' };
      }

      // Wait up to 5 seconds for the process to stabilize
      const STARTUP_CHECK_MS = 5000;
      const CHECK_INTERVAL_MS = 500;
      let alive = false;
      for (let elapsed = 0; elapsed < STARTUP_CHECK_MS; elapsed += CHECK_INTERVAL_MS) {
        await delay(CHECK_INTERVAL_MS);
        if (!isProcessAlive(child.pid)) {
          // Allow a brief window for buffered output to flush
          await delay(300);
          const output = spawnResult.getOutput();
          return {
            success: false,
            error: `Worker ${workerId} process exited during startup.${output ? ` Output:\n${output}` : ''}`,
          };
        }
        alive = true;
        break;
      }

      if (!alive) {
        return { success: false, error: `Worker ${workerId} failed to start within ${STARTUP_CHECK_MS}ms` };
      }

      // Now detach so the process survives when Manager exits
      spawnResult.detach();

      await addWorker(workerId, {
        role,
        index,
        pid: child.pid,
        startedAt: new Date().toISOString(),
        projectId,
        managedBy: 'ai_factory-manager',
      });

      const heartbeatSeen = await waitForWorkerHeartbeat(workerId);
      return {
        success: true,
        workerId,
        pid: child.pid,
        warning: heartbeatSeen ? undefined : 'Worker process is running, but heartbeat was not observed yet',
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { success: false, error: message };
    }
  });
}

export interface StopWorkerResult {
  success: boolean;
  error?: string;
}

export async function stopWorker(workerId: string): Promise<StopWorkerResult> {
  const managed = await getManagedWorkers();
  const entry = managed[workerId];

  if (!entry) {
    return { success: false, error: `Worker ${workerId} is not managed by this Manager. Use taskkill manually if needed.` };
  }

  if (!isProcessAlive(entry.pid)) {
    await removeWorker(workerId);
    return { success: true };
  }

  const killResult = killProcess(entry.pid);
  if (!killResult.success) {
    return { success: false, error: killResult.error || `Failed to stop worker ${workerId}` };
  }

  await removeWorker(workerId);
  return { success: true };
}

export async function restartWorker(workerId: string): Promise<StartWorkerResult> {
  const managed = await getManagedWorkers();
  const entry = managed[workerId];

  if (!entry) {
    return { success: false, error: `Worker ${workerId} is not managed by this Manager.` };
  }

  const stopResult = await stopWorker(workerId);
  if (!stopResult.success) {
    return { success: false, error: `Failed to stop worker before restart: ${stopResult.error}` };
  }

  return startWorker(entry.role, entry.projectId || getDefaultProjectId());
}

export { checkDispatcherRunning };
