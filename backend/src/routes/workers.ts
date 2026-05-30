import { Router, Request, Response } from 'express';
import { getAllWorkers, startWorker, stopWorker, restartWorker } from '../services/worker-service';
import { success, error } from '../utils/result';
import { publishWorkersChanged } from '../ws';

export const workersRouter = Router();

workersRouter.get('/', (_req: Request, res: Response) => {
  try {
    const workers = getAllWorkers();
    res.json(success(workers));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

workersRouter.post('/:role/start', async (req: Request, res: Response) => {
  try {
    const role = (req.params.role as string).toUpperCase();
    if (role !== 'B' && role !== 'C') {
      res.status(400).json(error('Role must be "B" or "C"'));
      return;
    }

    const projectId = (req.body.project_id as string) || 'ZTSB';
    const result = startWorker(role, projectId);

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
      role,
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

workersRouter.post('/:workerId/stop', async (req: Request, res: Response) => {
  try {
    const workerId = req.params.workerId as string;
    const result = stopWorker(workerId);

    if (!result.success) {
      res.status(400).json(error(result.error || 'Failed to stop worker'));
      return;
    }

    void publishWorkersChanged().catch(err => {
      console.error('[ws] Failed to publish worker change:', err);
    });

    res.json(success({ workerId, stopped: true }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

workersRouter.post('/:workerId/restart', async (req: Request, res: Response) => {
  try {
    const workerId = req.params.workerId as string;
    const result = restartWorker(workerId);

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
      restarted: true,
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});
