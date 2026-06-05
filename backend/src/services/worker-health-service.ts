import { getAllWorkers } from './worker-service';
import { scanWorkerHeartbeats } from './heartbeat-service';
import { getEffectiveConfig } from './project-config-service';

export interface WorkerHealthIssue {
  worker_id: string;
  role: string;
  issue_type: 'heartbeat_timeout' | 'process_died' | 'stuck_on_issue' | 'error_status';
  message: string;
  details: Record<string, unknown>;
}

const HEARTBEAT_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const STUCK_ISSUE_MS = 30 * 60 * 1000; // 30 minutes

export async function checkWorkerHealth(
  projectId: string,
  workersParam?: Awaited<ReturnType<typeof getAllWorkers>>,
): Promise<WorkerHealthIssue[]> {
  const issues: WorkerHealthIssue[] = [];

  // Read restart policy from project config
  let restartOnCrash = false;
  let maxRestartAttempts = 2;
  try {
    const config = await getEffectiveConfig(projectId);
    restartOnCrash = config.workers.restart_on_crash;
    maxRestartAttempts = config.workers.max_restart_attempts;
  } catch {
    // Use defaults if config unavailable
  }

  let workers;
  try {
    workers = workersParam ?? await getAllWorkers();
  } catch {
    return issues;
  }

  const now = Date.now();

  for (const worker of workers) {
    // Skip external (non-managed) workers — they are not under our control
    if (!worker.managed) continue;

    // Skip workers from other projects (only check workers belonging to this project)
    if (worker.projectId && worker.projectId !== projectId) continue;

    // 1. Process died — managed worker with dead PID
    // Only report if restart_on_crash is enabled (otherwise crash is expected/unmanaged)
    if (worker.pid && worker.status === 'stopped') {
      if (!restartOnCrash) continue;
      issues.push({
        worker_id: worker.workerId,
        role: worker.role,
        issue_type: 'process_died',
        message: `Managed worker ${worker.workerId} process (PID ${worker.pid}) has stopped`,
        details: { pid: worker.pid, startedAt: worker.startedAt, maxRestartAttempts },
      });
      continue;
    }

    // 2. Error status
    if (worker.status === 'error') {
      issues.push({
        worker_id: worker.workerId,
        role: worker.role,
        issue_type: 'error_status',
        message: `Worker ${worker.workerId} is in error state`,
        details: { status: worker.status, restartOnCrash, maxRestartAttempts },
      });
      continue;
    }

    // 3. Heartbeat timeout
    if (worker.lastHeartbeat) {
      const hbTime = new Date(worker.lastHeartbeat).getTime();
      if (!isNaN(hbTime) && now - hbTime > HEARTBEAT_TIMEOUT_MS) {
        const minutes = Math.round((now - hbTime) / 60000);
        issues.push({
          worker_id: worker.workerId,
          role: worker.role,
          issue_type: 'heartbeat_timeout',
          message: `Worker ${worker.workerId} heartbeat is ${minutes} minutes old (threshold: 5 min)`,
          details: { lastHeartbeat: worker.lastHeartbeat, staleMinutes: minutes },
        });
        continue;
      }
    }

    // 4. Stuck on same issue for > 30 minutes
    if (worker.currentIssueId && worker.lastHeartbeat) {
      const hbTime = new Date(worker.lastHeartbeat).getTime();
      if (!isNaN(hbTime) && now - hbTime > STUCK_ISSUE_MS) {
        const minutes = Math.round((now - hbTime) / 60000);
        issues.push({
          worker_id: worker.workerId,
          role: worker.role,
          issue_type: 'stuck_on_issue',
          message: `Worker ${worker.workerId} stuck on issue #${worker.currentIssueId} for ${minutes} minutes`,
          details: { currentIssueId: worker.currentIssueId, stuckMinutes: minutes },
        });
      }
    }
  }

  return issues;
}

export async function getWorkerHealthSummary(projectId: string): Promise<{
  total_workers: number;
  healthy: number;
  issues: WorkerHealthIssue[];
}> {
  const workers = await getAllWorkers();
  const projectWorkers = workers.filter(w => w.managed && (!w.projectId || w.projectId === projectId));
  const issues = await checkWorkerHealth(projectId, workers);

  return {
    total_workers: projectWorkers.length,
    healthy: Math.max(0, projectWorkers.length - issues.length),
    issues,
  };
}
