import { Router, Request, Response } from 'express';
import { getDefaultProjectId } from '../config';
import { getIssuesByState } from '../services/issue-service';
import { getRecentEvents } from '../services/issue-log-service';
import { getAllWorkers } from '../services/worker-service';
import { getDispatcherStatus } from '../services/dispatcher/dispatcher-service';
import { success, error } from '../utils/result';
import { getErrorMessage, getErrorStatus, parsePositiveInt } from '../utils/http';

export const dashboardRouter = Router();

dashboardRouter.get('/summary', async (req: Request, res: Response) => {
  try {
    const projectId = (req.query.project_id as string) || getDefaultProjectId();
    const states = await getIssuesByState(projectId);
    const dispatcherStatus = getDispatcherStatus();
    const dispatcherRunning = dispatcherStatus.status === 'running' || dispatcherStatus.status === 'paused';

    res.json(success({
      projectId,
      states,
      dispatcherRunning,
      dispatcherStatus: dispatcherStatus.status,
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

dashboardRouter.get('/recent-events', async (req: Request, res: Response) => {
  try {
    const projectId = (req.query.project_id as string) || getDefaultProjectId();
    const limit = parsePositiveInt(req.query.limit, { name: 'limit', defaultValue: 20, max: 100 });
    const events = await getRecentEvents(projectId, limit);

    res.json(success(events));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

dashboardRouter.get('/worker-summary', async (_req: Request, res: Response) => {
  try {
    const workers = await getAllWorkers();
    const dispatcherStatus = getDispatcherStatus();
    const dispatcherRunning = dispatcherStatus.status === 'running' || dispatcherStatus.status === 'paused';

    res.json(success({
      workers,
      dispatcherRunning,
      dispatcherStatus: dispatcherStatus.status,
      total: workers.length,
      managed: workers.filter(w => w.managed).length,
      external: workers.filter(w => !w.managed).length,
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});
