import { Router, Request, Response } from 'express';
import { getDefaultProjectId } from '../config';
import { getAllWorkers, startWorker, stopWorker, restartWorker } from '../services/worker-service';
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
