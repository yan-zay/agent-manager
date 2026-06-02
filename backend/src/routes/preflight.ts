import { Router, Request, Response } from 'express';
import { runPreflight, getCachedPreflight } from '../services/preflight-service';
import { success, error } from '../utils/result';
import { getErrorMessage, getErrorStatus } from '../utils/http';
import { getDefaultProjectId } from '../config';

export const preflightRouter = Router();

// GET /api/v1/preflight — get latest cached preflight results
preflightRouter.get('/', async (_req: Request, res: Response) => {
  try {
    const cached = getCachedPreflight();
    res.json(success({
      results: cached.results,
      checked_at: cached.checked_at,
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

// POST /api/v1/preflight/run — run preflight checks
preflightRouter.post('/run', async (req: Request, res: Response) => {
  try {
    const projectId = (req.body?.project_id as string) || getDefaultProjectId();
    if (!projectId) {
      res.status(400).json(error('Missing project_id'));
      return;
    }

    const results = await runPreflight(projectId);
    res.json(success({
      project_id: projectId,
      results,
      checked_at: results[0]?.checked_at || null,
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

// GET /api/v1/preflight/latest — same as GET /
preflightRouter.get('/latest', async (_req: Request, res: Response) => {
  try {
    const cached = getCachedPreflight();
    res.json(success({
      results: cached.results,
      checked_at: cached.checked_at,
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});
