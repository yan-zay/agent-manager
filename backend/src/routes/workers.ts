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
    const lines = Math.min(Math.max(parseInt(req.query.lines as string) || 20, 1), 200);

    // Find log files matching this worker
    const logsDir = PATHS.logsDir;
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
