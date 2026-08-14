import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CodeIssue, CodeReview, VerificationResult } from '../types/session.js'
import {
  applyIssueDecision,
  createIssueFingerprint,
  getUnresolvedAdoptedIssues,
  reconcileReviewerIssues,
  reconcileVerificationIssues
} from './issue-lifecycle.js'

function ids() {
  let next = 0
  return () => `id-${++next}`
}

function issue(overrides: Partial<CodeIssue> = {}): CodeIssue {
  return {
    source: 'review',
    rootCause: 'src/auth.ts#authorize#deny-by-default',
    severity: 'major',
    file: 'src/auth.ts',
    line: 42,
    description: 'Authorization falls through when the role is missing.',
    suggestion: 'Return forbidden before dispatch.',
    ...overrides
  }
}

function review(issueValue: CodeIssue): CodeReview {
  return {
    id: 'review-1',
    runId: 'run-1',
    workspaceSnapshotId: 'snapshot-1',
    agent: 'B',
    version: 1,
    issues: [issueValue],
    suggestions: [],
    overallAssessment: 'blocked',
    timestamp: new Date('2026-08-12T00:00:00Z')
  }
}

describe('issue fingerprint and reviewer merge', () => {
  it('keeps a stable fingerprint across reviewer wording and line movement', () => {
    const left = issue()
    const right = issue({
      line: 77,
      description: 'Missing roles can bypass the authorization guard!',
      suggestion: 'Fail closed.'
    })
    assert.equal(createIssueFingerprint(left), createIssueFingerprint(right))
  })

  it('merges the same B/C root cause while preserving both source observations', () => {
    const result = reconcileReviewerIssues(
      [],
      [
        {
          role: 'B',
          issues: [issue({ severity: 'major' })],
          suggestions: ['B suggestion'],
          overallAssessment: 'blocked'
        },
        {
          role: 'C',
          issues: [issue({ severity: 'critical', line: 75, description: 'Auth bypass.' })],
          suggestions: ['C suggestion'],
          overallAssessment: 'blocked'
        }
      ],
      {
        runId: 'run-1',
        snapshotId: 'snapshot-1',
        executionVersion: 1,
        now: new Date('2026-08-12T01:00:00Z'),
        idFactory: ids()
      }
    )

    const merged = result.addedReviews.flatMap(item => item.issues)
    assert.equal(merged.length, 1)
    assert.equal(merged[0].severity, 'critical')
    assert.equal(merged[0].status, 'open')
    assert.deepEqual(
      merged[0].sources?.map(source => source.agent).sort(),
      ['B', 'C']
    )
    assert.equal(result.blockingIssues.length, 1)
  })
})

