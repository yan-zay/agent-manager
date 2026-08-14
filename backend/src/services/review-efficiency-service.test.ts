import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { calculateReviewEfficiency } from './review-efficiency-service.js'
import type { AgentInvocationRecord } from './agent-invocation-service.js'
import type { CodeReview, ExecutionVersion } from '../types/session.js'

function invocation(overrides: Partial<AgentInvocationRecord>): AgentInvocationRecord {
  return {
    id: '1',
    taskId: '7',
    runId: '9',
    agentRole: 'B',
    sourceRoles: ['A'],
    phase: 'code_review_retry',
    iteration: 2,
    provider: 'codex',
    readOnly: true,
    status: 'completed',
    inputChars: 1,
    inputBytes: 1,
    outputChars: 1,
    outputBytes: 1,
    rawOutputBytes: 1,
    peakProcessRssBytes: 1,
    inputTokens: 1,
    outputTokens: 1,
    estimatedCost: 0,
    duration: 1,
    promptSha256: 'a'.repeat(64),
    startedAt: new Date(),
    completedAt: new Date(),
    ...overrides
  }
}

describe('calculateReviewEfficiency', () => {
  it('proves reviewer-only retry and same-snapshot verification reuse invariants', () => {
    const versions: ExecutionVersion[] = [
      {
        version: 1,
        runId: '9',
        diff: '',
        tests: '',
        report: '',
        author: 'A',
        timestamp: new Date(),
        workspaceSnapshotId: 'snapshot-1',
        verificationResults: [
          { name: 'unit', command: 'npm test', passed: true, output: '', duration: 1, required: true }
        ]
      }
    ]
    const result = calculateReviewEfficiency(
      [invocation({}), invocation({ id: '2', agentRole: 'C' })],
      versions,
      []
    )

    assert.deepEqual(result.reviewerOnlyRetry, {
      attempts: 2,
      failedAttempts: 0,
      avoidedAInvocations: 1,
      aInvocationsDuringRetry: 0,
      invariantSatisfied: true
    })
    assert.deepEqual(result.verificationReuse, {
      observations: 1,
      duplicateExecutionsOnSameSnapshot: 0,
      invariantSatisfied: true
    })
  })

  it('detects accidental A work and repeated verification for a reviewer-only retry', () => {
    const retryStartedAt = new Date('2026-08-13T00:00:10Z')
    const result = calculateReviewEfficiency(
      [
        invocation({ startedAt: retryStartedAt }),
        invocation({
          id: '2',
          agentRole: 'A',
          phase: 'execution',
          readOnly: false,
          startedAt: new Date('2026-08-13T00:00:11Z')
        })
      ],
      [
        {
          version: 1,
          diff: '',
          tests: '',
          report: '',
          author: 'A',
          timestamp: new Date(),
          workspaceSnapshotId: 'same',
          verificationResults: [
            { name: 'unit', command: 'npm test', passed: true, output: '', duration: 1, required: true },
            { name: 'unit', command: 'npm test', passed: true, output: '', duration: 1, required: true }
          ]
        }
      ],
      []
    )

    assert.equal(result.reviewerOnlyRetry.invariantSatisfied, false)
    assert.equal(result.verificationReuse.invariantSatisfied, false)
  })

  it('does not misclassify the normal A development call that precedes reviewer retry', () => {
    const result = calculateReviewEfficiency(
      [
        invocation({
          id: 'a-normal',
          agentRole: 'A',
          phase: 'execution',
          readOnly: false,
          startedAt: new Date('2026-08-13T00:00:00Z')
        }),
        invocation({ id: 'b-retry', startedAt: new Date('2026-08-13T00:00:10Z') }),
        invocation({
          id: 'c-retry',
          agentRole: 'C',
          startedAt: new Date('2026-08-13T00:00:10Z')
        })
      ],
      [],
      []
    )

    assert.deepEqual(result.reviewerOnlyRetry, {
      attempts: 2,
      failedAttempts: 0,
      avoidedAInvocations: 1,
      aInvocationsDuringRetry: 0,
      invariantSatisfied: true
    })
  })

  it('quantifies merged decisions and requires evidence for every adopted issue', () => {
    const reviews: CodeReview[] = [
      {
        id: 'review-1',
        runId: '9',
        workspaceSnapshotId: 'before',
        agent: 'B',
        version: 1,
        timestamp: new Date('2026-08-01T00:00:00Z'),
        suggestions: [],
        overallAssessment: '',
        issues: [
          {
            fingerprint: 'stable',
            severity: 'major',
            description: 'same root cause',
            decision: 'adopted',
            decisionEvidence: {
              decision: 'adopted',
              actor: 'human',
              snapshotId: 'before',
              decidedAt: new Date()
            },
            sources: [
              { source: 'review', agent: 'B', snapshotId: 'before', observedAt: new Date() },
              { source: 'review', agent: 'C', snapshotId: 'before', observedAt: new Date() }
            ]
          }
        ]
      },
      {
        id: 'review-2',
        runId: '9',
        workspaceSnapshotId: 'after',
        agent: 'B',
        version: 2,
        timestamp: new Date('2026-08-02T00:00:00Z'),
        suggestions: [],
        overallAssessment: '',
        issues: [
          {
            fingerprint: 'stable',
            severity: 'major',
            description: 'same root cause',
            status: 'resolved',
            decision: 'adopted',
            decisionEvidence: {
              decision: 'adopted',
              actor: 'human',
              snapshotId: 'before',
              decidedAt: new Date()
            },
            sources: [
              { source: 'review', agent: 'B', snapshotId: 'before', observedAt: new Date() },
              { source: 'review', agent: 'C', snapshotId: 'before', observedAt: new Date() }
            ],
            resolutionEvidence: {
              snapshotId: 'after',
              reviewerRoles: ['B', 'C'],
              resolvedAt: new Date()
            }
          }
        ]
      }
    ]

    const result = calculateReviewEfficiency([], [], reviews)
    assert.deepEqual(result.issueDecisions, {
      uniqueIssues: 1,
      decisionEligibleObservations: 2,
      humanDecisions: 1,
      duplicateDecisionsAvoided: 1,
      avoidanceRate: 0.5
    })
    assert.deepEqual(result.adoptedIssueEvidence, {
      adopted: 1,
      withResolutionEvidence: 1,
      coverageRate: 1,
      invariantSatisfied: true
    })
  })
})
