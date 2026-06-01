import { query } from '../db';

export interface StuckIssue {
  issue_id: number;
  workflow_state: string;
  stuck_duration_minutes: number;
  reason: string;
}

export async function detectStuckIssues(projectId: string): Promise<StuckIssue[]> {
  const results: StuckIssue[] = [];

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

  // 2. review_ing > 1 hour
  const stuckReview = await query<{ id: number; updated_at: string }>(
    `SELECT id, updated_at
     FROM issues
     WHERE project_id = ? AND workflow_state = 'review_ing'
       AND updated_at < DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
    [projectId]
  );
  for (const issue of stuckReview) {
    const updatedAt = new Date(issue.updated_at).getTime();
    const minutes = Math.round((Date.now() - updatedAt) / 60000);
    results.push({
      issue_id: issue.id,
      workflow_state: 'review_ing',
      stuck_duration_minutes: minutes,
      reason: 'In review for over 1 hour',
    });
  }

  // 3. waiting_merge > 2 hours
  const stuckMerge = await query<{ id: number; updated_at: string }>(
    `SELECT id, updated_at
     FROM issues
     WHERE project_id = ? AND workflow_state = 'waiting_merge'
       AND updated_at < DATE_SUB(NOW(), INTERVAL 2 HOUR)`,
    [projectId]
  );
  for (const issue of stuckMerge) {
    const updatedAt = new Date(issue.updated_at).getTime();
    const minutes = Math.round((Date.now() - updatedAt) / 60000);
    results.push({
      issue_id: issue.id,
      workflow_state: 'waiting_merge',
      stuck_duration_minutes: minutes,
      reason: 'Waiting for merge for over 2 hours',
    });
  }

  // 4. blocked > 24 hours
  const stuckBlocked = await query<{ id: number; updated_at: string }>(
    `SELECT id, updated_at
     FROM issues
     WHERE project_id = ? AND workflow_state = 'blocked'
       AND updated_at < DATE_SUB(NOW(), INTERVAL 24 HOUR)`,
    [projectId]
  );
  for (const issue of stuckBlocked) {
    const updatedAt = new Date(issue.updated_at).getTime();
    const minutes = Math.round((Date.now() - updatedAt) / 60000);
    results.push({
      issue_id: issue.id,
      workflow_state: 'blocked',
      stuck_duration_minutes: minutes,
      reason: 'Blocked for over 24 hours',
    });
  }

  // 5. changes_requested > 24 hours
  const stuckChanges = await query<{ id: number; updated_at: string }>(
    `SELECT id, updated_at
     FROM issues
     WHERE project_id = ? AND workflow_state = 'changes_requested'
       AND updated_at < DATE_SUB(NOW(), INTERVAL 24 HOUR)`,
    [projectId]
  );
  for (const issue of stuckChanges) {
    const updatedAt = new Date(issue.updated_at).getTime();
    const minutes = Math.round((Date.now() - updatedAt) / 60000);
    results.push({
      issue_id: issue.id,
      workflow_state: 'changes_requested',
      stuck_duration_minutes: minutes,
      reason: 'Changes requested for over 24 hours — no response',
    });
  }

  return results;
}
