import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';

// --- Mock db module via require.cache ---
/* eslint-disable @typescript-eslint/no-explicit-any */
const mockQuery = mock.fn() as any;
const mockQueryOne = mock.fn() as any;
const mockExecute = mock.fn() as any;

const dbPath = require.resolve('../db');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    query: mockQuery,
    queryOne: mockQueryOne,
    execute: mockExecute,
  },
} as NodeModule;

// --- Mock project-config-service via require.cache ---
const mockGetEffectiveConfig = mock.fn() as any;

const configPath = require.resolve('./project-config-service');
require.cache[configPath] = {
  id: configPath,
  filename: configPath,
  loaded: true,
  exports: {
    getEffectiveConfig: mockGetEffectiveConfig,
    getDefaultConfig: mock.fn(),
    getProjectConfig: mock.fn(),
    validateProjectConfig: mock.fn(),
    updateProjectConfig: mock.fn(),
    resetProjectConfig: mock.fn(),
  },
} as NodeModule;

const stuckIssueService = require('./stuck-issue-service') as typeof import('./stuck-issue-service');

function resetMocks() {
  mockQuery.mock.resetCalls();
  mockQueryOne.mock.resetCalls();
  mockExecute.mock.resetCalls();
  mockGetEffectiveConfig.mock.resetCalls();
}

beforeEach(() => {
  resetMocks();
});

function makeConfig(claimTtlSeconds: number) {
  return {
    dispatcher: { interval_seconds: 30, dry_run: false, auto_start: false },
    workers: {
      b_count: 1,
      c_count: 1,
      claim_ttl_seconds: claimTtlSeconds,
      max_attempts: 3,
      restart_on_crash: false,
      max_restart_attempts: 2,
    },
    github: { rate_limit_threshold: 100, retry_max: 2, retry_backoff_ms: 500 },
    safety: { require_manual_start: true, allow_real_run: true },
  };
}

describe('detectStuckIssues — threshold calculation', () => {
  it('uses default claim_ttl_seconds (300) when config is unavailable', async () => {
    mockGetEffectiveConfig.mock.mockImplementation(() => Promise.reject(new Error('config unavailable')));
    mockQuery.mock.mockImplementation(() => Promise.resolve([]));

    const result = await stuckIssueService.detectStuckIssues('proj-1');
    assert.deepEqual(result, []);
    // 5 queries: dev_ing, review_ing, waiting_merge, blocked, changes_requested
    assert.equal(mockQuery.mock.callCount(), 5);
  });

  it('reads claim_ttl_seconds from effective config', async () => {
    mockGetEffectiveConfig.mock.mockImplementation(() => Promise.resolve(makeConfig(600)));
    mockQuery.mock.mockImplementation(() => Promise.resolve([]));

    const result = await stuckIssueService.detectStuckIssues('proj-1');
    assert.deepEqual(result, []);
    assert.equal(mockQuery.mock.callCount(), 5);
    assert.equal(mockGetEffectiveConfig.mock.callCount(), 1);
  });
});

