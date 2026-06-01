// GitHub Issue sync — pull issues from GitHub and upsert into MySQL

import { query, queryOne, execute } from '../../db';
import { emitDispatcherEvent } from './dispatcher-events';
import { getGithubToken, githubFetch } from './github-helpers';
import type { CycleAction, IssueRow } from './dispatcher-types';

interface GitHubIssue {
  number: number;
  title: string;
  state: string;
  labels: Array<{ name: string }>;
  assignees: Array<{ login: string }>;
  updated_at: string;
  body?: string;
  html_url: string;
}

export async function syncGitHubIssuesToMySQL(params: {
  projectId: string;
  projectName: string;
  repo: string;
  runId?: string;
  dryRun: boolean;
}): Promise<{ synced: number; actions: CycleAction[] }> {
  const { projectId, projectName, repo, runId, dryRun } = params;
  const actions: CycleAction[] = [];
  const token = getGithubToken();

  if (!token) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'error',
      category: 'github-sync',
      message: 'GH_TOKEN not set — cannot sync GitHub issues',
    });
    return { synced: 0, actions };
  }

  let page = 1;
  const perPage = 100;
  const maxPages = 10;
  let synced = 0;

  while (page <= maxPages) {
    let issues: GitHubIssue[];
    try {
      const resp = await githubFetch(
        `https://api.github.com/repos/${repo}/issues?state=open&per_page=${perPage}&page=${page}`,
        token
      );
      if (!resp.ok) {
        emitDispatcherEvent({
          runId, projectId,
          level: 'warn',
          category: 'github-sync',
          message: `GitHub issues fetch failed (page ${page}): ${resp.status} ${resp.statusText}`,
        });
        break;
      }
      issues = await resp.json() as GitHubIssue[];
    } catch (err) {
      emitDispatcherEvent({
        runId, projectId,
        level: 'error',
        category: 'github-sync',
        message: `GitHub issues fetch error: ${err instanceof Error ? err.message : String(err)}`,
      });
      break;
    }

    if (!issues || issues.length === 0) break;

    for (const issue of issues) {
      // Skip pull requests (GitHub returns PRs as issues too)
      if ((issue as unknown as { pull_request?: unknown }).pull_request) continue;

      const num = issue.number;
      const title = issue.title;
      const ghState = issue.state;
      const labelsJson = JSON.stringify(issue.labels || []);
      const assigneesJson = JSON.stringify(issue.assignees || []);
      const ghUpdatedAt = issue.updated_at;

      // Determine initial workflow_state from GitHub labels
      let workflowState = 'new';
      for (const lbl of issue.labels || []) {
        const match = lbl.name.match(/^state:(.+)$/);
        if (match) {
          workflowState = match[1].replace(/-/g, '_');
          break;
        }
      }

      // Check if issue already exists in MySQL
      const existing = await queryOne<{ id: number }>(
        `SELECT id FROM issues WHERE github_repo = ? AND github_issue_number = ?`,
        [repo, num]
      );

      if (dryRun) {
        actions.push({
          category: 'github-sync',
          action: existing ? 'update' : 'insert',
          issueNumber: num,
          detail: `${existing ? 'UPDATE' : 'INSERT'} issue #${num}: ${title}`,
        });
        synced++;
        continue;
      }

      if (!existing) {
        // INSERT new issue
        const url = `https://github.com/${repo}/issues/${num}`;
        // Convert ISO 8601 to MySQL datetime format
        const mysqlUpdatedAt = ghUpdatedAt ? new Date(ghUpdatedAt).toISOString().slice(0, 19).replace('T', ' ') : null;
        try {
          await execute(
            `INSERT INTO issues (
              project_id, project_name, github_repo, github_issue_number, github_issue_url,
              github_title, github_state, github_labels_json, github_assignees_json, github_updated_at,
              workflow_state, priority, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'P2', NOW(3))`,
            [projectId, projectName, repo, num, url, title, ghState, labelsJson, assigneesJson, mysqlUpdatedAt, workflowState]
          );

          // Log the sync
          const newIssue = await queryOne<{ id: number }>(
            `SELECT id FROM issues WHERE github_repo = ? AND github_issue_number = ?`,
            [repo, num]
          );
          if (newIssue) {
            await execute(
              `INSERT INTO issues_log (issue_id, project_id, github_repo, github_issue_number, event_type, from_state, to_state, actor_role, actor_name, message, payload_json)
               VALUES (?, ?, ?, ?, 'github_synced', NULL, ?, 'D', ?, ?, ?)`,
              [newIssue.id, projectId, repo, num, workflowState, `manager-${process.pid}`,
               `New issue synced from GitHub: ${workflowState}`,
               JSON.stringify({ github_title: title, github_state: ghState })]
            );
          }

          actions.push({
            category: 'github-sync',
            action: 'insert',
            issueId: newIssue?.id,
            issueNumber: num,
            toState: workflowState,
            detail: `Synced new issue #${num}: ${title}`,
          });
          synced++;
        } catch (err) {
          emitDispatcherEvent({
            runId, projectId,
            level: 'warn',
            category: 'github-sync',
            message: `Failed to insert issue #${num}: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      } else {
        // UPDATE existing issue — only GitHub mirror fields, NOT workflow_state
        const mysqlUpdatedAt = ghUpdatedAt ? new Date(ghUpdatedAt).toISOString().slice(0, 19).replace('T', ' ') : null;
        try {
          await execute(
            `UPDATE issues SET
              github_title = ?, github_state = ?, github_labels_json = ?,
              github_assignees_json = ?, github_updated_at = ?, updated_at = NOW(3)
            WHERE id = ?`,
            [title, ghState, labelsJson, assigneesJson, mysqlUpdatedAt, existing.id]
          );
          actions.push({
            category: 'github-sync',
            action: 'update',
            issueId: existing.id,
            issueNumber: num,
            detail: `Updated mirror for issue #${num}`,
          });
          synced++;
        } catch (err) {
          emitDispatcherEvent({
            runId, projectId,
            level: 'warn',
            category: 'github-sync',
            message: `Failed to update issue #${num}: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    }

    if (issues.length < perPage) break;
    page++;
  }

  if (synced > 0) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'event',
      category: 'github-sync',
      message: `Synced ${synced} GitHub issues to MySQL`,
    });
  } else {
    emitDispatcherEvent({
      runId, projectId,
      level: 'debug',
      category: 'github-sync',
      message: 'Synced 0 GitHub issues',
    });
  }

  return { synced, actions };
}
