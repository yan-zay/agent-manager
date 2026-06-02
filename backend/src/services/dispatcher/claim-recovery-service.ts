// Claim recovery — detect and recover expired claims

import { query, withTransaction } from '../../db';
import { emitDispatcherEvent } from './dispatcher-events';
import { getEffectiveConfig } from '../project-config-service';
import type { CycleAction } from './dispatcher-types';

interface ExpiredClaim {
  id: number;
  github_issue_number: number;
  workflow_state: string;
  claimed_by: string;
  claimed_by_role: string;
  expired_seconds_ago: number;
}

export async function recoverExpiredClaims(params: {
  projectId: string;
  repo: string;
  runId?: string;
  dryRun: boolean;
}): Promise<{ recovered: number; actions: CycleAction[] }> {
  const { projectId, repo, runId, dryRun } = params;
  const actions: CycleAction[] = [];

  // Read claim TTL from project config for grace period and logging
  let claimTtlSeconds = 300;
  try {
    const config = await getEffectiveConfig(projectId);
    claimTtlSeconds = config.workers.claim_ttl_seconds;
  } catch {
    // Use default if config unavailable
  }

  // Grace period: only recover claims expired for longer than 10% of TTL
  // This prevents recovering claims that just barely expired due to clock skew
  const gracePeriodSeconds = Math.max(30, Math.floor(claimTtlSeconds * 0.1));

  let expired: ExpiredClaim[];
  try {
    expired = await query<ExpiredClaim>(
      `SELECT id, github_issue_number, workflow_state, claimed_by, claimed_by_role,
              TIMESTAMPDIFF(SECOND, claim_expires_at, NOW(3)) AS expired_seconds_ago
       FROM issues
       WHERE project_id = ?
         AND workflow_state IN ('dev_ing', 'review_ing')
         AND claim_expires_at IS NOT NULL
         AND claim_expires_at < DATE_SUB(NOW(3), INTERVAL ? SECOND)
       ORDER BY claim_expires_at ASC`,
      [projectId, gracePeriodSeconds]
    );
  } catch (err) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'error',
      category: 'claim-recovery',
      message: `Failed to query expired claims: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { recovered: 0, actions };
  }

  let recovered = 0;

  for (const issue of expired) {
    const targetState = issue.workflow_state === 'dev_ing' ? 'ready_dev' : 'ready_review';

    if (dryRun) {
      actions.push({
        category: 'claim-recovery',
        action: 'recover-claim',
        issueId: issue.id,
        issueNumber: issue.github_issue_number,
        fromState: issue.workflow_state,
        toState: targetState,
        detail: `Would recover expired claim: #${issue.github_issue_number} ${issue.workflow_state} → ${targetState} (expired ${issue.expired_seconds_ago}s, TTL=${claimTtlSeconds}s, was ${issue.claimed_by})`,
      });
      recovered++;
      continue;
    }

    try {
      const result = await withTransaction(async (client) => {
        const updateResult = await client.execute(
          `UPDATE issues SET
            workflow_state = ?,
            claimed_by = NULL,
            claimed_by_role = NULL,
            claim_token = NULL,
            claim_expires_at = NULL,
            claim_heartbeat_at = NULL,
            attempt_count = attempt_count + 1,
            updated_at = NOW(3)
          WHERE id = ? AND workflow_state = ?`,
          [targetState, issue.id, issue.workflow_state]
        );

        if (updateResult.affectedRows !== 1) {
          return false;
        }

        await client.execute(
          `INSERT INTO issues_log (issue_id, project_id, github_repo, github_issue_number, event_type, from_state, to_state, actor_role, actor_name, message, payload_json)
           VALUES (?, ?, ?, ?, 'claim_expired_recovered', ?, ?, 'D', ?, ?, ?)`,
          [
            issue.id, projectId, repo, issue.github_issue_number,
            issue.workflow_state, targetState,
            `manager-${process.pid}`,
            `Claim expired: ${issue.workflow_state} → ${targetState}, previously claimed by ${issue.claimed_by} (${issue.claimed_by_role}), expired ${issue.expired_seconds_ago}s ago.`,
            JSON.stringify({
              previous_claimed_by: issue.claimed_by,
              previous_role: issue.claimed_by_role,
              expired_seconds_ago: issue.expired_seconds_ago,
              claim_ttl_seconds: claimTtlSeconds,
            }),
          ]
        );

        return true;
      });

      if (result) {
        actions.push({
          category: 'claim-recovery',
          action: 'recover-claim',
          issueId: issue.id,
          issueNumber: issue.github_issue_number,
          fromState: issue.workflow_state,
          toState: targetState,
          detail: `Recovered expired claim: #${issue.github_issue_number} ${issue.workflow_state} → ${targetState} (was ${issue.claimed_by})`,
        });
        recovered++;

        emitDispatcherEvent({
          runId, projectId,
          level: 'event',
          category: 'claim-recovery',
          message: `Recovered expired claim: #${issue.github_issue_number} ${issue.workflow_state} → ${targetState}, was ${issue.claimed_by} (${issue.expired_seconds_ago}s ago)`,
        });
      }
    } catch (err) {
      emitDispatcherEvent({
        runId, projectId,
        level: 'error',
        category: 'claim-recovery',
        message: `Failed to recover claim for #${issue.github_issue_number}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  return { recovered, actions };
}
