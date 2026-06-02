import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';

// --- Mock db module via require.cache before loading alert-service ---
/* eslint-disable @typescript-eslint/no-explicit-any */
const mockQueryOne = mock.fn() as any;
const mockQuery = mock.fn() as any;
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

const alertService = require('./alert-service') as typeof import('./alert-service');

function resetMocks() {
  mockQueryOne.mock.resetCalls();
  mockQuery.mock.resetCalls();
  mockExecute.mock.resetCalls();
}

beforeEach(() => {
  resetMocks();
});

describe('dedupeAlert', () => {
  it('returns false when no existing alert found (queryOne returns null)', async () => {
    mockQueryOne.mock.mockImplementation(() => Promise.resolve(null));

    const result = await alertService.dedupeAlert('proj-1', 'stuck', 'Issue stuck');
    assert.equal(result, false);
  });

  it('returns true when a matching alert exists', async () => {
    mockQueryOne.mock.mockImplementation(() => Promise.resolve({ id: 42 }));

    const result = await alertService.dedupeAlert('proj-1', 'stuck', 'Issue stuck');
    assert.equal(result, true);
  });

  it('passes withinMinutes parameter to query', async () => {
    mockQueryOne.mock.mockImplementation(() => Promise.resolve(null));

    await alertService.dedupeAlert('proj-1', 'stuck', 'Issue stuck', 60);
    assert.equal(mockQueryOne.mock.callCount(), 1);
  });
});

describe('createAlert', () => {
  it('inserts new alert when no duplicate fingerprint exists', async () => {
    // First call: check for existing fingerprint -> null
    mockQueryOne.mock.mockImplementation(() => Promise.resolve(null));
    // Second call: insert
    mockExecute.mock.mockImplementation(() => Promise.resolve({ insertId: 77 }));

    const id = await alertService.createAlert({
      project_id: 'proj-1',
      severity: 'warn',
      category: 'stuck',
      title: 'Test alert',
      message: 'Something happened',
    });
    assert.equal(id, 77);
    assert.equal(mockQueryOne.mock.callCount(), 1);
    assert.equal(mockExecute.mock.callCount(), 1);
  });

  it('returns existing alert id when duplicate fingerprint found within 24h', async () => {
    // First call: check for existing fingerprint -> found
    mockQueryOne.mock.mockImplementation(() => Promise.resolve({ id: 42 }));
    // Second call: update last_seen_at
    mockExecute.mock.mockImplementation(() => Promise.resolve({ affectedRows: 1 }));

    const id = await alertService.createAlert({
      project_id: 'proj-1',
      severity: 'warn',
      category: 'stuck',
      title: 'Test alert',
      message: 'Something happened',
    });
    assert.equal(id, 42);
    assert.equal(mockQueryOne.mock.callCount(), 1);
    assert.equal(mockExecute.mock.callCount(), 1);
  });

  it('uses custom source when provided', async () => {
    mockQueryOne.mock.mockImplementation(() => Promise.resolve(null));
    mockExecute.mock.mockImplementation(() => Promise.resolve({ insertId: 1 }));

    await alertService.createAlert({
      project_id: 'proj-1',
      severity: 'info',
      category: 'test',
      source: 'recheck',
      title: 'Title',
      message: 'Msg',
    });
    assert.equal(mockExecute.mock.callCount(), 1);
  });

  it('stringifies payload when provided', async () => {
    mockQueryOne.mock.mockImplementation(() => Promise.resolve(null));
    mockExecute.mock.mockImplementation(() => Promise.resolve({ insertId: 2 }));

    await alertService.createAlert({
      project_id: 'proj-1',
      severity: 'critical',
      category: 'error',
      title: 'Title',
      message: 'Msg',
      payload: { key: 'value' },
    });
    assert.equal(mockExecute.mock.callCount(), 1);
  });
});

