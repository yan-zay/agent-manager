import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workflowStateToLabel, labelToWorkflowState, redactSecrets } from './github-helpers';

describe('workflowStateToLabel', () => {
  it('converts workflow state to label format', () => {
    assert.equal(workflowStateToLabel('new'), 'state:new');
    assert.equal(workflowStateToLabel('ready_dev'), 'state:ready-dev');
    assert.equal(workflowStateToLabel('dev_ing'), 'state:dev-ing');
    assert.equal(workflowStateToLabel('ready_review'), 'state:ready-review');
    assert.equal(workflowStateToLabel('review_ing'), 'state:review-ing');
    assert.equal(workflowStateToLabel('changes_requested'), 'state:changes-requested');
    assert.equal(workflowStateToLabel('waiting_merge'), 'state:waiting-merge');
    assert.equal(workflowStateToLabel('completed'), 'state:completed');
    assert.equal(workflowStateToLabel('blocked'), 'state:blocked');
    assert.equal(workflowStateToLabel('cancelled'), 'state:cancelled');
  });
});

describe('labelToWorkflowState', () => {
  it('converts label to workflow state', () => {
    assert.equal(labelToWorkflowState('state:new'), 'new');
    assert.equal(labelToWorkflowState('state:ready-dev'), 'ready_dev');
    assert.equal(labelToWorkflowState('state:dev-ing'), 'dev_ing');
    assert.equal(labelToWorkflowState('state:waiting-merge'), 'waiting_merge');
  });

  it('returns null for non-state labels', () => {
    assert.equal(labelToWorkflowState('bug'), null);
    assert.equal(labelToWorkflowState('priority:p0'), null);
    assert.equal(labelToWorkflowState('agent:B'), null);
  });
});

describe('redactSecrets', () => {
  it('redacts GitHub tokens', () => {
    const input = 'token=ghp_abcdefghijklmnopqrstuvwxyz123456';
    const result = redactSecrets(input) as string;
    assert.ok(result.includes('[REDACTED]'));
    assert.ok(!result.includes('ghp_'));
  });

  it('redacts password fields in objects', () => {
    const input = { password: 'mysecret123', name: 'test' };
    const result = redactSecrets(input) as Record<string, unknown>;
    assert.equal(result.password, '[REDACTED]');
    assert.equal(result.name, 'test');
  });

  it('redacts token fields in objects', () => {
    const input = { token: 'abc123', data: 'value' };
    const result = redactSecrets(input) as Record<string, unknown>;
    assert.equal(result.token, '[REDACTED]');
    assert.equal(result.data, 'value');
  });

  it('handles nested objects', () => {
    const input = { outer: { inner: { secret: 'hidden' } } };
    const result = redactSecrets(input) as Record<string, unknown>;
    const outer = result.outer as Record<string, unknown>;
    const inner = outer.inner as Record<string, unknown>;
    assert.equal(inner.secret, '[REDACTED]');
  });

  it('handles arrays', () => {
    const input = ['normal', 'ghp_abcdefghijklmnopqrstuvwxyz123456'];
    const result = redactSecrets(input) as string[];
    assert.equal(result[0], 'normal');
    assert.ok(result[1].includes('[REDACTED]'));
  });

  it('passes through non-sensitive values', () => {
    assert.equal(redactSecrets('hello'), 'hello');
    assert.equal(redactSecrets(42), 42);
    assert.equal(redactSecrets(null), null);
  });
});
