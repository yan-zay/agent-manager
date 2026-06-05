import { Router, Request, Response } from 'express';
import {
  listAlerts,
  resolveAlert,
  acknowledgeAlert,
  ignoreAlert,
  recheckAlerts,
  getAlertSummary,
} from '../services/alert-service';
import { success, error, paginated } from '../utils/result';
import { getErrorMessage, getErrorStatus, parsePositiveInt, parseNonNegativeInt } from '../utils/http';

export const alertsRouter = Router();

alertsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const limit = parsePositiveInt(req.query.limit, { name: 'limit', defaultValue: 50, max: 200 });
    const offset = parseNonNegativeInt(req.query.offset, { name: 'offset', defaultValue: 0 });

    const MAX_PARAM_LENGTH = 200;
    const project_id = req.query.project_id as string;
    const status = req.query.status as string;
    const severity = req.query.severity as string;
    const category = req.query.category as string;
    const source = req.query.source as string;
    const fingerprint = req.query.fingerprint as string;

    for (const [name, val] of Object.entries({ project_id, status, severity, category, source, fingerprint })) {
      if (val && val.length > MAX_PARAM_LENGTH) {
        res.status(400).json(error(`${name} exceeds maximum length`));
        return;
      }
    }

    const result = await listAlerts({
      project_id,
      status,
      severity,
      category,
      source,
      fingerprint,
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

alertsRouter.post('/recheck', async (req: Request, res: Response) => {
  try {
    const projectId = typeof req.body?.project_id === 'string' ? req.body.project_id.trim() : '';
    if (!projectId) {
      res.status(400).json(error('Missing required field: project_id'));
      return;
    }

    const created = await recheckAlerts(projectId);
    res.json(success({ created }));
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

alertsRouter.post('/:id/ack', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (isNaN(id)) {
      res.status(400).json(error('Invalid alert ID'));
      return;
    }

    const acknowledgedBy = typeof req.body?.acknowledged_by === 'string' ? req.body.acknowledged_by.trim() : '';
    if (!acknowledgedBy) {
      res.status(400).json(error('Missing required field: acknowledged_by'));
      return;
    }

    const acknowledged = await acknowledgeAlert(id, acknowledgedBy);
    if (!acknowledged) {
      res.status(404).json(error('Alert not found or not in open status'));
      return;
    }

    res.json(success({ id, acknowledged: true }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

alertsRouter.post('/:id/ignore', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (isNaN(id)) {
      res.status(400).json(error('Invalid alert ID'));
      return;
    }

    const ignored = await ignoreAlert(id);
    if (!ignored) {
      res.status(404).json(error('Alert not found or already resolved/ignored'));
      return;
    }

    res.json(success({ id, ignored: true }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});
