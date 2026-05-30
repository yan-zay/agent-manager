import { Router, Request, Response } from 'express';
import { getIssuesByState } from '../services/issue-service';
import { getRecentEvents } from '../services/issue-log-service';
import { getAllWorkers, checkDispatcherRunning } from '../services/worker-service';
import { success, error } from '../utils/result';
import { getErrorMessage, getErrorStatus, parsePositiveInt } from '../utils/http';

export const dashboardRouter = Router();

dashboardRouter.get('/summary', async (req: Request, res: Response) => {
  try {
    const projectId = (req.query.project_id as string) || 'ZTSB';
    const states = await getIssuesByState(projectId);
    const dispatcherRunning = checkDispatcherRunning();

    res.json(success({
      projectId,
      states,
      dispatcherRunning,
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

dashboardRouter.get('/recent-events', async (req: Request, res: Response) => {
  try {
    const projectId = (req.query.project_id as string) || 'ZTSB';
    const limit = parsePositiveInt(req.query.limit, { name: 'limit', defaultValue: 20, max: 100 });
    const events = await getRecentEvents(projectId, limit);

    res.json(success(events));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

dashboardRouter.get('/worker-summary', async (_req: Request, res: Response) => {
  try {
    const workers = getAllWorkers();
    const dispatcherRunning = checkDispatcherRunning();

    res.json(success({
      workers,
      dispatcherRunning,
      total: workers.length,
      managed: workers.filter(w => w.managed).length,
      external: workers.filter(w => !w.managed).length,
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});
