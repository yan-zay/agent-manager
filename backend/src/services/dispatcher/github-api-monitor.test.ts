import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  recordGitHubApiCall,
  getGitHubApiStats,
  parseRateLimit,
  resetStats,
  isRateLimitLow,
  getRateLimitResetSeconds,
} from './github-api-monitor';

// Reset module state before each test
beforeEach(() => {
  resetStats();
});

describe('recordGitHubApiCall', () => {
  it('increments totalCalls on success', () => {
    recordGitHubApiCall(200);
    const stats = getGitHubApiStats();
    assert.equal(stats.totalCalls, 1);
    assert.equal(stats.successCalls, 1);
    assert.equal(stats.errorCalls, 0);
  });

  it('increments totalCalls and errorCalls on error', () => {
    recordGitHubApiCall(500, undefined, 'Internal Server Error');
    const stats = getGitHubApiStats();
    assert.equal(stats.totalCalls, 1);
    assert.equal(stats.successCalls, 0);
    assert.equal(stats.errorCalls, 1);
  });

  it('tracks errorsByStatus', () => {
    recordGitHubApiCall(403);
    recordGitHubApiCall(403);
    recordGitHubApiCall(404);
    const stats = getGitHubApiStats();
    assert.equal(stats.errorsByStatus[403], 2);
    assert.equal(stats.errorsByStatus[404], 1);
  });

  it('records lastError on error status', () => {
    recordGitHubApiCall(429, undefined, 'Rate limit exceeded');
    const stats = getGitHubApiStats();
    assert.ok(stats.lastError !== null);
    assert.equal(stats.lastError!.status, 429);
    assert.equal(stats.lastError!.message, 'Rate limit exceeded');
    assert.ok(stats.lastError!.at !== null);
  });

  it('does not set lastError on success', () => {
    recordGitHubApiCall(200);
    const stats = getGitHubApiStats();
    assert.equal(stats.lastError, null);
  });

  it('stores rateLimit when provided', () => {
    const rl = { limit: 5000, remaining: 4900, reset: 1700000000, used: 100 };
    recordGitHubApiCall(200, rl);
    const stats = getGitHubApiStats();
    assert.deepEqual(stats.rateLimit, rl);
  });

  it('sets lastCallAt timestamp', () => {
    recordGitHubApiCall(200);
    const stats = getGitHubApiStats();
    assert.ok(stats.lastCallAt !== null);
    // Should be a valid ISO string
    assert.ok(!isNaN(Date.parse(stats.lastCallAt!)));
  });

  it('defaults error message to HTTP status when not provided', () => {
    recordGitHubApiCall(502);
    const stats = getGitHubApiStats();
    assert.equal(stats.lastError!.message, 'HTTP 502');
  });
});

describe('getGitHubApiStats', () => {
  it('returns a deep copy (mutations do not affect internal state)', () => {
    recordGitHubApiCall(200, { limit: 5000, remaining: 4900, reset: 1700000000, used: 100 });
    recordGitHubApiCall(403, undefined, 'Forbidden');

    const stats = getGitHubApiStats();
    // Mutate the returned copy
    stats.totalCalls = 999;
    stats.errorsByStatus[403] = 999;
    if (stats.lastError) stats.lastError.status = 0;
    if (stats.rateLimit) stats.rateLimit.remaining = 0;

    // Internal state should be unaffected
    const fresh = getGitHubApiStats();
    assert.equal(fresh.totalCalls, 2);
    assert.equal(fresh.errorsByStatus[403], 1);
    assert.equal(fresh.lastError!.status, 403);
    assert.equal(fresh.rateLimit!.remaining, 4900);
  });

  it('returns null for rateLimit and lastError when not set', () => {
    const stats = getGitHubApiStats();
    assert.equal(stats.rateLimit, null);
    assert.equal(stats.lastError, null);
    assert.equal(stats.lastCallAt, null);
  });
});

describe('parseRateLimit', () => {
  function makeResponse(headers: Record<string, string>): Response {
    return new Response(null, { headers });
  }

  it('extracts rate limit headers', () => {
    const resp = makeResponse({
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': '4900',
      'x-ratelimit-reset': '1700000000',
      'x-ratelimit-used': '100',
    });
    const rl = parseRateLimit(resp);
    assert.deepEqual(rl, { limit: 5000, remaining: 4900, reset: 1700000000, used: 100 });
  });

  it('returns null when headers are missing', () => {
    const resp = makeResponse({});
    assert.equal(parseRateLimit(resp), null);
  });

  it('returns null when only some headers are present', () => {
    const resp = makeResponse({
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': '4900',
    });
    assert.equal(parseRateLimit(resp), null);
  });
});

describe('resetStats', () => {
  it('clears all accumulated state', () => {
    recordGitHubApiCall(200, { limit: 5000, remaining: 4900, reset: 1700000000, used: 100 });
    recordGitHubApiCall(500, undefined, 'Error');

    resetStats();

    const stats = getGitHubApiStats();
    assert.equal(stats.totalCalls, 0);
    assert.equal(stats.successCalls, 0);
    assert.equal(stats.errorCalls, 0);
    assert.deepEqual(stats.errorsByStatus, {});
    assert.equal(stats.lastError, null);
    assert.equal(stats.rateLimit, null);
    assert.equal(stats.lastCallAt, null);
  });
});

describe('isRateLimitLow', () => {
  it('returns false when no rate limit info', () => {
    assert.equal(isRateLimitLow(), false);
  });

  it('returns true when remaining is below threshold', () => {
    recordGitHubApiCall(200, { limit: 5000, remaining: 50, reset: 1700000000, used: 4950 });
    assert.equal(isRateLimitLow(100), true);
  });

  it('returns false when remaining is above threshold', () => {
    recordGitHubApiCall(200, { limit: 5000, remaining: 200, reset: 1700000000, used: 4800 });
    assert.equal(isRateLimitLow(100), false);
  });

  it('uses default threshold of 100', () => {
    recordGitHubApiCall(200, { limit: 5000, remaining: 99, reset: 1700000000, used: 4901 });
    assert.equal(isRateLimitLow(), true);
  });
});

describe('getRateLimitResetSeconds', () => {
  it('returns null when no rate limit info', () => {
    assert.equal(getRateLimitResetSeconds(), null);
  });

  it('returns 0 when reset time is in the past', () => {
    const pastReset = Math.floor(Date.now() / 1000) - 100;
    recordGitHubApiCall(200, { limit: 5000, remaining: 4900, reset: pastReset, used: 100 });
    assert.equal(getRateLimitResetSeconds(), 0);
  });

  it('returns positive seconds when reset time is in the future', () => {
    const futureReset = Math.floor(Date.now() / 1000) + 3600;
    recordGitHubApiCall(200, { limit: 5000, remaining: 4900, reset: futureReset, used: 100 });
    const result = getRateLimitResetSeconds();
    assert.ok(result !== null);
    assert.ok(result > 3500);
    assert.ok(result <= 3600);
  });
});
