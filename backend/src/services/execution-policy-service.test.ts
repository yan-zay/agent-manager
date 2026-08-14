import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  canInvokeReviewersAfterPathGate,
  getPathPolicyViolations,
  matchesPathPattern,
  normalizeWorkspacePath
} from './execution-policy-service.js'

describe('task path policy', () => {
  it('normalizes Windows paths and supports repository-relative glob patterns', () => {
    assert.equal(normalizeWorkspacePath('.\\src\\api\\index.ts'), 'src/api/index.ts')
    assert.equal(matchesPathPattern('src/api/index.ts', 'src/**'), true)
    assert.equal(matchesPathPattern('index.ts', '**/*.ts'), true)
    assert.equal(matchesPathPattern('src/index.js', 'src/*.ts'), false)
  })

  it('makes deny rules override allow rules and reports files outside allow rules', () => {
    assert.deepEqual(
      getPathPolicyViolations(
        ['src/index.ts', 'src/secrets/key.ts', 'README.md'],
        { allow: ['src/**'], deny: ['src/secrets/**'] }
      ),
      [
        { path: 'README.md', reason: 'not_allowed' },
        { path: 'src/secrets/key.ts', reason: 'denied', pattern: 'src/secrets/**' }
      ]
    )
  })

  it('allows every repository path when allow is empty while still enforcing deny', () => {
    assert.deepEqual(getPathPolicyViolations(['src/a.ts'], { allow: [], deny: [] }), [])
    assert.equal(
      getPathPolicyViolations(['generated/a.ts'], { allow: [], deny: ['generated/**'] }).length,
      1
    )
  })

  it('blocks reviewer invocation before any prohibited path can reach B or C', () => {
    assert.equal(canInvokeReviewersAfterPathGate([]), true)
    assert.equal(
      canInvokeReviewersAfterPathGate([
        { path: 'secrets/key.txt', reason: 'denied', pattern: 'secrets/**' }
      ]),
      false
    )
  })
})