describe('detectStuckIssues — detection logic', () => {
  beforeEach(() => {
    mockGetEffectiveConfig.mock.mockImplementation(() => Promise.resolve(makeConfig(300)));
  });

  it('reports expired dev_ing claims as stuck', async () => {
    const pastTime = new Date(Date.now() - 600000).toISOString(); // 10 min ago
    let callIndex = 0;
    mockQuery.mock.mockImplementation(() => {
      callIndex++;
      if (callIndex === 1) {
        return Promise.resolve([
          { id: 10, workflow_state: 'dev_ing', claim_expires_at: pastTime },
        ]);
      }
      return Promise.resolve([]);
    });

    const result = await stuckIssueService.detectStuckIssues('proj-1');
    assert.equal(result.length, 1);
    assert.equal(result[0].issue_id, 10);
    assert.equal(result[0].workflow_state, 'dev_ing');
    assert.ok(result[0].stuck_duration_minutes >= 9);
    assert.ok(result[0].reason.includes('Claim expired'));
  });

  it('reports stuck review_ing issues', async () => {
    const pastTime = new Date(Date.now() - 7200000).toISOString(); // 2 hours ago
    let callIndex = 0;
    mockQuery.mock.mockImplementation(() => {
      callIndex++;
      if (callIndex === 2) {
        return Promise.resolve([{ id: 20, updated_at: pastTime }]);
      }
      return Promise.resolve([]);
    });

    const result = await stuckIssueService.detectStuckIssues('proj-1');
    assert.equal(result.length, 1);
    assert.equal(result[0].issue_id, 20);
    assert.equal(result[0].workflow_state, 'review_ing');
    assert.ok(result[0].reason.includes('review'));
  });

  it('reports stuck waiting_merge issues', async () => {
    const pastTime = new Date(Date.now() - 14400000).toISOString(); // 4 hours ago
    let callIndex = 0;
    mockQuery.mock.mockImplementation(() => {
      callIndex++;
      if (callIndex === 3) {
        return Promise.resolve([{ id: 30, updated_at: pastTime }]);
      }
      return Promise.resolve([]);
    });

    const result = await stuckIssueService.detectStuckIssues('proj-1');
    assert.equal(result.length, 1);
    assert.equal(result[0].issue_id, 30);
    assert.equal(result[0].workflow_state, 'waiting_merge');
    assert.ok(result[0].reason.includes('merge'));
  });

  it('reports stuck blocked issues', async () => {
    const pastTime = new Date(Date.now() - 86400000 * 2).toISOString(); // 2 days ago
    let callIndex = 0;
    mockQuery.mock.mockImplementation(() => {
      callIndex++;
      if (callIndex === 4) {
        return Promise.resolve([{ id: 40, updated_at: pastTime }]);
      }
      return Promise.resolve([]);
    });

    const result = await stuckIssueService.detectStuckIssues('proj-1');
    assert.equal(result.length, 1);
    assert.equal(result[0].issue_id, 40);
    assert.equal(result[0].workflow_state, 'blocked');
    assert.ok(result[0].reason.includes('Blocked'));
  });

  it('reports stuck changes_requested issues', async () => {
    const pastTime = new Date(Date.now() - 86400000 * 2).toISOString(); // 2 days ago
    let callIndex = 0;
    mockQuery.mock.mockImplementation(() => {
      callIndex++;
      if (callIndex === 5) {
        return Promise.resolve([{ id: 50, updated_at: pastTime }]);
      }
      return Promise.resolve([]);
    });

    const result = await stuckIssueService.detectStuckIssues('proj-1');
    assert.equal(result.length, 1);
    assert.equal(result[0].issue_id, 50);
    assert.equal(result[0].workflow_state, 'changes_requested');
    assert.ok(result[0].reason.includes('Changes requested'));
  });

  it('returns empty array when no issues are stuck', async () => {
    mockQuery.mock.mockImplementation(() => Promise.resolve([]));

    const result = await stuckIssueService.detectStuckIssues('proj-1');
    assert.deepEqual(result, []);
  });

  it('aggregates stuck issues from multiple categories', async () => {
    const pastTime1 = new Date(Date.now() - 600000).toISOString();
    const pastTime2 = new Date(Date.now() - 7200000).toISOString();
    let callIndex = 0;
    mockQuery.mock.mockImplementation(() => {
      callIndex++;
      if (callIndex === 1) {
        return Promise.resolve([{ id: 10, workflow_state: 'dev_ing', claim_expires_at: pastTime1 }]);
      }
      if (callIndex === 2) {
        return Promise.resolve([{ id: 20, updated_at: pastTime2 }]);
      }
      return Promise.resolve([]);
    });

    const result = await stuckIssueService.detectStuckIssues('proj-1');
    assert.equal(result.length, 2);
    assert.equal(result[0].issue_id, 10);
    assert.equal(result[1].issue_id, 20);
  });
});
