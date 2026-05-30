import fs from 'fs';
import path from 'path';
import { PATHS } from '../utils/paths';

export interface WorkerHeartbeat {
  workerId: string;
  role: string;
  index: string;
  status: 'starting' | 'idle' | 'working' | 'halted' | 'stopped';
  lastHeartbeat: string;
  currentIssueId: number | null;
}

export function scanWorkerHeartbeats(): WorkerHeartbeat[] {
  const workers: WorkerHeartbeat[] = [];

  if (!fs.existsSync(PATHS.workerStatusDir)) {
    return workers;
  }

  const files = fs.readdirSync(PATHS.workerStatusDir);
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const raw = fs.readFileSync(path.join(PATHS.workerStatusDir, file), 'utf-8');
      const data = JSON.parse(raw);
      workers.push({
        workerId: file.replace('.json', ''),
        role: data.role || '?',
        index: data.index || '??',
        status: data.status || 'unknown',
        lastHeartbeat: data.lastHeartbeat || '',
        currentIssueId: data.currentIssueId || null,
      });
    } catch {
      // Skip unparseable files
    }
  }

  return workers;
}

export function checkDispatcherRunning(): boolean {
  try {
    if (!fs.existsSync(PATHS.dispatcherLock)) return false;
    const fd = fs.openSync(PATHS.dispatcherLock, 'r+');
    fs.closeSync(fd);
    return false;
  } catch {
    return true;
  }
}
