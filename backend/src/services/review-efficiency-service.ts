import { createIssueFingerprint } from './issue-lifecycle.js'
import type { AgentInvocationRecord } from './agent-invocation-service.js'
import type { CodeIssue, CodeReview, ExecutionVersion } from '../types/session.js'

export interface ReviewEfficiencyMetrics {
  reviewerOnlyRetry: {
    attempts: number
    failedAttempts: number
    avoidedAInvocations: number
    aInvocationsDuringRetry: number
    invariantSatisfied: boolean
  }
  verificationReuse: {
    observations: number
    duplicateExecutionsOnSameSnapshot: number
    invariantSatisfied: boolean
  }
  issueDecisions: {
    uniqueIssues: number
    decisionEligibleObservations: number
    humanDecisions: number
    duplicateDecisionsAvoided: number
    avoidanceRate: number
  }
  adoptedIssueEvidence: {
    adopted: number
    withResolutionEvidence: number
    coverageRate: number
    invariantSatisfied: boolean
  }
}

function issueFingerprint(issue: CodeIssue): string {
  return issue.fingerprint || createIssueFingerprint(issue)
}

function invocationKey(invocation: Pick<AgentInvocationRecord, 'runId' | 'iteration'>): string {
  return `${invocation.runId || 'no-run'}:${invocation.iteration}`
}

function latestIssues(reviews: CodeReview[]): Map<string, CodeIssue> {
  const latest = new Map<string, CodeIssue>()
  const ordered = [...reviews].sort((left, right) => {
    const leftTime = new Date(left.timestamp).getTime()
    const rightTime = new Date(right.timestamp).getTime()
    if (leftTime !== rightTime) return leftTime - rightTime
    return left.id.localeCompare(right.id)
  })
  for (const review of ordered) {
    if (review.invalidatedAt) continue
    for (const issue of review.issues) latest.set(issueFingerprint(issue), issue)
  }
  return latest
}

function countDecisionObservations(reviews: CodeReview[], decided: Set<string>): number {
  const observations = new Set<string>()
  for (const review of reviews) {
    if (review.invalidatedAt) continue
    for (const issue of review.issues) {
      const fingerprint = issueFingerprint(issue)
      if (!decided.has(fingerprint)) continue
      if (issue.sources?.length) {
        for (const source of issue.sources) {
          observations.add(
            [
              fingerprint,
              source.source,
              source.agent,
              source.runId || '',
              source.snapshotId || '',
              source.executionVersion ?? '',
              source.verificationName || ''
            ].join(':')
          )
        }
      } else {
        observations.add(`${fingerprint}:review:${review.id}`)
      }
    }
  }
  return observations.size
}

/**
 * Computes P1-02 efficiency evidence from persisted facts only. The values deliberately avoid
 * claiming time/cost savings that were not observed; `avoidedAInvocations` is the control-plane
 * invariant that every reviewer-only retry replaces exactly one otherwise-required A round.
 */
export function calculateReviewEfficiency(
  invocations: AgentInvocationRecord[],
  executionVersions: ExecutionVersion[],
  reviews: CodeReview[]
): ReviewEfficiencyMetrics {
  const reviewerRetryInvocations = invocations.filter(
    invocation => invocation.phase === 'code_review_retry'
  )
  const firstRetryStartedAt = new Map<string, number>()
  for (const invocation of reviewerRetryInvocations) {
    const key = invocationKey(invocation)
    const startedAt = new Date(invocation.startedAt).getTime()
    const existing = firstRetryStartedAt.get(key)
    if (existing === undefined || startedAt < existing) firstRetryStartedAt.set(key, startedAt)
  }
  const aInvocationsDuringRetry = invocations.filter(
    invocation => {
      if (invocation.agentRole !== 'A' || invocation.phase !== 'execution') return false
      const retryStartedAt = firstRetryStartedAt.get(invocationKey(invocation))
      return retryStartedAt !== undefined && new Date(invocation.startedAt).getTime() >= retryStartedAt
    }
  ).length

  const verificationKeys = new Set<string>()
  let verificationObservations = 0
  let duplicateVerificationExecutions = 0
  for (const version of executionVersions) {
    if (!version.workspaceSnapshotId) continue
    for (const result of version.verificationResults || []) {
      verificationObservations += 1
      const key = [version.workspaceSnapshotId, result.name, result.command || ''].join(':')
      if (verificationKeys.has(key)) duplicateVerificationExecutions += 1
      else verificationKeys.add(key)
    }
  }

  const latest = latestIssues(reviews)
  const humanDecided = new Set(
    [...latest.entries()]
      .filter(([, issue]) => issue.decisionEvidence?.actor === 'human' || Boolean(issue.decision))
      .map(([fingerprint]) => fingerprint)
  )
  const decisionEligibleObservations = countDecisionObservations(reviews, humanDecided)
  const humanDecisions = humanDecided.size
  const duplicateDecisionsAvoided = Math.max(0, decisionEligibleObservations - humanDecisions)
  const avoidanceRate =
    decisionEligibleObservations === 0 ? 0 : duplicateDecisionsAvoided / decisionEligibleObservations

  const adopted = [...latest.values()].filter(issue => issue.decision === 'adopted')
  const adoptedWithEvidence = adopted.filter(issue => {
    const evidence = issue.resolutionEvidence
    return (
      issue.status === 'resolved' &&
      Boolean(
        evidence?.snapshotId &&
          ((evidence.reviewerRoles?.length || 0) > 0 ||
            (evidence.verificationNames?.length || 0) > 0)
      )
    )
  }).length
  const adoptedCoverage = adopted.length === 0 ? 1 : adoptedWithEvidence / adopted.length

  return {
    reviewerOnlyRetry: {
      attempts: reviewerRetryInvocations.length,
      failedAttempts: reviewerRetryInvocations.filter(invocation => invocation.status !== 'completed')
        .length,
      // B and C can be retried together after one failed review batch. That still avoids one A
      // development round, so the evidence is counted once per persisted run/iteration key.
      avoidedAInvocations: firstRetryStartedAt.size,
      aInvocationsDuringRetry,
      invariantSatisfied: aInvocationsDuringRetry === 0
    },
    verificationReuse: {
      observations: verificationObservations,
      duplicateExecutionsOnSameSnapshot: duplicateVerificationExecutions,
      invariantSatisfied: duplicateVerificationExecutions === 0
    },
    issueDecisions: {
      uniqueIssues: latest.size,
      decisionEligibleObservations,
      humanDecisions,
      duplicateDecisionsAvoided,
      avoidanceRate
    },
    adoptedIssueEvidence: {
      adopted: adopted.length,
      withResolutionEvidence: adoptedWithEvidence,
      coverageRate: adoptedCoverage,
      invariantSatisfied: adoptedWithEvidence === adopted.length
    }
  }
}
