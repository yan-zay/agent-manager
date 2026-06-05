// Dispatcher loop — main D-dispatcher orchestration

import { emitDispatcherEvent, getRecentDispatcherEvents, clearRingBuffer } from './dispatcher-events';
import { acquireLock, releaseLock, getLockState, checkLockInDb } from './dispatcher-lock';
import { syncGitHubIssuesToMySQL } from './github-sync-service';
import { syncLabelsToGitHub } from './label-sync-service';
import { recoverExpiredClaims } from './claim-recovery-service';
import { processChangesRequested } from './changes-recovery-service';
import { syncMergedPRs } from './merge-sync-service';
import { ensureWorkerPoolAlive } from './worker-supervisor-service';
import { captureQueueSnapshot, formatQueueSnapshot } from './queue-snapshot-service';
import { detectStuckIssues } from '../stuck-issue-service';
import { checkWorkerHealth } from '../worker-health-service';
import { createAlert, dedupeAlert } from '../alert-service';
import {
  recordRunStart,
  recordRunStop,
  recordRunFailure,
  updateRunStats,
  recordCycle,
} from './dispatcher-runs';
import { loadProjectsConfig, type ProjectConfig } from '../../config';
import { getEffectiveConfig } from '../project-config-service';
import type { ProjectConfig as DbProjectConfig } from '../project-config-service';
import type {
  DispatcherStatus, DispatcherConfig, DispatcherStatusSnapshot,
  CycleResult, CycleAction, QueueSnapshot,
} from './dispatcher-types';

// Module state
let currentStatus: DispatcherStatus = 'stopped';
let currentRunId: string | null = null;
let currentProjectId: string | null = null;
let currentConfig: DispatcherConfig | null = null;
let startedAt: string | null = null;
let heartbeatAt: string | null = null;
let cycleCount = 0;
let lastCycleDurationMs: number | null = null;
let lastError: string | null = null;
let loopTimer: ReturnType<typeof setTimeout> | null = null;
let stopRequested = false;
let pauseRequested = false;

// Realtime subscribers
const subscribers = new Set<(event: unknown) => void>();

export function subscribeDispatcher(cb: (event: unknown) => void): () => void {
  subscribers.add(cb);
  return () => subscribers.delete(cb);
}

function broadcast(eventType: string, data: unknown) {
  for (const cb of subscribers) {
    try { cb({ type: eventType, data }); } catch (err) { console.error('Dispatcher subscriber error:', err); }
  }
}

function generateRunId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `d-${ts}-${rand}`;
}

export function getDispatcherStatus(): DispatcherStatusSnapshot {
  return {
    status: currentStatus,
    runId: currentRunId,
    projectId: currentProjectId,
    startedAt,
    heartbeatAt,
    cycleCount,
    lastCycleDurationMs,
    lockHeld: getLockState().held,
    lockOwner: getLockState().owner,
    error: lastError || undefined,
  };
}