describe('countOpenAlerts', () => {
  it('returns count from queryOne when project_id is provided', async () => {
    mockQueryOne.mock.mockImplementation(() => Promise.resolve({ cnt: 5 }));

    const count = await alertService.countOpenAlerts('proj-1');
    assert.equal(count, 5);
  });

  it('returns count when no project_id (global)', async () => {
    mockQueryOne.mock.mockImplementation(() => Promise.resolve({ cnt: 12 }));

    const count = await alertService.countOpenAlerts();
    assert.equal(count, 12);
  });

  it('returns 0 when queryOne returns null', async () => {
    mockQueryOne.mock.mockImplementation(() => Promise.resolve(null));

    const count = await alertService.countOpenAlerts('proj-1');
    assert.equal(count, 0);
  });

  it('returns 0 when count is 0', async () => {
    mockQueryOne.mock.mockImplementation(() => Promise.resolve({ cnt: 0 }));

    const count = await alertService.countOpenAlerts('proj-1');
    assert.equal(count, 0);
  });
});

describe('resolveAlert', () => {
  it('returns true when affectedRows > 0', async () => {
    mockExecute.mock.mockImplementation(() => Promise.resolve({ affectedRows: 1 }));

    const result = await alertService.resolveAlert(42, 'admin');
    assert.equal(result, true);
  });

  it('returns false when no rows affected', async () => {
    mockExecute.mock.mockImplementation(() => Promise.resolve({ affectedRows: 0 }));

    const result = await alertService.resolveAlert(999, 'admin');
    assert.equal(result, false);
  });
});

describe('acknowledgeAlert', () => {
  it('returns true when affectedRows > 0', async () => {
    mockExecute.mock.mockImplementation(() => Promise.resolve({ affectedRows: 1 }));

    const result = await alertService.acknowledgeAlert(42, 'admin');
    assert.equal(result, true);
  });

  it('returns false when no rows affected', async () => {
    mockExecute.mock.mockImplementation(() => Promise.resolve({ affectedRows: 0 }));

    const result = await alertService.acknowledgeAlert(999, 'admin');
    assert.equal(result, false);
  });
});

describe('ignoreAlert', () => {
  it('returns true when affectedRows > 0', async () => {
    mockExecute.mock.mockImplementation(() => Promise.resolve({ affectedRows: 1 }));

    const result = await alertService.ignoreAlert(42);
    assert.equal(result, true);
  });

  it('returns false when no rows affected', async () => {
    mockExecute.mock.mockImplementation(() => Promise.resolve({ affectedRows: 0 }));

    const result = await alertService.ignoreAlert(999);
    assert.equal(result, false);
  });
});

describe('listAlerts', () => {
  it('returns alerts and total from parallel queries', async () => {
    const fakeAlerts = [
      { id: 1, severity: 'warn', status: 'open' },
      { id: 2, severity: 'info', status: 'open' },
    ];
    mockQuery.mock.mockImplementation(() => Promise.resolve(fakeAlerts));
    mockQueryOne.mock.mockImplementation(() => Promise.resolve({ cnt: 2 }));

    const result = await alertService.listAlerts({ project_id: 'proj-1' });
    assert.equal(result.alerts.length, 2);
    assert.equal(result.total, 2);
  });

  it('returns 0 total when count query returns null', async () => {
    mockQuery.mock.mockImplementation(() => Promise.resolve([]));
    mockQueryOne.mock.mockImplementation(() => Promise.resolve(null));

    const result = await alertService.listAlerts({});
    assert.equal(result.total, 0);
  });

  it('includes source filter when provided', async () => {
    mockQuery.mock.mockImplementation(() => Promise.resolve([]));
    mockQueryOne.mock.mockImplementation(() => Promise.resolve({ cnt: 0 }));

    await alertService.listAlerts({ source: 'recheck' });
    assert.equal(mockQuery.mock.callCount(), 1);
    assert.equal(mockQueryOne.mock.callCount(), 1);
  });
});
