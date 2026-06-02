import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getDefaultConfig, validateProjectConfig } from './project-config-service';

describe('getDefaultConfig', () => {
  it('returns expected dispatcher defaults', () => {
    const config = getDefaultConfig();
    assert.equal(config.dispatcher.interval_seconds, 30);
    assert.equal(config.dispatcher.dry_run, false);
    assert.equal(config.dispatcher.auto_start, false);
  });

  it('returns expected workers defaults', () => {
    const config = getDefaultConfig();
    assert.equal(config.workers.b_count, 1);
    assert.equal(config.workers.c_count, 1);
    assert.equal(config.workers.claim_ttl_seconds, 300);
    assert.equal(config.workers.max_attempts, 3);
    assert.equal(config.workers.restart_on_crash, false);
    assert.equal(config.workers.max_restart_attempts, 2);
  });

  it('returns expected github defaults', () => {
    const config = getDefaultConfig();
    assert.equal(config.github.rate_limit_threshold, 100);
    assert.equal(config.github.retry_max, 2);
    assert.equal(config.github.retry_backoff_ms, 500);
  });

  it('returns expected safety defaults', () => {
    const config = getDefaultConfig();
    assert.equal(config.safety.require_manual_start, true);
    assert.equal(config.safety.allow_real_run, true);
  });

  it('returns a new object each time (no mutation risk)', () => {
    const a = getDefaultConfig();
    const b = getDefaultConfig();
    assert.notEqual(a, b);
    assert.notEqual(a.dispatcher, b.dispatcher);
  });
});

