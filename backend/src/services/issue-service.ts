import { query, queryOne, execute, withTransaction } from '../db';
import { writeLog } from './issue-log-service';

// State machine: legal transitions
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  'new': ['ready_dev', 'cancelled'],
  'ready_dev': ['dev_ing'],
  'dev_ing': ['ready_review', 'blocked'],
  'ready_review': ['review_ing'],
  'review_ing': ['waiting_merge', 'changes_requested', 'blocked'],
  'changes_requested': ['ready_dev'],
  'waiting_merge': ['completed', 'blocked'],
  'blocked': ['ready_dev', 'ready_review'],
};

const ANY_TO = ['blocked', 'cancelled'];

export function isValidTransition(from: string, to: string): boolean {
  const allowed = ALLOWED_TRANSITIONS[from] || [];
  if (allowed.includes(to)) return true;
  if (ANY_TO.includes(to)) return true;
  return false;
}

export interface IssueRow {
  id: number;
  project_id: string;
  github_repo: string;
  github_issue_number: number;
  github_title: string;
  workflow_state: string;
  issue_type: string;
  priority: string;
  risk_level: string;
  claimed_by: string | null;
  claimed_by_role: string | null;
  claim_expires_at: string | null;
  claim_heartbeat_at: string | null;
  current_pr_number: number | null;
  current_pr_url: string | null;
  conflict_group: string | null;
  attempt_count: number;
  max_attempts: number;
  last_error: string | null;
  result_summary: string | null;
  created_at: string;
  updated_at: string;
}

export interface IssueListParams {
  project_id?: string;
  state?: string;
  priority?: string;
  search?: string;
  page: number;
  limit: number;
}

export async function getIssues(params: IssueListParams) {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.project_id) {
    conditions.push('project_id = ?');
    values.push(params.project_id);
  }
  if (params.state) {
    conditions.push('workflow_state = ?');
    values.push(params.state);
  }
  if (params.priority) {
    conditions.push('priority = ?');
    values.push(params.priority);
  }
  if (params.search) {
    conditions.push('github_title LIKE ?');
    values.push(`%${params.search}%`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const offset = (params.page - 1) * params.limit;

  const [rows, countResult] = await Promise.all([
    query<IssueRow>(
      `SELECT * FROM issues ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...values, params.limit, offset]
    ),
    queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM issues ${where}`,
      values
    ),
  ]);

  return {
    issues: rows,
    total: countResult?.cnt || 0,
  };
}

export async function getIssueById(id: number): Promise<IssueRow | null> {
  return queryOne<IssueRow>('SELECT * FROM issues WHERE id = ?', [id]);
}

export interface TransitionResult {
  success: boolean;
  error?: string;
  issue?: IssueRow;
  logId?: number;
}

export async function transitionIssue(
  issueId: number,
  toState: string
): Promise<TransitionResult> {
  const issue = await getIssueById(issueId);
  if (!issue) {
    return { success: false, error: `Issue #${issueId} not found` };
  }

  const fromState = issue.workflow_state;

  if (!isValidTransition(fromState, toState)) {
    return {
      success: false,
      error: `Invalid transition: ${fromState} -> ${toState} is not allowed`,
    };
  }

  if (fromState === 'waiting_merge' && toState === 'completed') {
    if (!issue.current_pr_number) {
      return {
        success: false,
        error: 'Cannot complete: no PR associated with this issue',
      };
    }
  }

  const result = await execute(
    `UPDATE issues
     SET workflow_state = ?,
         claimed_by = NULL,
         claimed_by_role = NULL,
         claim_token = NULL,
         claim_expires_at = NULL,
         updated_at = NOW(3)
     WHERE id = ? AND workflow_state = ?`,
    [toState, issueId, fromState]
  );

  if (result.affectedRows !== 1) {
    return {
      success: false,
      error: `Transition failed: expected state '${fromState}' but issue was modified by another process`,
    };
  }

  const updatedIssue = await getIssueById(issueId);
  return { success: true, issue: updatedIssue! };
}

export function getTransitionError(fromState: string, toState: string): string | null {
  if (!isValidTransition(fromState, toState)) {
    return `Invalid transition: ${fromState} -> ${toState} is not allowed`;
  }
  return null;
}

export async function transitionIssueWithAudit(
  issueId: number,
  toState: string
): Promise<TransitionResult> {
  return withTransaction(async (client) => {
    const issue = await client.queryOne<IssueRow>(
      'SELECT * FROM issues WHERE id = ? FOR UPDATE',
      [issueId]
    );

    if (!issue) {
      return { success: false, error: `Issue #${issueId} not found` };
    }

    const fromState = issue.workflow_state;

    if (!isValidTransition(fromState, toState)) {
      return {
        success: false,
        error: `Invalid transition: ${fromState} -> ${toState} is not allowed`,
      };
    }

    if (fromState === 'waiting_merge' && toState === 'completed' && !issue.current_pr_number) {
      return {
        success: false,
        error: 'Cannot complete: no PR associated with this issue',
      };
    }

    const result = await client.execute(
      `UPDATE issues
       SET workflow_state = ?,
           claimed_by = NULL,
           claimed_by_role = NULL,
           claim_token = NULL,
           claim_expires_at = NULL,
           updated_at = NOW(3)
       WHERE id = ? AND workflow_state = ?`,
      [toState, issueId, fromState]
    );

    if (result.affectedRows !== 1) {
      return {
        success: false,
        error: `Transition failed: expected state '${fromState}' but issue was modified by another process`,
      };
    }

    const updatedIssue = await client.queryOne<IssueRow>('SELECT * FROM issues WHERE id = ?', [issueId]);
    if (!updatedIssue) {
      throw new Error(`Issue #${issueId} disappeared after transition`);
    }

    const logId = await writeLog({
      issue_id: issueId,
      project_id: issue.project_id,
      github_repo: issue.github_repo,
      github_issue_number: issue.github_issue_number,
      event_type: 'state_changed',
      from_state: fromState,
      to_state: toState,
      actor_role: 'human',
      actor_name: 'ai_factory-manager',
      message: `Manual transition: ${fromState} -> ${toState}`,
      payload: { source: 'ai_factory-manager', method: 'POST /issues/:id/transition' },
    }, client);

    return { success: true, issue: updatedIssue, logId };
  });
}

export async function getIssuesByState(projectId: string) {
  const rows = await query<{ workflow_state: string; cnt: number }>(
    `SELECT workflow_state, COUNT(*) AS cnt
     FROM issues
     WHERE project_id = ?
     GROUP BY workflow_state`,
    [projectId]
  );
  return rows;
}