export async function startDispatcher(config: DispatcherConfig): Promise<boolean> {
  if (currentStatus === 'running' || currentStatus === 'paused' || currentStatus === 'starting') {
    emitDispatcherEvent({
      projectId: config.projectId,
      level: 'warn',
      category: 'lifecycle',
      message: `Dispatcher already ${currentStatus}`,
    });
    return false;
  }

  // Set transitional status to prevent re-entry during async lock acquisition
  currentStatus = 'starting';

  // Acquire MySQL lock
  const locked = await acquireLock(config.projectId);
  if (!locked) {
    lastError = 'Failed to acquire dispatcher lock — another instance may be running';
    currentStatus = 'error';
    broadcast('dispatcher:error', { message: lastError });
    return false;
  }

  currentConfig = config;
  currentProjectId = config.projectId;
  currentRunId = generateRunId();
  currentStatus = 'running';
  startedAt = new Date().toISOString();
  heartbeatAt = startedAt;
  cycleCount = 0;
  lastError = null;
  stopRequested = false;
  pauseRequested = false;

  emitDispatcherEvent({
    runId: currentRunId,
    projectId: config.projectId,
    level: 'event',
    category: 'lifecycle',
    message: `Dispatcher started (runId=${currentRunId}, interval=${config.intervalSeconds}s, dryRun=${config.dryRun})`,
  });

  // Record run start in database
  try {
    await recordRunStart({ runId: currentRunId, projectId: config.projectId, dryRun: config.dryRun });
  } catch (err) {
    // Non-fatal: log but continue
    emitDispatcherEvent({
      runId: currentRunId,
      projectId: config.projectId,
      level: 'warn',
      category: 'lifecycle',
      message: `Failed to record run start: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  broadcast('dispatcher:status', getDispatcherStatus());

  // Start the loop
  runLoop(config);

  return true;
}

export async function stopDispatcher(): Promise<void> {
  if (currentStatus === 'stopped') return;

  stopRequested = true;

  if (loopTimer) {
    clearTimeout(loopTimer);
    loopTimer = null;
  }

  const projectId = currentProjectId || 'unknown';

  if (currentRunId) {
    emitDispatcherEvent({
      runId: currentRunId,
      projectId,
      level: 'event',
      category: 'lifecycle',
      message: 'Dispatcher stopping...',
    });
  }

  await releaseLock(projectId);

  // Record run stop in database
  if (currentRunId) {
    try {
      await recordRunStop({
        runId: currentRunId,
        stoppedBy: 'user',
        stopReason: 'Manual stop',
      });
    } catch (err) {
      // Non-fatal: log but continue
      emitDispatcherEvent({
        runId: currentRunId,
        projectId,
        level: 'warn',
        category: 'lifecycle',
        message: `Failed to record run stop: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  currentStatus = 'stopped';
  const prevRunId = currentRunId;
  currentRunId = null;
  startedAt = null;

  emitDispatcherEvent({
    runId: prevRunId || undefined,
    projectId,
    level: 'event',
    category: 'lifecycle',
    message: 'Dispatcher stopped',
  });

  broadcast('dispatcher:status', getDispatcherStatus());
}

export function pauseDispatcher(): void {
  if (currentStatus !== 'running') return;
  pauseRequested = true;
  currentStatus = 'paused';

  emitDispatcherEvent({
    runId: currentRunId || undefined,
    projectId: currentProjectId || 'unknown',
    level: 'event',
    category: 'lifecycle',
    message: 'Dispatcher paused',
  });

  broadcast('dispatcher:status', getDispatcherStatus());
}

export function resumeDispatcher(): void {
  if (currentStatus !== 'paused' || !currentConfig) return;
  pauseRequested = false;
  currentStatus = 'running';

  emitDispatcherEvent({
    runId: currentRunId || undefined,
    projectId: currentProjectId || 'unknown',
    level: 'event',
    category: 'lifecycle',
    message: 'Dispatcher resumed',
  });

  broadcast('dispatcher:status', getDispatcherStatus());

  // Restart the loop
  runLoop(currentConfig);
}

export async function runOnce(config: DispatcherConfig): Promise<CycleResult> {
  const runId = generateRunId();
  // runOnce does not update global dispatcher state (cycleCount, heartbeatAt, etc.)
  const result = await executeCycle(config, runId, false);
  return result;
}

async function runLoop(config: DispatcherConfig): Promise<void> {
  if (stopRequested || pauseRequested) return;

  const runId = currentRunId || generateRunId();

  try {
    await executeCycle(config, runId);
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    emitDispatcherEvent({
      runId,
      projectId: config.projectId,
      level: 'error',
      category: 'error',
      message: `Cycle error: ${lastError}`,
    });
    broadcast('dispatcher:error', { message: lastError });

    // Record run failure and stop the dispatcher
    stopRequested = true;
    currentStatus = 'error';
    if (currentRunId) {
      try {
        await recordRunFailure(currentRunId, lastError);
      } catch { /* ignore */ }
    }

    // Release lock
    try {
      await releaseLock(config.projectId);
    } catch { /* ignore */ }

    broadcast('dispatcher:status', getDispatcherStatus());
    return;
  }

  // Schedule next cycle
  if (!stopRequested && !pauseRequested && currentStatus === 'running') {
    loopTimer = setTimeout(() => runLoop(config), config.intervalSeconds * 1000);
  }
}

async function executeCycle(config: DispatcherConfig, runId: string, updateGlobals = true): Promise<CycleResult> {
  const cycleStart = Date.now();
  const cycleNum = updateGlobals ? ++cycleCount : cycleCount + 1;
  const startedAtIso = new Date(cycleStart).toISOString();

  if (updateGlobals) {
    heartbeatAt = startedAtIso;
  }
  broadcast('dispatcher:cycle-start', { cycleNumber: cycleNum, runId });

  const allActions: CycleAction[] = [];
  const errors: string[] = [];

  // Load project config (YAML-based for repo info)
  let projectConfig: ProjectConfig | undefined;
  try {
    const projects = loadProjectsConfig();
    projectConfig = projects.find(p => p.project_id === config.projectId);
  } catch { /* ignore */ }

  // Load DB-based effective config for services toggle
  let dbConfig: DbProjectConfig | undefined;
  try {
    dbConfig = await getEffectiveConfig(config.projectId);
  } catch { /* ignore */ }

  const repo = dbConfig?.project?.github_repo || projectConfig?.github_repo || '';
  const projectName = projectConfig?.project_name || config.projectId;
  const services = dbConfig?.services;

  // 1. Sync GitHub issues (if enabled)
  if (!services || services.github_sync) {
    try {
      const { actions } = await syncGitHubIssuesToMySQL({
        projectId: config.projectId,
        projectName,
        repo,
        runId,
        dryRun: config.dryRun,
      });
      allActions.push(...actions);
    } catch (err) {
      const msg = `GitHub sync error: ${err instanceof Error ? err.message : String(err)}`;
      errors.push(msg);
    }
  }

  // 2. Sync labels (if enabled)
  if (!services || services.label_sync) {
    try {
      const { actions } = await syncLabelsToGitHub({
        projectId: config.projectId,
        repo,
        runId,
        dryRun: config.dryRun,
      });
      allActions.push(...actions);
    } catch (err) {
      const msg = `Label sync error: ${err instanceof Error ? err.message : String(err)}`;
      errors.push(msg);
    }
  }

  // 3. Recover expired claims (if enabled)
  if (!services || services.claim_recovery) {
    try {
      const { actions } = await recoverExpiredClaims({
        projectId: config.projectId,
        repo,
        runId,
        dryRun: config.dryRun,
      });
      allActions.push(...actions);
    } catch (err) {
      const msg = `Claim recovery error: ${err instanceof Error ? err.message : String(err)}`;
      errors.push(msg);
    }
  }

  // 4. Process changes_requested (if enabled)
  if (!services || services.changes_recovery) {
    try {
      const { actions } = await processChangesRequested({
        projectId: config.projectId,
        repo,
        runId,
        dryRun: config.dryRun,
      });
      allActions.push(...actions);
    } catch (err) {
      const msg = `Changes recovery error: ${err instanceof Error ? err.message : String(err)}`;
      errors.push(msg);
    }
  }

  // 5. Sync merged PRs (if enabled)
  if (!services || services.merge_sync) {
    try {
      const { actions } = await syncMergedPRs({
        projectId: config.projectId,
        repo,
        runId,
        dryRun: config.dryRun,
      });
      allActions.push(...actions);
    } catch (err) {
      const msg = `Merge sync error: ${err instanceof Error ? err.message : String(err)}`;
      errors.push(msg);
    }
  }

  // 6. Ensure worker pool (if enabled and not dry-run)
  if ((!services || services.worker_supervisor) && !config.dryRun) {
    try {
      const { actions } = await ensureWorkerPoolAlive({
        projectId: config.projectId,
        maxDevWorkers: config.maxDevWorkers,
        maxReviewWorkers: config.maxReviewWorkers,
        runId,
        dryRun: false,
      });
      allActions.push(...actions);
    } catch (err) {
      const msg = `Worker supervisor error: ${err instanceof Error ? err.message : String(err)}`;
      errors.push(msg);
    }
  }

  // 7. Health checks (stuck issues, worker health) — skip alert creation in dry-run mode
  let alertCount = 0;
  if (!config.dryRun) {
    try {
      const stuckIssues = await detectStuckIssues(config.projectId);
      for (const si of stuckIssues) {
        const title = `Stuck: ${si.workflow_state} #${si.issue_id}`;
        const isDup = await dedupeAlert(config.projectId, 'stuck-issue', title);
        if (!isDup) {
          await createAlert({
            project_id: config.projectId,
            issue_id: si.issue_id,
            severity: si.stuck_duration_minutes > 120 ? 'critical' : 'warn',
            category: 'stuck-issue',
            title,
            message: `Issue #${si.issue_id} has been in ${si.workflow_state} for ${si.stuck_duration_minutes} minutes. ${si.reason}`,
          });
          alertCount++;
        }
      }
    } catch (err) {
      // Non-fatal
      emitDispatcherEvent({
        runId,
        projectId: config.projectId,
        level: 'warn',
        category: 'error',
        message: `Stuck issue detection error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    try {
      const healthIssues = await checkWorkerHealth(config.projectId);
      for (const hi of healthIssues) {
        const title = `Worker ${hi.issue_type}: ${hi.worker_id}`;
        const isDup = await dedupeAlert(config.projectId, 'worker-health', title);
        if (!isDup) {
          await createAlert({
            project_id: config.projectId,
            worker_id: hi.worker_id,
            severity: hi.issue_type === 'process_died' ? 'critical' : 'warn',
            category: 'worker-health',
            title,
            message: hi.message,
            payload: hi.details,
          });
          alertCount++;
        }
      }
    } catch (err) {
      // Non-fatal
      emitDispatcherEvent({
        runId,
        projectId: config.projectId,
        level: 'warn',
        category: 'error',
        message: `Worker health check error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  } else {
    // Dry-run: emit detection results as events only
    try {
      const stuckIssues = await detectStuckIssues(config.projectId);
      if (stuckIssues.length > 0) {
        emitDispatcherEvent({
          runId,
          projectId: config.projectId,
          level: 'info',
          category: 'stuck-issue',
          message: `[dry-run] Found ${stuckIssues.length} stuck issues (alerts not created)`,
        });
      }
    } catch { /* non-fatal */ }
  }

  // 8. Capture queue snapshot
  const queueSnapshot = await captureQueueSnapshot(config.projectId, runId);

  // Broadcast queue snapshot
  broadcast('dispatcher:queue', queueSnapshot);

  // 9. Log cycle summary
  const durationMs = Date.now() - cycleStart;
  if (updateGlobals) {
    lastCycleDurationMs = durationMs;
  }

  const summary = formatQueueSnapshot(queueSnapshot);
  emitDispatcherEvent({
    runId,
    projectId: config.projectId,
    level: 'event',
    category: 'queue',
    message: `[cycle ${cycleNum}] ${summary} | actions=${allActions.length} errors=${errors.length} alerts=${alertCount} duration=${durationMs}ms`,
    payload: { queueSnapshot, actionCount: allActions.length, errorCount: errors.length, alertCount },
  });

  // Broadcast cycle end
  const result: CycleResult = {
    cycleNumber: cycleNum,
    startedAt: startedAtIso,
    finishedAt: new Date().toISOString(),
    durationMs,
    actions: allActions,
    errors,
    queueSnapshot,
  };

  broadcast('dispatcher:cycle-end', result);

  // Record cycle in database (only for real dispatcher runs, not runOnce)
  if (updateGlobals) {
    try {
      await recordCycle({
        runId,
        cycleIndex: cycleNum,
        startedAt: startedAtIso,
        durationMs,
        actionsTaken: allActions.length,
        errors: errors.length,
        queueSnapshot,
        errorDetails: errors.length > 0 ? errors : undefined,
      });
    } catch (err) {
      // Non-fatal: log but continue
      emitDispatcherEvent({
        runId,
        projectId: config.projectId,
        level: 'warn',
        category: 'lifecycle',
        message: `Failed to record cycle: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  // Update run stats
  if (updateGlobals) {
    try {
      await updateRunStats(runId, allActions.length, errors.length);
    } catch { /* ignore */ }
  }

  // Log errors
  for (const err of errors) {
    emitDispatcherEvent({
      runId,
      projectId: config.projectId,
      level: 'error',
      category: 'error',
      message: err,
    });
  }

  return result;
}

export function getDispatcherConfig(): DispatcherConfig | null {
  return currentConfig ? { ...currentConfig } : null;
}
