import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpError, parsePositiveInt } from './http';

test('parsePositiveInt returns the default for missing values', () => {
  assert.equal(parsePositiveInt(undefined, { name: 'page', defaultValue: 1 }), 1);
  assert.equal(parsePositiveInt('', { name: 'limit', defaultValue: 20 }), 20);
});

test('parsePositiveInt clamps to max', () => {
  assert.equal(parsePositiveInt('500', { name: 'limit', defaultValue: 20, max: 100 }), 100);
});

test('parsePositiveInt rejects invalid values', () => {
  assert.throws(
    () => parsePositiveInt('-1', { name: 'page', defaultValue: 1 }),
    (err) => err instanceof HttpError && err.statusCode === 400
  );
  assert.throws(
    () => parsePositiveInt('1.5', { name: 'page', defaultValue: 1 }),
    (err) => err instanceof HttpError && err.statusCode === 400
  );
});
