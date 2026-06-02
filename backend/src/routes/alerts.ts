import { Router, Request, Response } from 'express';
import { listAlerts, resolveAlert, getAlertSummary } from '../services/alert-service';
import { success, error, paginated } from '../utils/result';
import { getErrorMessage, getErrorStatus, parsePositiveInt, parseNonNegativeInt } from '../utils/http';

export const alertsRouter = Router();

alertsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const limit = parsePositiveInt(req.query.limit, { name: 'limit', defaultValue: 50, max: 200 });
    const offset = parseNonNegativeInt(req.query.offset, { name: 'offset', defaultValue: 0 });

    const result = await listAlerts({
      project_id: req.query.project_id as string,
      status: req.query.status as string,
      severity: req.query.severity as string,
      category: req.query.category as string,
      limit,
      offset,
    });

    res.json(paginated(result.alerts, result.total, Math.floor(offset / limit) + 1, limit));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

alertsRouter.get('/summary', async (req: Request, res: Response) => {
  try {
    const projectId = req.query.project_id as string | undefined;
    const summary = await getAlertSummary(projectId);
    res.json(success(summary));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

alertsRouter.post('/:id/resolve', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (isNaN(id)) {
      res.status(400).json(error('Invalid alert ID'));
      return;
    }

    const resolvedBy = typeof req.body?.resolved_by === 'string' ? req.body.resolved_by.trim() : '';
    if (!resolvedBy) {
      res.status(400).json(error('Missing required field: resolved_by'));
      return;
    }

    const resolved = await resolveAlert(id, resolvedBy);
    if (!resolved) {
      res.status(404).json(error('Alert not found or already resolved'));
      return;
    }

    res.json(success({ id, resolved: true }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});