describe('issue lifecycle evidence', () => {
  it('links human decisions and resolves an adopted issue only on a later reviewed snapshot', () => {
    const original = issue({ id: 'issue-1' })
    const originalReview = review(original)
    applyIssueDecision(
      original,
      originalReview,
      'adopted',
      'Fix the fail-open path.',
      new Date('2026-08-12T01:00:00Z')
    )

    assert.equal(original.status, 'open')
    assert.deepEqual(original.decisionEvidence, {
      decision: 'adopted',
      actor: 'human',
      runId: 'run-1',
      snapshotId: 'snapshot-1',
      executionVersion: 1,
      comment: 'Fix the fail-open path.',
      decidedAt: new Date('2026-08-12T01:00:00Z')
    })

    const resolved = reconcileReviewerIssues(
      [originalReview],
      [
        { role: 'B', issues: [], suggestions: [], overallAssessment: 'clear' },
        { role: 'C', issues: [], suggestions: [], overallAssessment: 'clear' }
      ],
      {
        runId: 'run-2',
        snapshotId: 'snapshot-2',
        executionVersion: 2,
        now: new Date('2026-08-12T02:00:00Z'),
        idFactory: ids()
      }
    )
    const lifecycleIssue = resolved.reviews[0].issues[0]
    assert.equal(lifecycleIssue.status, 'resolved')
    assert.deepEqual(lifecycleIssue.resolutionEvidence, {
      runId: 'run-2',
      snapshotId: 'snapshot-2',
      executionVersion: 2,
      reviewerRoles: ['B', 'C'],
      verificationNames: undefined,
      resolvedAt: new Date('2026-08-12T02:00:00Z')
    })
    assert.deepEqual(getUnresolvedAdoptedIssues(resolved.reviews), [])

    const reopened = reconcileReviewerIssues(
      resolved.reviews,
      [{ role: 'B', issues: [issue()], suggestions: [], overallAssessment: 'regressed' }],
      {
        runId: 'run-3',
        snapshotId: 'snapshot-3',
        executionVersion: 3,
        now: new Date('2026-08-12T03:00:00Z'),
        idFactory: ids()
      }
    )
    assert.equal(reopened.blockingIssues[0].status, 'reopened')
    assert.equal(reopened.blockingIssues[0].decision, 'adopted')
    assert.equal(getUnresolvedAdoptedIssues(reopened.reviews).length, 1)
  })

  it('keeps a rejected root cause waived when a reviewer reports it again', () => {
    const waived = issue({ id: 'issue-1' })
    const oldReview = review(waived)
    applyIssueDecision(waived, oldReview, 'rejected', 'Accepted product tradeoff.')

    const next = reconcileReviewerIssues(
      [oldReview],
      [{ role: 'C', issues: [issue()], suggestions: [], overallAssessment: 'reported again' }],
      {
        runId: 'run-2',
        snapshotId: 'snapshot-2',
        executionVersion: 2,
        idFactory: ids()
      }
    )
    assert.equal(next.addedReviews.flatMap(item => item.issues)[0].status, 'waived')
    assert.equal(next.blockingIssues.length, 0)
  })

  it('reopens and resolves required verification failures with named verification evidence', () => {
    const failed: VerificationResult = {
      name: 'unit tests',
      command: 'npm test',
      passed: false,
      output: '1 failed',
      duration: 10,
      required: true,
      workspaceSnapshotId: 'snapshot-1'
    }
    const first = reconcileVerificationIssues([], [failed], {
      runId: 'run-1',
      snapshotId: 'snapshot-1',
      executionVersion: 1,
      idFactory: ids()
    })
    const verificationIssue = first.addedReviews[0].issues[0]
    assert.equal(verificationIssue.decision, 'adopted')
    assert.equal(verificationIssue.status, 'open')
    assert.equal(verificationIssue.decisionEvidence?.actor, 'control-plane')

    const passed = reconcileVerificationIssues(
      first.reviews,
      [{ ...failed, passed: true, output: 'ok', workspaceSnapshotId: 'snapshot-2' }],
      {
        runId: 'run-2',
        snapshotId: 'snapshot-2',
        executionVersion: 2,
        now: new Date('2026-08-12T04:00:00Z'),
        idFactory: ids()
      }
    )
    const resolved = passed.reviews[0].issues[0]
    assert.equal(resolved.status, 'resolved')
    assert.deepEqual(resolved.resolutionEvidence?.verificationNames, ['unit tests'])
    assert.equal(resolved.resolutionEvidence?.snapshotId, 'snapshot-2')
    assert.equal(getUnresolvedAdoptedIssues(passed.reviews).length, 0)
  })

  it('ignores invalidated reviews when calculating the acceptance gate', () => {
    const stale = issue({ decision: 'adopted', status: 'open' })
    const staleReview = { ...review(stale), invalidatedAt: new Date(), invalidatedReason: 'stale' }
    assert.deepEqual(getUnresolvedAdoptedIssues([staleReview]), [])
  })

  it('rejects resolution evidence that is not later than the adoption decision', () => {
    const adopted = issue({
      decision: 'adopted',
      status: 'resolved',
      decisionEvidence: {
        decision: 'adopted',
        actor: 'human',
        runId: 'run-2',
        snapshotId: 'snapshot-2',
        executionVersion: 2,
        decidedAt: new Date('2026-08-12T02:00:00Z')
      },
      resolutionEvidence: {
        runId: 'run-2',
        snapshotId: 'snapshot-2',
        executionVersion: 2,
        reviewerRoles: ['B'],
        resolvedAt: new Date('2026-08-12T02:00:00Z')
      }
    })

    assert.equal(getUnresolvedAdoptedIssues([review(adopted)]).length, 1)
  })
})