describe('validateProjectConfig', () => {
  it('accepts valid full config', () => {
    const result = validateProjectConfig(getDefaultConfig());
    assert.equal(result.valid, true);
    assert.equal(result.errors.length, 0);
  });

  it('accepts empty object (all fields optional)', () => {
    const result = validateProjectConfig({});
    assert.equal(result.valid, true);
    assert.equal(result.errors.length, 0);
  });

  it('accepts partial config with only dispatcher', () => {
    const result = validateProjectConfig({ dispatcher: { interval_seconds: 10 } });
    assert.equal(result.valid, true);
  });

  it('rejects null input', () => {
    const result = validateProjectConfig(null);
    assert.equal(result.valid, false);
    assert.ok(result.errors[0].includes('must be an object'));
  });

  it('rejects non-object input', () => {
    const result = validateProjectConfig('string');
    assert.equal(result.valid, false);
  });

  it('rejects interval_seconds below 5', () => {
    const result = validateProjectConfig({ dispatcher: { interval_seconds: 4 } });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('interval_seconds')));
  });

  it('rejects interval_seconds above 3600', () => {
    const result = validateProjectConfig({ dispatcher: { interval_seconds: 3601 } });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('interval_seconds')));
  });

  it('accepts interval_seconds at boundaries (5 and 3600)', () => {
    assert.equal(validateProjectConfig({ dispatcher: { interval_seconds: 5 } }).valid, true);
    assert.equal(validateProjectConfig({ dispatcher: { interval_seconds: 3600 } }).valid, true);
  });

  it('rejects non-integer interval_seconds', () => {
    const result = validateProjectConfig({ dispatcher: { interval_seconds: 10.5 } });
    assert.equal(result.valid, false);
  });

  it('rejects non-boolean dry_run', () => {
    const result = validateProjectConfig({ dispatcher: { dry_run: 'yes' } });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('dry_run')));
  });

  it('rejects non-boolean auto_start', () => {
    const result = validateProjectConfig({ dispatcher: { auto_start: 1 } });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('auto_start')));
  });

  it('rejects dispatcher that is not an object', () => {
    const result = validateProjectConfig({ dispatcher: 'bad' });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('dispatcher must be an object')));
  });

  it('rejects b_count above 10', () => {
    const result = validateProjectConfig({ workers: { b_count: 11 } });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('b_count')));
  });

  it('rejects negative b_count', () => {
    const result = validateProjectConfig({ workers: { b_count: -1 } });
    assert.equal(result.valid, false);
  });

  it('accepts b_count of 0', () => {
    const result = validateProjectConfig({ workers: { b_count: 0 } });
    assert.equal(result.valid, true);
  });

  it('rejects c_count above 10', () => {
    const result = validateProjectConfig({ workers: { c_count: 15 } });
    assert.equal(result.valid, false);
  });

  it('rejects claim_ttl_seconds below 60', () => {
    const result = validateProjectConfig({ workers: { claim_ttl_seconds: 59 } });
    assert.equal(result.valid, false);
  });

  it('rejects claim_ttl_seconds above 86400', () => {
    const result = validateProjectConfig({ workers: { claim_ttl_seconds: 86401 } });
    assert.equal(result.valid, false);
  });

  it('accepts claim_ttl_seconds at boundaries', () => {
    assert.equal(validateProjectConfig({ workers: { claim_ttl_seconds: 60 } }).valid, true);
    assert.equal(validateProjectConfig({ workers: { claim_ttl_seconds: 86400 } }).valid, true);
  });

  it('rejects max_attempts below 1', () => {
    const result = validateProjectConfig({ workers: { max_attempts: 0 } });
    assert.equal(result.valid, false);
  });

  it('rejects max_attempts above 10', () => {
    const result = validateProjectConfig({ workers: { max_attempts: 11 } });
    assert.equal(result.valid, false);
  });

  it('rejects non-boolean restart_on_crash', () => {
    const result = validateProjectConfig({ workers: { restart_on_crash: 'yes' } });
    assert.equal(result.valid, false);
  });

  it('rejects max_restart_attempts above 5', () => {
    const result = validateProjectConfig({ workers: { max_restart_attempts: 6 } });
    assert.equal(result.valid, false);
  });

  it('rejects workers that is not an object', () => {
    const result = validateProjectConfig({ workers: 42 });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('workers must be an object')));
  });

  it('rejects rate_limit_threshold below 10', () => {
    const result = validateProjectConfig({ github: { rate_limit_threshold: 9 } });
    assert.equal(result.valid, false);
  });

  it('rejects rate_limit_threshold above 5000', () => {
    const result = validateProjectConfig({ github: { rate_limit_threshold: 5001 } });
    assert.equal(result.valid, false);
  });

  it('rejects retry_max above 5', () => {
    const result = validateProjectConfig({ github: { retry_max: 6 } });
    assert.equal(result.valid, false);
  });

  it('rejects retry_backoff_ms below 100', () => {
    const result = validateProjectConfig({ github: { retry_backoff_ms: 99 } });
    assert.equal(result.valid, false);
  });

  it('rejects retry_backoff_ms above 30000', () => {
    const result = validateProjectConfig({ github: { retry_backoff_ms: 30001 } });
    assert.equal(result.valid, false);
  });

  it('rejects github that is not an object', () => {
    const result = validateProjectConfig({ github: true });
    assert.equal(result.valid, false);
  });

  it('rejects non-boolean require_manual_start', () => {
    const result = validateProjectConfig({ safety: { require_manual_start: 0 } });
    assert.equal(result.valid, false);
  });

  it('rejects non-boolean allow_real_run', () => {
    const result = validateProjectConfig({ safety: { allow_real_run: 'yes' } });
    assert.equal(result.valid, false);
  });

  it('rejects safety that is not an object', () => {
    const result = validateProjectConfig({ safety: 'bad' });
    assert.equal(result.valid, false);
  });

  it('collects multiple errors', () => {
    const result = validateProjectConfig({
      dispatcher: { interval_seconds: 1 },
      workers: { b_count: 20, c_count: -1 },
    });
    assert.equal(result.valid, false);
    assert.ok(result.errors.length >= 3);
  });
});
