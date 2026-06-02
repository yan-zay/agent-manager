// Changes recovery — process changes_requested issues

import { query, withTransaction } from '../../db';
import { emitDispatcherEvent } from './dispatcher-events';
import { getEffectiveConfig } from '../project-config-service';
import type { CycleAction } from './dispatcher-types';

interface ChangesRequestedIssue {
  id: number;
  github_issue_number: number;
  current_pr_number: number | null;
  attempt_count: number;
  max_attempts: number;
}

export async function processChangesRequested(params: {
  projectId: string;
  repo: string;
  runId?: string;
  dryRun: boolean;
}): Promise<{ processed: number; actions: CycleAction[] }> {
  const { projectId, repo, runId, dryRun } = params;
  const actions: CycleAction[] = [];

  // Read max_attempts from project config as fallback for per-issue DB values
  let configMaxAttempts = 3;
  try {
    const config = await getEffectiveConfig(projectId);
    configMaxAttempts = config.workers.max_attempts;
  } catch {
    // Use default if config unavailable
  }

  let issues: ChangesRequestedIssue[];
  try {
    issues = await query<ChangesRequestedIssue>(
      `SELECT id, github_issue_number, current_pr_number, attempt_count, max_attempts
       FROM issues
       WHERE project_id = ?
         AND workflow_state = 'changes_requested'
         AND github_state = 'open'
       LIMIT 20`,
      [projectId]
    );
  } catch (err) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'error',
      category: 'changes-recovery',
      message: `Failed to query changes_requested issues: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { processed: 0, actions };
  }

  let processed = 0;

  for (const issue of issues) {
    const effectiveMaxAttempts = issue.max_attempts || configMaxAttempts;
    if (issue.attempt_count >= effectiveMaxAttempts) {
      if (dryRun) {
        actions.push({
          category: 'changes-recovery',
          action: 'block-max-attempts',
          issueId: issue.id,
          issueNumber: issue.github_issue_number,
          fromState: 'changes_requested',
          toState: 'blocked',
          detail: `Would block issue #${issue.github_issue_number}: exceeded max_attempts (${effectiveMaxAttempts})`,
        });
        processed++;
        continue;
      }

      try {
        const result = await withTransaction(async (client) => {
          const updateResult = await client.execute(
            `UPDATE issues SET
              workflow_state = 'blocked',
              claimed_by = NULL, claimed_by_role = NULL, claim_token = NULL,
              claim_expires_at = NULL, claim_heartbeat_at = NULL,
              last_error = ?,
              updated_at = NOW(3)
            WHERE id = ? AND workflow_state = 'changes_requested'`,
            [`Exceeded max_attempts (${effectiveMaxAttempts}) after review changes requested.`, issue.id]
          );

          if (updateResult.affectedRows !== 1) return false;

          await client.execute(
            `INSERT INTO issues_log (issue_id, project_id, github_repo, github_issue_number, event_type, from_state, to_state, actor_role, actor_name, message)
             VALUES (?, ?, ?, ?, 'blocked', 'changes_requested', 'blocked', 'D', ?, ?)`,
            [issue.id, projectId, repo, issue.github_issue_number,
             `manager-${process.pid}`,
             `Exceeded max_attempts (${effectiveMaxAttempts}) after review changes requested.`]
          );

          return true;
        });

        if (result) {
          actions.push({
            category: 'changes-recovery',
            action: 'block-max-attempts',
            issueId: issue.id,
            issueNumber: issue.github_issue_number,
            fromState: 'changes_requested',
            toState: 'blocked',
            detail: `Blocked issue #${issue.github_issue_number}: exceeded max_attempts (${effectiveMaxAttempts})`,
          });
          processed++;
        }
      } catch (err) {
        emitDispatcherEvent({
          runId, projectId,
          level: 'error',
          category: 'changes-recovery',
          message: `Failed to block issue #${issue.github_issue_number}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    if (dryRun) {
      actions.push({
        category: 'changes-recovery',
        action: 're-promote',
        issueId: issue.id,
        issueNumber: issue.github_issue_number,
        fromState: 'changes_requested',
        toState: 'ready_dev',
        detail: `Would re-promote #${issue.github_issue_number} changes_requested → ready_dev (attempt ${issue.attempt_count}/${effectiveMaxAttempts})`,
      });
      processed++;
      continue;
    }

    try {
      const result = await withTransaction(async (client) => {
        const updateResult = await client.execute(
          `UPDATE issues SET
            workflow_state = 'ready_dev',
            claimed_by = NULL, claimed_by_role = NULL, claim_token = NULL,
            claim_expires_at = NULL, claim_heartbeat_at = NULL,
            updated_at = NOW(3)
          WHERE id = ? AND workflow_state = 'changes_requested'`,
          [issue.id]
        );

        if (updateResult.affectedRows !== 1) return false;

        await client.execute(
          `INSERT INTO issues_log (issue_id, project_id, github_repo, github_issue_number, event_type, from_state, to_state, actor_role, actor_name, message)
           VALUES (?, ?, ?, ?, 'state_changed', 'changes_requested', 'ready_dev', 'D', ?, ?)`,
          [issue.id, projectId, repo, issue.github_issue_number,
           `manager-${process.pid}`,
           `D re-promoted to ready_dev after review changes requested (attempt ${issue.attempt_count}/${effectiveMaxAttempts}).`]
        );

        return true;
      });

      if (result) {
        actions.push({
          category: 'changes-recovery',
          action: 're-promote',
          issueId: issue.id,
          issueNumber: issue.github_issue_number,
          fromState: 'changes_requested',
          toState: 'ready_dev',
          detail: `Re-promoted #${issue.github_issue_number} changes_requested → ready_dev (attempt ${issue.attempt_count}/${effectiveMaxAttempts})`,
        });
        processed++;

        emitDispatcherEvent({
          runId, projectId,
          level: 'event',
          category: 'changes-recovery',
          message: `Re-promoted #${issue.github_issue_number} changes_requested → ready_dev (attempt ${issue.attempt_count}/${effectiveMaxAttempts})`,
        });
      }
    } catch (err) {
      emitDispatcherEvent({
        runId, projectId,
        level: 'error',
        category: 'changes-recovery',
        message: `Failed to re-promote #${issue.github_issue_number}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  return { processed, actions };
}
