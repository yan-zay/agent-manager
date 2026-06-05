import { Router, Request, Response } from 'express';
import { getAllowedTransitionTargets, getIssues, getIssueById, transitionIssueWithAudit, refreshIssueFromGitHub } from '../services/issue-service';
import type { IssueRow } from '../services/issue-service';
import { getIssueLogs, writeLog } from '../services/issue-log-service';
import { getPullRequestStatus } from '../services/github-service';
import { withTransaction } from '../db';
import { success, error, paginated } from '../utils/result';
import { getErrorMessage, getErrorStatus, parsePositiveInt } from '../utils/http';
import { publishIssueChanged } from '../ws';

export const issuesRouter = Router();

issuesRouter.get('/', async (req: Request, res: Response) => {
  try {
    const page = parsePositiveInt(req.query.page, { name: 'page', defaultValue: 1 });
    const limit = parsePositiveInt(req.query.limit, { name: 'limit', defaultValue: 20, max: 100 });

    const MAX_PARAM_LENGTH = 200;
    const project_id = req.query.project_id as string;
    const state = req.query.state as string;
    const priority = req.query.priority as string;
    const search = req.query.search as string;

    if (project_id && project_id.length > MAX_PARAM_LENGTH) {
      res.status(400).json(error('project_id exceeds maximum length'));
      return;
    }
    if (state && state.length > MAX_PARAM_LENGTH) {
      res.status(400).json(error('state exceeds maximum length'));
      return;
    }
    if (priority && priority.length > MAX_PARAM_LENGTH) {
      res.status(400).json(error('priority exceeds maximum length'));
      return;
    }
    if (search && search.length > MAX_PARAM_LENGTH) {
      res.status(400).json(error('search exceeds maximum length'));
      return;
    }

    const result = await getIssues({
      project_id,
      state,
      priority,
      search,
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
    const id = parseInt(req.params.id as string, 10);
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
    const id = parseInt(req.params.id as string, 10);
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
    const id = parseInt(req.params.id as string, 10);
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
    const id = parseInt(req.params.id as string, 10);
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

// Retry a stuck/blocked/cancelled issue
const RETRYABLE_STATES = new Set(['blocked', 'cancelled', 'changes_requested']);

issuesRouter.post('/:id/retry', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (isNaN(id)) {
      res.status(400).json(error('Invalid issue ID'));
      return;
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason) {
      res.status(400).json(error('Missing required field: reason'));
      return;
    }

    const issue = await getIssueById(id);
    if (!issue) {
      res.status(404).json(error(`Issue #${id} not found`));
      return;
    }

    if (!RETRYABLE_STATES.has(issue.workflow_state)) {
      res.status(409).json(error(
        `Cannot retry issue in state '${issue.workflow_state}'. Retryable states: blocked, cancelled, changes_requested`
      ));
      return;
    }

    // Determine target state: blocked/cancelled -> ready_dev, changes_requested -> ready_dev
    const toState = 'ready_dev';

    const result = await withTransaction(async (client) => {
      const updateResult = await client.execute(
        `UPDATE issues
         SET workflow_state = ?,
             claimed_by = NULL,
             claimed_by_role = NULL,
             claim_token = NULL,
             claim_expires_at = NULL,
             attempt_count = attempt_count + 1,
             updated_at = NOW(3)
         WHERE id = ? AND workflow_state = ?`,
        [toState, id, issue.workflow_state]
      );

      if (updateResult.affectedRows !== 1) {
        return { success: false, error: 'Issue was modified by another process' };
      }

      const updatedIssue = await client.queryOne<IssueRow>(
        'SELECT * FROM issues WHERE id = ?',
        [id]
      );

      const logId = await writeLog({
        issue_id: id,
        project_id: issue.project_id,
        github_repo: issue.github_repo,
        github_issue_number: issue.github_issue_number,
        event_type: 'retry',
        from_state: issue.workflow_state,
        to_state: toState,
        actor_role: 'human',
        actor_name: 'ai_factory-manager',
        message: `Retry: ${issue.workflow_state} -> ${toState}. Reason: ${reason}`,
        payload: { source: 'ai_factory-manager', method: 'POST /issues/:id/retry', reason },
      }, client);

      return { success: true, issue: updatedIssue, logId };
    });

    if (!result.success) {
      res.status(409).json(error(result.error || 'Retry failed'));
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

// Refresh issue data from GitHub
issuesRouter.post('/:id/refresh', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (isNaN(id)) {
      res.status(400).json(error('Invalid issue ID'));
      return;
    }

    const issue = await getIssueById(id);
    if (!issue) {
      res.status(404).json(error(`Issue #${id} not found`));
      return;
    }

    const result = await refreshIssueFromGitHub(issue);
    if (!result.success) {
      res.status(502).json(error(result.error || 'Refresh failed'));
      return;
    }

    if (result.issue) {
      void publishIssueChanged(result.issue).catch(err => {
        console.error('[ws] Failed to publish issue change:', err);
      });
    }

    res.json(success({ issue: result.issue }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});
