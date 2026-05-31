import assert from 'node:assert/strict';
import test from 'node:test';
import { getAllowedTransitionTargets, isValidTransition } from './issue-service';

test('state machine accepts expected forward transitions', () => {
  assert.equal(isValidTransition('new', 'ready_dev'), true);
  assert.equal(isValidTransition('ready_review', 'review_ing'), true);
  assert.equal(isValidTransition('waiting_merge', 'completed'), true);
});

test('state machine accepts escape states', () => {
  assert.equal(isValidTransition('dev_ing', 'blocked'), true);
  assert.equal(isValidTransition('ready_dev', 'cancelled'), true);
});

test('state machine rejects invalid jumps', () => {
  assert.equal(isValidTransition('new', 'completed'), false);
  assert.equal(isValidTransition('new', 'dev_ing'), false);
});

test('state machine exposes allowed transition targets without duplicates', () => {
  assert.deepEqual(getAllowedTransitionTargets('waiting_merge').sort(), ['blocked', 'cancelled', 'completed'].sort());
  assert.deepEqual(getAllowedTransitionTargets('blocked').sort(), ['cancelled', 'ready_dev', 'ready_review'].sort());
});

test('state machine keeps terminal states terminal', () => {
  assert.deepEqual(getAllowedTransitionTargets('cancelled'), []);
  assert.deepEqual(getAllowedTransitionTargets('completed'), []);
  assert.equal(isValidTransition('completed', 'blocked'), false);
});
