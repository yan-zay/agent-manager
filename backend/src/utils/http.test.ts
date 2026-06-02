import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseNonNegativeInt, parsePositiveInt, HttpError, getErrorStatus, getErrorMessage } from './http';

describe('parseNonNegativeInt', () => {
  const opts = { name: 'limit', defaultValue: 20, max: 200 };

  it('returns default for undefined', () => {
    assert.equal(parseNonNegativeInt(undefined, opts), 20);
  });

  it('returns default for null', () => {
    assert.equal(parseNonNegativeInt(null, opts), 20);
  });

  it('returns default for empty string', () => {
    assert.equal(parseNonNegativeInt('', opts), 20);
  });

  it('returns default for whitespace-only string', () => {
    assert.equal(parseNonNegativeInt('   ', opts), 20);
  });

  it('accepts 0', () => {
    assert.equal(parseNonNegativeInt('0', opts), 0);
  });

  it('accepts positive integers', () => {
    assert.equal(parseNonNegativeInt('42', opts), 42);
  });

  it('accepts numeric 0', () => {
    assert.equal(parseNonNegativeInt(0, opts), 0);
  });

  it('rejects negative numbers', () => {
    assert.throws(() => parseNonNegativeInt('-1', opts), HttpError);
    assert.throws(() => parseNonNegativeInt('-100', opts), (err: unknown) => {
      return err instanceof HttpError && err.statusCode === 400;
    });
  });

  it('rejects non-integer numbers', () => {
    assert.throws(() => parseNonNegativeInt('3.14', opts), HttpError);
  });

  it('rejects non-numeric strings', () => {
    assert.throws(() => parseNonNegativeInt('abc', opts), HttpError);
  });

  it('clamps to max', () => {
    assert.equal(parseNonNegativeInt('500', opts), 200);
  });

  it('does not clamp when value equals max', () => {
    assert.equal(parseNonNegativeInt('200', opts), 200);
  });

  it('works without max option', () => {
    const noMax = { name: 'offset', defaultValue: 0 };
    assert.equal(parseNonNegativeInt('99999', noMax), 99999);
  });
});

describe('parsePositiveInt', () => {
  const opts = { name: 'page', defaultValue: 1, max: 100 };

  it('returns default for undefined', () => {
    assert.equal(parsePositiveInt(undefined, opts), 1);
  });

  it('returns default for null', () => {
    assert.equal(parsePositiveInt(null, opts), 1);
  });

  it('returns default for empty string', () => {
    assert.equal(parsePositiveInt('', opts), 1);
  });

  it('returns default for whitespace-only string', () => {
    assert.equal(parsePositiveInt('  ', opts), 1);
  });

  it('accepts 1', () => {
    assert.equal(parsePositiveInt('1', opts), 1);
  });

  it('rejects 0 (not positive)', () => {
    assert.throws(() => parsePositiveInt('0', opts), HttpError);
  });

  it('rejects negative numbers', () => {
    assert.throws(() => parsePositiveInt('-5', opts), HttpError);
  });

  it('clamps to max', () => {
    assert.equal(parsePositiveInt('500', opts), 100);
  });
});

describe('HttpError', () => {
  it('stores statusCode and message', () => {
    const err = new HttpError(404, 'Not found');
    assert.equal(err.statusCode, 404);
    assert.equal(err.message, 'Not found');
    assert.equal(err.name, 'HttpError');
  });

  it('is an instance of Error', () => {
    const err = new HttpError(500, 'Internal');
    assert.ok(err instanceof Error);
  });
});

describe('getErrorStatus', () => {
  it('returns status code for HttpError', () => {
    assert.equal(getErrorStatus(new HttpError(422, 'Unprocessable')), 422);
  });

  it('returns 500 for regular Error', () => {
    assert.equal(getErrorStatus(new Error('boom')), 500);
  });

  it('returns 500 for non-Error values', () => {
    assert.equal(getErrorStatus('string error'), 500);
    assert.equal(getErrorStatus(null), 500);
  });
});

describe('getErrorMessage', () => {
  it('returns message for Error instances', () => {
    assert.equal(getErrorMessage(new Error('test msg')), 'test msg');
  });

  it('converts non-Error to string', () => {
    assert.equal(getErrorMessage('raw string'), 'raw string');
    assert.equal(getErrorMessage(42), '42');
    assert.equal(getErrorMessage(null), 'null');
  });
});
