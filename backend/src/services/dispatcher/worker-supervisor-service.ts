// Worker supervisor — ensure worker pool is alive

import { emitDispatcherEvent } from './dispatcher-events';
import { getAllWorkers, startWorker } from '../worker-service';
import type { CycleAction } from './dispatcher-types';

export interface WorkerPoolStatus {
  role: string;
  desired: number;
  active: number;
  idle: number;
  working: number;
  halted: number;
  stopped: number;
  stale: number;
}

export async function ensureWorkerPoolAlive(params: {
  projectId: string;
  maxDevWorkers: number;
  maxReviewWorkers: number;
  runId?: string;
  dryRun: boolean;
}): Promise<{ actions: CycleAction[]; poolStatus: WorkerPoolStatus[] }> {
  const { projectId, maxDevWorkers, maxReviewWorkers, runId, dryRun } = params;
  const actions: CycleAction[] = [];

  // Get current workers
  let workers: Awaited<ReturnType<typeof getAllWorkers>>;
  try {
    workers = await getAllWorkers();
  } catch (err) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'error',
      category: 'worker-supervisor',
      message: `Failed to get workers: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { actions, poolStatus: [] };
  }

  // Filter workers for this project (managed workers have projectId, external workers may not)
  const projectWorkers = workers.filter(w =>
    w.status !== 'stopped' && (w.projectId === projectId || w.projectId === null)
  );

  const bActive = projectWorkers.filter(w => w.role === 'B' && w.status !== 'stopped' && w.status !== 'halted');
  const cActive = projectWorkers.filter(w => w.role === 'C' && w.status !== 'stopped' && w.status !== 'halted');
  const bHalted = projectWorkers.filter(w => w.role === 'B' && w.status === 'halted');
  const cHalted = projectWorkers.filter(w => w.role === 'C' && w.status === 'halted');

  const poolStatus: WorkerPoolStatus[] = [
    {
      role: 'B',
      desired: maxDevWorkers,
      active: bActive.length,
      idle: bActive.filter(w => w.status === 'idle').length,
      working: bActive.filter(w => w.status === 'working').length,
      halted: bHalted.length,
      stopped: 0,
      stale: bActive.filter(w => w.status === 'starting').length,
    },
    {
      role: 'C',
      desired: maxReviewWorkers,
      active: cActive.length,
      idle: cActive.filter(w => w.status === 'idle').length,
      working: cActive.filter(w => w.status === 'working').length,
      halted: cHalted.length,
      stopped: 0,
      stale: cActive.filter(w => w.status === 'starting').length,
    },
  ];

  // Check if we need to start more B workers
  if (bActive.length < maxDevWorkers) {
    const needed = maxDevWorkers - bActive.length;
    if (dryRun) {
      actions.push({
        category: 'worker-supervisor',
        action: 'start-worker',
        detail: `Would start ${needed} B worker(s) (active=${bActive.length}, desired=${maxDevWorkers})`,
      });
    } else {
      for (let i = 0; i < needed; i++) {
        try {
          await startWorker('B', projectId);
          actions.push({
            category: 'worker-supervisor',
            action: 'start-worker',
            detail: `Started B worker (active was ${bActive.length}, desired=${maxDevWorkers})`,
          });
          emitDispatcherEvent({
            runId, projectId,
            level: 'event',
            category: 'worker-supervisor',
            message: `Started B worker (pool: ${bActive.length + i + 1}/${maxDevWorkers})`,
          });
        } catch (err) {
          emitDispatcherEvent({
            runId, projectId,
            level: 'error',
            category: 'worker-supervisor',
            message: `Failed to start B worker: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    }
  }

  // Check if we need to start more C workers
  if (cActive.length < maxReviewWorkers) {
    const needed = maxReviewWorkers - cActive.length;
    if (dryRun) {
      actions.push({
        category: 'worker-supervisor',
        action: 'start-worker',
        detail: `Would start ${needed} C worker(s) (active=${cActive.length}, desired=${maxReviewWorkers})`,
      });
    } else {
      for (let i = 0; i < needed; i++) {
        try {
          await startWorker('C', projectId);
          actions.push({
            category: 'worker-supervisor',
            action: 'start-worker',
            detail: `Started C worker (active was ${cActive.length}, desired=${maxReviewWorkers})`,
          });
          emitDispatcherEvent({
            runId, projectId,
            level: 'event',
            category: 'worker-supervisor',
            message: `Started C worker (pool: ${cActive.length + i + 1}/${maxReviewWorkers})`,
          });
        } catch (err) {
          emitDispatcherEvent({
            runId, projectId,
            level: 'error',
            category: 'worker-supervisor',
            message: `Failed to start C worker: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    }
  }

  return { actions, poolStatus };
}
