import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { emitDispatcherEvent, getRecentDispatcherEvents, clearRingBuffer } from './dispatcher-events';

describe('dispatcher-events', () => {
  beforeEach(() => {
    clearRingBuffer();
  });

  describe('emitDispatcherEvent', () => {
    it('creates an event with all fields', () => {
      const event = emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'info',
        category: 'lifecycle',
        message: 'Test event',
      });

      assert.ok(event.id);
      assert.equal(event.projectId, 'ZTSB');
      assert.equal(event.level, 'info');
      assert.equal(event.category, 'lifecycle');
      assert.equal(event.message, 'Test event');
      assert.ok(event.createdAt);
    });

    it('includes runId when provided', () => {
      const event = emitDispatcherEvent({
        runId: 'test-run-123',
        projectId: 'ZTSB',
        level: 'event',
        category: 'github-sync',
        message: 'Sync complete',
      });

      assert.equal(event.runId, 'test-run-123');
    });

    it('includes payload when provided', () => {
      const event = emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'debug',
        category: 'queue',
        message: 'Queue snapshot',
        payload: { ready_dev: 5, dev_ing: 2 },
      });

      assert.deepEqual(event.payload, { ready_dev: 5, dev_ing: 2 });
    });

    it('redacts secrets in payload', () => {
      const event = emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'info',
        category: 'lifecycle',
        message: 'Config loaded',
        payload: { token: 'secret123', name: 'test' },
      });

      assert.equal(event.payload?.token, '[REDACTED]');
      assert.equal(event.payload?.name, 'test');
    });
  });

  describe('getRecentDispatcherEvents', () => {
    it('returns events in reverse chronological order', () => {
      emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'info',
        category: 'lifecycle',
        message: 'First event',
      });
      emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'info',
        category: 'lifecycle',
        message: 'Second event',
      });

      const events = getRecentDispatcherEvents({ limit: 10 });
      assert.equal(events.length, 2);
      assert.equal(events[0].message, 'Second event');
      assert.equal(events[1].message, 'First event');
    });

    it('filters by projectId', () => {
      emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'info',
        category: 'lifecycle',
        message: 'ZTSB event',
      });
      emitDispatcherEvent({
        projectId: 'OTHER',
        level: 'info',
        category: 'lifecycle',
        message: 'Other event',
      });

      const events = getRecentDispatcherEvents({ projectId: 'ZTSB' });
      assert.equal(events.length, 1);
      assert.equal(events[0].message, 'ZTSB event');
    });

    it('filters by minimum level', () => {
      emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'debug',
        category: 'lifecycle',
        message: 'Debug event',
      });
      emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'error',
        category: 'lifecycle',
        message: 'Error event',
      });

      const events = getRecentDispatcherEvents({ level: 'warn' });
      assert.equal(events.length, 1);
      assert.equal(events[0].message, 'Error event');
    });

    it('filters by category', () => {
      emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'info',
        category: 'github-sync',
        message: 'GitHub sync',
      });
      emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'info',
        category: 'claim-recovery',
        message: 'Claim recovery',
      });

      const events = getRecentDispatcherEvents({ category: 'github-sync' });
      assert.equal(events.length, 1);
      assert.equal(events[0].message, 'GitHub sync');
    });

    it('respects limit', () => {
      for (let i = 0; i < 10; i++) {
        emitDispatcherEvent({
          projectId: 'ZTSB',
          level: 'info',
          category: 'lifecycle',
          message: `Event ${i}`,
        });
      }

      const events = getRecentDispatcherEvents({ limit: 3 });
      assert.equal(events.length, 3);
    });
  });

  describe('clearRingBuffer', () => {
    it('removes all events', () => {
      emitDispatcherEvent({
        projectId: 'ZTSB',
        level: 'info',
        category: 'lifecycle',
        message: 'Test',
      });

      clearRingBuffer();
      const events = getRecentDispatcherEvents({});
      assert.equal(events.length, 0);
    });
  });
});
