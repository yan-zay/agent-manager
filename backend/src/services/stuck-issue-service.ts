import { query } from '../db';
import { getEffectiveConfig } from './project-config-service';

export interface StuckIssue {
  issue_id: number;
  workflow_state: string;
  stuck_duration_minutes: number;
  reason: string;
}

export async function detectStuckIssues(projectId: string): Promise<StuckIssue[]> {
  const results: StuckIssue[] = [];

  // Read claim TTL from config and derive stuck thresholds
  let claimTtlSeconds = 300;
  try {
    const config = await getEffectiveConfig(projectId);
    claimTtlSeconds = config.workers.claim_ttl_seconds;
  } catch {
    // Use default if config unavailable
  }

  // Thresholds derived from claim_ttl_seconds:
  //   dev_ing: claim_ttl (the claim itself expires)
  //   review_ing: 12x claim_ttl (default 1h)
  //   waiting_merge: 24x claim_ttl (default 2h)
  //   blocked / changes_requested: 48x claim_ttl (default 24h)
  const reviewThresholdSeconds = 12 * claimTtlSeconds;
  const mergeThresholdSeconds = 24 * claimTtlSeconds;
  const blockedThresholdSeconds = 48 * claimTtlSeconds;

  // 1. dev_ing with expired claim
  const expiredClaims = await query<{
    id: number;
    workflow_state: string;
    claim_expires_at: string;
  }>(
    `SELECT id, workflow_state, claim_expires_at
     FROM issues
     WHERE project_id = ? AND workflow_state = 'dev_ing' AND claim_expires_at < NOW()`,
    [projectId]
  );
  for (const issue of expiredClaims) {
    const expiresAt = new Date(issue.claim_expires_at).getTime();
    const minutes = Math.round((Date.now() - expiresAt) / 60000);
    results.push({
      issue_id: issue.id,
      workflow_state: issue.workflow_state,
      stuck_duration_minutes: minutes,
      reason: 'Claim expired — worker may have crashed or lost heartbeat',
    });
  }

  // 2. review_ing > threshold (default 1 hour)
  const stuckReview = await query<{ id: number; updated_at: string }>(
    `SELECT id, updated_at
     FROM issues
     WHERE project_id = ? AND workflow_state = 'review_ing'
       AND updated_at < DATE_SUB(NOW(), INTERVAL ? SECOND)`,
    [projectId, reviewThresholdSeconds]
  );
  for (const issue of stuckReview) {
    const updatedAt = new Date(issue.updated_at).getTime();
    const minutes = Math.round((Date.now() - updatedAt) / 60000);
    results.push({
      issue_id: issue.id,
      workflow_state: 'review_ing',
      stuck_duration_minutes: minutes,
      reason: `In review for over ${Math.round(reviewThresholdSeconds / 60)} minutes`,
    });
  }

  // 3. waiting_merge > threshold (default 2 hours)
  const stuckMerge = await query<{ id: number; updated_at: string }>(
    `SELECT id, updated_at
     FROM issues
     WHERE project_id = ? AND workflow_state = 'waiting_merge'
       AND updated_at < DATE_SUB(NOW(), INTERVAL ? SECOND)`,
    [projectId, mergeThresholdSeconds]
  );
  for (const issue of stuckMerge) {
    const updatedAt = new Date(issue.updated_at).getTime();
    const minutes = Math.round((Date.now() - updatedAt) / 60000);
    results.push({
      issue_id: issue.id,
      workflow_state: 'waiting_merge',
      stuck_duration_minutes: minutes,
      reason: `Waiting for merge for over ${Math.round(mergeThresholdSeconds / 60)} minutes`,
    });
  }

  // 4. blocked > threshold (default 24 hours)
  const stuckBlocked = await query<{ id: number; updated_at: string }>(
    `SELECT id, updated_at
     FROM issues
     WHERE project_id = ? AND workflow_state = 'blocked'
       AND updated_at < DATE_SUB(NOW(), INTERVAL ? SECOND)`,
    [projectId, blockedThresholdSeconds]
  );
  for (const issue of stuckBlocked) {
    const updatedAt = new Date(issue.updated_at).getTime();
    const minutes = Math.round((Date.now() - updatedAt) / 60000);
    results.push({
      issue_id: issue.id,
      workflow_state: 'blocked',
      stuck_duration_minutes: minutes,
      reason: `Blocked for over ${Math.round(blockedThresholdSeconds / 3600)} hours`,
    });
  }

  // 5. changes_requested > threshold (default 24 hours)
  const stuckChanges = await query<{ id: number; updated_at: string }>(
    `SELECT id, updated_at
     FROM issues
     WHERE project_id = ? AND workflow_state = 'changes_requested'
       AND updated_at < DATE_SUB(NOW(), INTERVAL ? SECOND)`,
    [projectId, blockedThresholdSeconds]
  );
  for (const issue of stuckChanges) {
    const updatedAt = new Date(issue.updated_at).getTime();
    const minutes = Math.round((Date.now() - updatedAt) / 60000);
    results.push({
      issue_id: issue.id,
      workflow_state: 'changes_requested',
      stuck_duration_minutes: minutes,
      reason: `Changes requested for over ${Math.round(blockedThresholdSeconds / 3600)} hours — no response`,
    });
  }

  return results;
}
