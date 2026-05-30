import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLogLine } from './log-stream-service';

test('parseLogLine classifies error and warning lines', () => {
  assert.equal(parseLogLine('ERROR failed to process', 'B-01').level, 'error');
  assert.equal(parseLogLine('warning: retry later', 'B-01').level, 'warn');
});

test('parseLogLine preserves raw content and worker name', () => {
  const line = parseLogLine('normal progress', 'C-02');
  assert.equal(line.level, 'info');
  assert.equal(line.worker, 'C-02');
  assert.equal(line.raw, 'normal progress');
});
