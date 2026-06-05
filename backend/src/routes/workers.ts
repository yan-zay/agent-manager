import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { getDefaultProjectId } from '../config';
import { getAllWorkers, startWorker, stopWorker, restartWorker } from '../services/worker-service';
import { getManagedWorkers, removeWorker } from '../services/worker-registry';
import { getWorkerHealthSummary } from '../services/worker-health-service';
import { PATHS } from '../utils/paths';
import { success, error } from '../utils/result';
import { getErrorMessage, getErrorStatus } from '../utils/http';
import { publishWorkersChanged } from '../ws';

export const workersRouter = Router();

workersRouter.get('/', async (_req: Request, res: Response) => {
  try {
    const workers = await getAllWorkers();
    res.json(success(workers));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

workersRouter.post('/:role/start', async (req: Request, res: Response) => {
  try {
    const role = (req.params.role as string).toUpperCase();
    if (role !== 'B' && role !== 'C') {
      res.status(400).json(error('Role must be "B" or "C"'));
      return;
    }

    const projectId = (req.body.project_id as string) || getDefaultProjectId();
    if (projectId.length > 100 || !/^[a-zA-Z0-9_\-./]+$/.test(projectId)) {
      res.status(400).json(error('Invalid project_id: must be max 100 chars, alphanumeric with _ - . /'));
      return;
    }
    const result = await startWorker(role, projectId);

    if (!result.success) {
      res.status(500).json(error(result.error || 'Failed to start worker'));
      return;
    }

    void publishWorkersChanged(projectId).catch(err => {
      console.error('[ws] Failed to publish worker change:', err);
    });

    res.json(success({
      workerId: result.workerId,
      pid: result.pid,
      warning: result.warning,
      role,
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

workersRouter.post('/:workerId/stop', async (req: Request, res: Response) => {
  try {
    const workerId = req.params.workerId as string;
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(workerId)) {
      res.status(400).json(error('Invalid workerId format'));
      return;
    }
    const result = await stopWorker(workerId);

    if (!result.success) {
      res.status(400).json(error(result.error || 'Failed to stop worker'));
      return;
    }

    void publishWorkersChanged().catch(err => {
      console.error('[ws] Failed to publish worker change:', err);
    });

    res.json(success({ workerId, stopped: true }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

workersRouter.post('/:workerId/restart', async (req: Request, res: Response) => {
  try {
    const workerId = req.params.workerId as string;
    const result = await restartWorker(workerId);

    if (!result.success) {
      res.status(400).json(error(result.error || 'Failed to restart worker'));
      return;
    }

    void publishWorkersChanged().catch(err => {
      console.error('[ws] Failed to publish worker change:', err);
    });

    res.json(success({
      workerId: result.workerId,
      pid: result.pid,
      warning: result.warning,
      restarted: true,
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

workersRouter.get('/health', async (req: Request, res: Response) => {
  try {
    const projectId = (req.query.project_id as string) || getDefaultProjectId();
    const summary = await getWorkerHealthSummary(projectId);
    res.json(success(summary));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

workersRouter.post('/:workerId/recover', async (req: Request, res: Response) => {
  try {
    const workerId = req.params.workerId as string;
    const action = typeof req.body?.action === 'string' ? req.body.action.trim() : '';

    if (!action || !['restart', 'mark_halted', 'clear'].includes(action)) {
      res.status(400).json(error('Invalid action. Must be: restart, mark_halted, or clear'));
      return;
    }

    if (action === 'restart') {
      const result = await restartWorker(workerId);
      if (!result.success) {
        res.status(400).json(error(result.error || 'Failed to restart worker'));
        return;
      }
      void publishWorkersChanged().catch(() => {});
      res.json(success({ workerId, action: 'restart', pid: result.pid }));
      return;
    }

    if (action === 'mark_halted') {
      // Stop the worker if managed
      const stopResult = await stopWorker(workerId);
      if (!stopResult.success) {
        res.status(400).json(error(stopResult.error || 'Failed to stop worker'));
        return;
      }
      void publishWorkersChanged().catch(() => {});
      res.json(success({ workerId, action: 'mark_halted' }));
      return;
    }

    // action === 'clear' — just acknowledge, remove from registry
    const stopResult = await stopWorker(workerId);
    void publishWorkersChanged().catch(() => {});
    res.json(success({ workerId, action: 'clear', stopped: stopResult.success }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

// POST /api/v1/workers/batch-delete — bulk delete workers
workersRouter.post('/batch-delete', async (req: Request, res: Response) => {
  try {
    const ids = req.body?.worker_ids;
    if (!Array.isArray(ids) || ids.length === 0) {
      res.status(400).json(error('worker_ids must be a non-empty array'));
      return;
    }
    if (ids.length > 100) {
      res.status(400).json(error('Cannot delete more than 100 workers at once'));
      return;
    }

    const managed = await getManagedWorkers();
    const deleted: string[] = [];
    const failed: Array<{ id: string; error: string }> = [];

    // Pre-read directory listings once (avoid repeated readdir per worker)
    const statusDir = PATHS.workerStatusDir;
    const logsDir = PATHS.logsDir;
    const statusFiles = fs.existsSync(statusDir) ? await fs.promises.readdir(statusDir) : [];
    const logFiles = fs.existsSync(logsDir) ? await fs.promises.readdir(logsDir) : [];

    for (const workerId of ids) {
      try {
        // Stop if managed
        if (managed[workerId]) {
          await stopWorker(workerId);
        }
        // Remove from registry
        await removeWorker(workerId);
        // Clean up status files
        for (const f of statusFiles) {
          if (f === `${workerId}.json` || f === `${workerId}.claude.json` ||
              f === `${workerId}.status.json` || f === `${workerId}-heartbeat.ps1`) {
            await fs.promises.unlink(path.join(statusDir, f)).catch(() => {});
          }
        }
        // Clean up log files
        for (const f of logFiles) {
          if (f.startsWith(`${workerId}-`) && f.endsWith('.log')) {
            await fs.promises.unlink(path.join(logsDir, f)).catch(() => {});
          }
        }
        deleted.push(workerId);
      } catch (err) {
        failed.push({ id: workerId, error: err instanceof Error ? err.message : String(err) });
      }
    }

    void publishWorkersChanged().catch(() => {});
    res.json(success({ deleted, failed, total: ids.length }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

workersRouter.delete('/:workerId', async (req: Request, res: Response) => {
  try {
    const workerId = req.params.workerId as string;

    // Stop if managed
    const managed = await getManagedWorkers();
    if (managed[workerId]) {
      await stopWorker(workerId);
    }

    // Remove from registry
    await removeWorker(workerId);

    // Clean up heartbeat / status files (best effort)
    try {
      const statusDir = PATHS.workerStatusDir;
      if (fs.existsSync(statusDir)) {
        const files = await fs.promises.readdir(statusDir);
        const prefix = `${workerId}`;
        const matching = files.filter(f =>
          f === `${prefix}.json` ||
          f === `${prefix}.claude.json` ||
          f === `${prefix}.status.json` ||
          f === `${prefix}-heartbeat.ps1`
        );
        for (const f of matching) {
          await fs.promises.unlink(path.join(statusDir, f)).catch(() => {});
        }
      }
    } catch {
      // Status cleanup is best-effort
    }

    // Clean up log files (best effort)
    try {
      const logsDir = PATHS.logsDir;
      if (fs.existsSync(logsDir)) {
        const files = await fs.promises.readdir(logsDir);
        const prefix = `${workerId}-`;
        const matching = files.filter(f => f.startsWith(prefix) && f.endsWith('.log'));
        for (const f of matching) {
          await fs.promises.unlink(path.join(logsDir, f)).catch(() => {});
        }
      }
    } catch {
      // Log cleanup is best-effort; don't fail the request
    }

    void publishWorkersChanged().catch(() => {});
    res.json(success({ workerId, deleted: true }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

workersRouter.get('/:workerId/logs', async (req: Request, res: Response) => {
  try {
    const workerId = req.params.workerId as string;
    const lines = Math.min(Math.max(parseInt(req.query.lines as string, 10) || 20, 1), 200);

    // Validate workerId exists: check managed workers and log files
    const managed = await getManagedWorkers();
    const logsDir = PATHS.logsDir;
    const hasLogs = fs.existsSync(logsDir)
      && (await fs.promises.readdir(logsDir)).some(f => f.startsWith(`${workerId}-`) && f.endsWith('.log'));

    if (!managed[workerId] && !hasLogs) {
      res.status(404).json(error(`Worker '${workerId}' not found`));
      return;
    }

    // Find log files matching this worker
    if (!fs.existsSync(logsDir)) {
      res.json(success({ workerId, lines: [] }));
      return;
    }

    const allFiles = await fs.promises.readdir(logsDir);
    const prefix = `${workerId}-`;
    const matching = allFiles
      .filter(f => f.startsWith(prefix) && f.endsWith('.log'))
      .sort()
      .reverse();

    if (matching.length === 0) {
      res.json(success({ workerId, lines: [] }));
      return;
    }

    // Read the most recent log file
    const latestFile = path.join(logsDir, matching[0]);
    const content = await fs.promises.readFile(latestFile, 'utf-8');
    const allLines = content.split('\n').filter(l => l.length > 0);
    const tail = allLines.slice(-lines);

    res.json(success({ workerId, file: matching[0], lines: tail }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});