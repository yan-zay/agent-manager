// Merge sync — detect merged PRs and complete issues

import { query, withTransaction } from '../../db';
import { emitDispatcherEvent } from './dispatcher-events';
import { getGithubToken, githubFetch } from './github-helpers';
import type { CycleAction } from './dispatcher-types';

interface WaitingMergeIssue {
  id: number;
  github_issue_number: number;
  current_pr_number: number | null;
}

export async function syncMergedPRs(params: {
  projectId: string;
  repo: string;
  runId?: string;
  dryRun: boolean;
}): Promise<{ completed: number; actions: CycleAction[] }> {
  const { projectId, repo, runId, dryRun } = params;
  const actions: CycleAction[] = [];
  const token = getGithubToken();

  if (!token) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'warn',
      category: 'merge-sync',
      message: 'GH_TOKEN not set — skipping PR merge detection',
    });
    return { completed: 0, actions };
  }

  let issues: WaitingMergeIssue[];
  try {
    issues = await query<WaitingMergeIssue>(
      `SELECT id, github_issue_number, current_pr_number
       FROM issues
       WHERE project_id = ?
         AND workflow_state = 'waiting_merge'
         AND current_pr_number IS NOT NULL
       LIMIT 20`,
      [projectId]
    );
  } catch (err) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'error',
      category: 'merge-sync',
      message: `Failed to query waiting_merge issues: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { completed: 0, actions };
  }

  let completed = 0;

  for (const issue of issues) {
    if (!issue.current_pr_number) continue;

    try {
      const resp = await githubFetch(
        `https://api.github.com/repos/${repo}/pulls/${issue.current_pr_number}`,
        token
      );

      if (!resp.ok) {
        emitDispatcherEvent({
          runId, projectId,
          level: 'warn',
          category: 'merge-sync',
          message: `PR #${issue.current_pr_number} lookup failed: ${resp.status}`,
        });
        continue;
      }

      const pr = await resp.json() as {
        merged: boolean;
        state: string;
        mergeable: boolean | null;
        mergeable_state: string | null;
      };

      if (!pr.merged) {
        // Check for merge conflicts: mergeable=false or mergeable_state='dirty'
        const hasConflicts = pr.state === 'open' && (pr.mergeable === false || pr.mergeable_state === 'dirty');
        if (hasConflicts) {
          if (dryRun) {
            actions.push({
              category: 'merge-sync',
              action: 'block-conflict',
              issueId: issue.id,
              issueNumber: issue.github_issue_number,
              fromState: 'waiting_merge',
              toState: 'blocked',
              detail: `Would block #${issue.github_issue_number}: PR #${issue.current_pr_number} has merge conflicts`,
            });
            continue;
          }

          try {
            const result = await withTransaction(async (client) => {
              const updateResult = await client.execute(
                `UPDATE issues SET
                  workflow_state = 'blocked',
                  last_error = ?,
                  updated_at = NOW(3)
                WHERE id = ? AND workflow_state = 'waiting_merge'`,
                [`PR #${issue.current_pr_number} has merge conflicts (mergeable_state=${pr.mergeable_state}).`, issue.id]
              );

              if (updateResult.affectedRows !== 1) return false;

              await client.execute(
                `INSERT INTO issues_log (issue_id, project_id, github_repo, github_issue_number, event_type, from_state, to_state, actor_role, actor_name, message)
                 VALUES (?, ?, ?, ?, 'blocked', 'waiting_merge', 'blocked', 'D', ?, ?)`,
                [issue.id, projectId, repo, issue.github_issue_number,
                 `manager-${process.pid}`,
                 `PR #${issue.current_pr_number} has merge conflicts (CONFLICTING).`]
              );

              return true;
            });

            if (result) {
              actions.push({
                category: 'merge-sync',
                action: 'block-conflict',
                issueId: issue.id,
                issueNumber: issue.github_issue_number,
                fromState: 'waiting_merge',
                toState: 'blocked',
                detail: `Blocked #${issue.github_issue_number}: PR #${issue.current_pr_number} has merge conflicts`,
              });
            }
          } catch (err) {
            emitDispatcherEvent({
              runId, projectId,
              level: 'error',
              category: 'merge-sync',
              message: `Failed to block #${issue.github_issue_number}: ${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
        continue;
      }

      // PR is merged — complete the issue
      if (dryRun) {
        actions.push({
          category: 'merge-sync',
          action: 'complete',
          issueId: issue.id,
          issueNumber: issue.github_issue_number,
          fromState: 'waiting_merge',
          toState: 'completed',
          detail: `Would complete #${issue.github_issue_number}: PR #${issue.current_pr_number} merged`,
        });
        completed++;
        continue;
      }

      try {
        const result = await withTransaction(async (client) => {
          const updateResult = await client.execute(
            `UPDATE issues SET
              workflow_state = 'completed',
              result = 'success',
              claimed_by = NULL, claimed_by_role = NULL, claim_token = NULL,
              claim_expires_at = NULL, claim_heartbeat_at = NULL,
              result_summary = CONCAT(COALESCE(result_summary, ''), ?),
              updated_at = NOW(3)
            WHERE id = ? AND workflow_state = 'waiting_merge'`,
            [` PR #${issue.current_pr_number} merged; issue completed.`, issue.id]
          );

          if (updateResult.affectedRows !== 1) return false;

          await client.execute(
            `INSERT INTO issues_log (issue_id, project_id, github_repo, github_issue_number, event_type, from_state, to_state, actor_role, actor_name, message)
             VALUES (?, ?, ?, ?, 'completed', 'waiting_merge', 'completed', 'D', ?, ?)`,
            [issue.id, projectId, repo, issue.github_issue_number,
             `manager-${process.pid}`,
             `PR #${issue.current_pr_number} merged. Issue completed.`]
          );

          return true;
        });

        if (result) {
          actions.push({
            category: 'merge-sync',
            action: 'complete',
            issueId: issue.id,
            issueNumber: issue.github_issue_number,
            fromState: 'waiting_merge',
            toState: 'completed',
            detail: `Completed #${issue.github_issue_number}: PR #${issue.current_pr_number} merged`,
          });
          completed++;

          emitDispatcherEvent({
            runId, projectId,
            level: 'event',
            category: 'merge-sync',
            message: `Completed #${issue.github_issue_number}: PR #${issue.current_pr_number} merged`,
          });

          // Close GitHub issue (best-effort)
          try {
            await fetch(
              `https://api.github.com/repos/${repo}/issues/${issue.github_issue_number}`,
              {
                method: 'PATCH',
                headers: {
                  Accept: 'application/vnd.github+json',
                  Authorization: `Bearer ${token}`,
                  'User-Agent': 'ai-factory-manager',
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ state: 'closed', state_reason: 'completed' }),
              }
            );
          } catch { /* best-effort */ }
        }
      } catch (err) {
        emitDispatcherEvent({
          runId, projectId,
          level: 'error',
          category: 'merge-sync',
          message: `Failed to complete #${issue.github_issue_number}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    } catch (err) {
      emitDispatcherEvent({
        runId, projectId,
        level: 'error',
        category: 'merge-sync',
        message: `PR #${issue.current_pr_number} check error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  return { completed, actions };
}
