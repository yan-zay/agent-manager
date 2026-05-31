import { Router, Request, Response } from 'express';
import { getAllowedTransitionTargets, getIssues, getIssueById, transitionIssueWithAudit } from '../services/issue-service';
import { getIssueLogs } from '../services/issue-log-service';
import { getPullRequestStatus } from '../services/github-service';
import { success, error, paginated } from '../utils/result';
import { getErrorMessage, getErrorStatus, parsePositiveInt } from '../utils/http';
import { publishIssueChanged } from '../ws';

export const issuesRouter = Router();

issuesRouter.get('/', async (req: Request, res: Response) => {
  try {
    const page = parsePositiveInt(req.query.page, { name: 'page', defaultValue: 1 });
    const limit = parsePositiveInt(req.query.limit, { name: 'limit', defaultValue: 20, max: 100 });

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
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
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
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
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
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

issuesRouter.get('/:id/transitions', async (req: Request, res: Response) => {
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

    res.json(success({
      from: issue.workflow_state,
      transitions: getAllowedTransitionTargets(issue.workflow_state),
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

issuesRouter.post('/:id/transition', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string);
    if (isNaN(id)) {
      res.status(400).json(error('Invalid issue ID'));
      return;
    }

    const toState = typeof req.body?.to_state === 'string' ? req.body.to_state.trim() : '';
    if (!toState) {
      res.status(400).json(error('Missing required field: to_state'));
      return;
    }

    const currentIssue = await getIssueById(id);
    if (!currentIssue) {
      res.status(404).json(error(`Issue #${id} not found`));
      return;
    }

    let verifiedPrNumber: number | undefined;

    if (currentIssue.workflow_state === 'waiting_merge' && toState === 'completed') {
      if (!currentIssue.current_pr_number) {
        res.status(409).json(error('Cannot complete: no PR associated with this issue'));
        return;
      }

      const prStatus = await getPullRequestStatus(currentIssue.github_repo, currentIssue.current_pr_number);
      if (!prStatus.ok) {
        res.status(409).json(error(prStatus.error || 'Cannot verify PR merge status'));
        return;
      }
      if (!prStatus.merged) {
        res.status(409).json(error(`Cannot complete: PR #${currentIssue.current_pr_number} is not merged`));
        return;
      }
      verifiedPrNumber = currentIssue.current_pr_number;
    }

    const result = await transitionIssueWithAudit(id, toState, { verifiedPrNumber });

    if (!result.success) {
      res.status(409).json(error(result.error || 'Transition failed'));
      return;
    }

    if (result.issue) {
      void publishIssueChanged(result.issue, result.logId).catch(err => {
        console.error('[ws] Failed to publish issue change:', err);
      });
    }

    res.json(success({
      issue: result.issue,
      logId: result.logId,
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});
