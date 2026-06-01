import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatQueueSnapshot } from './queue-snapshot-service';
import type { QueueSnapshot } from './dispatcher-types';

describe('formatQueueSnapshot', () => {
  it('formats a complete queue snapshot', () => {
    const snapshot: QueueSnapshot = {
      projectId: 'ZTSB',
      states: {
        new: 1,
        ready_dev: 2,
        dev_ing: 3,
        ready_review: 4,
        review_ing: 5,
        changes_requested: 6,
        waiting_merge: 7,
        completed: 8,
        blocked: 9,
        cancelled: 10,
      },
      expiredClaims: 2,
      capturedAt: new Date().toISOString(),
    };

    const result = formatQueueSnapshot(snapshot);
    assert.ok(result.includes('new=1'));
    assert.ok(result.includes('ready_dev=2'));
    assert.ok(result.includes('dev_ing=3'));
    assert.ok(result.includes('ready_review=4'));
    assert.ok(result.includes('review_ing=5'));
    assert.ok(result.includes('changes_req=6'));
    assert.ok(result.includes('wait_merge=7'));
    assert.ok(result.includes('completed=8'));
    assert.ok(result.includes('blocked=9'));
    assert.ok(result.includes('cancelled=10'));
    assert.ok(result.includes('expired=2'));
  });

  it('handles zero counts', () => {
    const snapshot: QueueSnapshot = {
      projectId: 'ZTSB',
      states: {
        new: 0,
        ready_dev: 0,
        dev_ing: 0,
        ready_review: 0,
        review_ing: 0,
        changes_requested: 0,
        waiting_merge: 0,
        completed: 0,
        blocked: 0,
        cancelled: 0,
      },
      expiredClaims: 0,
      capturedAt: new Date().toISOString(),
    };

    const result = formatQueueSnapshot(snapshot);
    assert.ok(result.includes('new=0'));
    assert.ok(result.includes('expired=0'));
  });
});
