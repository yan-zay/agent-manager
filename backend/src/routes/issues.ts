import { Router, Request, Response } from 'express';
import { getIssues, getIssueById, transitionIssue } from '../services/issue-service';
import { getIssueLogs, writeLog } from '../services/issue-log-service';
import { success, error, paginated } from '../utils/result';

export const issuesRouter = Router();

issuesRouter.get('/', async (req: Request, res: Response) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);

    const result = await getIssues({
      project_id: req.query.project_id as string,
      state: req.query.state as string,
      priority: req.query.priority as string,
      search: req.query.search as string,
      page,
      limit,
    });

    res.json(paginated(result.issues, result.total, page, limit));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

issuesRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string);
    if (isNaN(id)) {
      res.status(400).json(error('Invalid issue ID'));
      return;
    }

    const issue = await getIssueById(id);
    if (!issue) {
      res.status(404).json(error(`Issue #${id} not found`));
      return;
    }

    res.json(success(issue));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

issuesRouter.get('/:id/logs', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string);
    if (isNaN(id)) {
      res.status(400).json(error('Invalid issue ID'));
      return;
    }

    const logs = await getIssueLogs(id);
    res.json(success(logs));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

issuesRouter.post('/:id/transition', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string);
    if (isNaN(id)) {
      res.status(400).json(error('Invalid issue ID'));
      return;
    }

    const { to_state } = req.body;
    if (!to_state || typeof to_state !== 'string') {
      res.status(400).json(error('Missing required field: to_state'));
      return;
    }

    const currentIssue = await getIssueById(id);
    if (!currentIssue) {
      res.status(404).json(error(`Issue #${id} not found`));
      return;
    }

    const fromState = currentIssue.workflow_state;

    const result = await transitionIssue(id, to_state);

    if (!result.success) {
      res.status(409).json(error(result.error || 'Transition failed'));
      return;
    }

    const logId = await writeLog({
      issue_id: id,
      project_id: currentIssue.project_id,
      github_repo: currentIssue.github_repo,
      github_issue_number: currentIssue.github_issue_number,
      event_type: 'state_changed',
      from_state: fromState,
      to_state: to_state,
      actor_role: 'human',
      actor_name: 'ai_factory-manager',
      message: `Manual transition: ${fromState} -> ${to_state}`,
      payload: { source: 'ai_factory-manager', method: 'POST /issues/:id/transition' },
    });

    res.json(success({
      issue: result.issue,
      logId,
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});
