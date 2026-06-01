// Queue snapshot — capture current state distribution

import { query } from '../../db';
import { emitDispatcherEvent } from './dispatcher-events';
import type { QueueSnapshot } from './dispatcher-types';

const TRACKED_STATES = [
  'new', 'ready_dev', 'dev_ing', 'ready_review', 'review_ing',
  'changes_requested', 'waiting_merge', 'completed', 'blocked', 'cancelled',
];

interface StateCountRow {
  workflow_state: string;
  cnt: number;
}

interface CountRow {
  cnt: number;
}

export async function captureQueueSnapshot(projectId: string, runId?: string): Promise<QueueSnapshot> {
  const states: Record<string, number> = {};
  for (const s of TRACKED_STATES) states[s] = 0;

  try {
    const rows = await query<StateCountRow>(
      `SELECT workflow_state, COUNT(*) AS cnt FROM issues WHERE project_id = ? GROUP BY workflow_state`,
      [projectId]
    );
    for (const row of rows) {
      states[row.workflow_state] = Number(row.cnt);
    }
  } catch (err) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'error',
      category: 'queue',
      message: `Failed to capture queue snapshot: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  let expiredClaims = 0;
  try {
    const rows = await query<CountRow>(
      `SELECT COUNT(*) AS cnt FROM issues
       WHERE project_id = ?
         AND workflow_state IN ('dev_ing', 'review_ing')
         AND claim_expires_at IS NOT NULL
         AND claim_expires_at < NOW(3)`,
      [projectId]
    );
    expiredClaims = rows[0]?.cnt ?? 0;
  } catch { /* ignore */ }

  return {
    projectId,
    states,
    expiredClaims: Number(expiredClaims),
    capturedAt: new Date().toISOString(),
  };
}

export function formatQueueSnapshot(snapshot: QueueSnapshot): string {
  const s = snapshot.states;
  return [
    `new=${s.new}`,
    `ready_dev=${s.ready_dev}`,
    `dev_ing=${s.dev_ing}`,
    `ready_review=${s.ready_review}`,
    `review_ing=${s.review_ing}`,
    `changes_req=${s.changes_requested}`,
    `wait_merge=${s.waiting_merge}`,
    `completed=${s.completed}`,
    `blocked=${s.blocked}`,
    `cancelled=${s.cancelled}`,
    `expired=${snapshot.expiredClaims}`,
  ].join(' ');
}
