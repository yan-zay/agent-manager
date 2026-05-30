import { DbClient, query, execute } from '../db';

export interface IssueLogRow {
  id: number;
  issue_id: number | null;
  project_id: string;
  github_repo: string;
  github_issue_number: number;
  event_type: string;
  from_state: string | null;
  to_state: string | null;
  actor_role: string | null;
  actor_name: string | null;
  claim_token: string | null;
  current_pr_number: number | null;
  message: string | null;
  payload_json: Record<string, unknown> | null;
  created_at: string;
}

export interface WriteLogParams {
  issue_id: number | null;
  project_id: string;
  github_repo: string;
  github_issue_number: number;
  event_type: string;
  from_state?: string | null;
  to_state?: string | null;
  actor_role?: string | null;
  actor_name?: string | null;
  claim_token?: string | null;
  current_pr_number?: number | null;
  message?: string | null;
  payload?: Record<string, unknown> | null;
}

export async function writeLog(params: WriteLogParams, client?: DbClient): Promise<number> {
  const executor = client || { execute };
  const result = await executor.execute(
    `INSERT INTO issues_log
     (issue_id, project_id, github_repo, github_issue_number,
      event_type, from_state, to_state, actor_role, actor_name,
      claim_token, current_pr_number, message, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.issue_id,
      params.project_id,
      params.github_repo,
      params.github_issue_number,
      params.event_type,
      params.from_state || null,
      params.to_state || null,
      params.actor_role || null,
      params.actor_name || null,
      params.claim_token || null,
      params.current_pr_number || null,
      params.message || null,
      params.payload ? JSON.stringify(params.payload) : null,
    ]
  );
  return result.insertId;
}

export async function getRecentEvents(
  projectId: string,
  limit: number = 20
): Promise<IssueLogRow[]> {
  return query<IssueLogRow>(
    `SELECT * FROM issues_log
     WHERE project_id = ?
     ORDER BY created_at DESC
     LIMIT ?`,
    [projectId, limit]
  );
}

export async function getIssueLogs(issueId: number): Promise<IssueLogRow[]> {
  return query<IssueLogRow>(
    `SELECT * FROM issues_log
     WHERE issue_id = ?
     ORDER BY created_at DESC`,
    [issueId]
  );
}

export async function getRecentLogsByType(
  projectId: string,
  eventType: string,
  limit: number = 50
): Promise<IssueLogRow[]> {
  return query<IssueLogRow>(
    `SELECT * FROM issues_log
     WHERE project_id = ? AND event_type = ?
     ORDER BY created_at DESC
     LIMIT ?`,
    [projectId, eventType, limit]
  );
}
