import type { AgentRole, CodeIssue, TaskSession } from '../types/session.js'
import { evaluateVerificationGate } from './verification-gate.js'
import { verifyWorkspaceSnapshotId } from './workspace-snapshot-service.js'

export interface AcceptanceGateDecision {
  allowed: boolean
  expectedSnapshotId?: string
  enabledReviewers: Array<'B' | 'C'>
  successfulReviewers: Array<'B' | 'C'>
  blockingIssues: CodeIssue[]
  reasons: string[]
  expectedRunId?: string
  expectedExecutionVersion?: number
  expectedGuidanceId?: string
}

export interface AcceptanceEvidenceExpectations {
  runId?: string
  executionVersion?: number
  snapshotId?: string
  guidanceId?: string
  /** Current profile resolved under the caller's transaction/row-lock boundary. */
  verificationProfile?: {
    profileSha256: string
    version: string
  }
}

function enabledReviewerRoles(
  configs: Pick<TaskSession, 'agentConfig'>['agentConfig']
): Array<'B' | 'C'> {
  const reviewerConfigs = configs.filter(
    config => config.role === 'B' || config.role === 'C'
  )
  if (reviewerConfigs.length === 0) return ['B', 'C']
  return reviewerConfigs
    .filter(config => config.enabled !== false)
    .map(config => config.role as 'B' | 'C')
}

function isBlockingIssue(issue: CodeIssue): boolean {
  return issue.status !== 'resolved' && issue.status !== 'waived'
}

/**
 * Recomputable persisted-evidence gate for entering awaiting_acceptance. The caller must also
 * compare `expectedSnapshotId` with a freshly captured live workspace snapshot immediately before
 * committing the state transition.
 */
export function evaluateAcceptanceEvidence(
  task: Pick<TaskSession, 'agentConfig' | 'executionVersions' | 'codeReviews' | 'messages'> &
    Partial<Pick<TaskSession, 'verificationWaiver'>>,
  expectations: AcceptanceEvidenceExpectations = {}
): AcceptanceGateDecision {
  const reasons: string[] = []
  const latest = task.executionVersions.at(-1)
  const expectedSnapshotId = latest?.workspaceSnapshotId
  const enabledReviewers = enabledReviewerRoles(task.agentConfig)
  const latestGuidanceId = task.messages
    .filter(
      message => message.role === 'human' && message.metadata?.action === 'execution-guidance'
        && message.metadata?.provenance === 'local-control'
    )
    .at(-1)?.id

  if (expectations.runId !== undefined && latest?.runId !== expectations.runId) {
    reasons.push('latest execution version is not bound to the expected execute run')
  }
  if (
    expectations.executionVersion !== undefined &&
    latest?.version !== expectations.executionVersion
  ) {
    reasons.push('latest execution version changed before acceptance')
  }
  if (expectations.snapshotId !== undefined && expectedSnapshotId !== expectations.snapshotId) {
    reasons.push('latest workspace snapshot changed before acceptance')
  }
  if (Object.prototype.hasOwnProperty.call(expectations, 'guidanceId') &&
      expectations.guidanceId !== latestGuidanceId) {
    reasons.push('latest local execution guidance changed before acceptance')
  }

  const verificationResults = latest?.verificationResults || []
  if (expectations.verificationProfile) {
    const currentProfile = expectations.verificationProfile
    if (verificationResults.length === 0) {
      reasons.push('verification evidence is missing for the current Verification Profile')
    } else if (
      verificationResults.some(
        result =>
          result.profileSha256 !== currentProfile.profileSha256 ||
          result.profileVersion !== currentProfile.version
      )
    ) {
      reasons.push('Verification Profile changed after the latest verification evidence was created')
    }
    if (
      verificationResults.some(result => result.waived === true) &&
      task.verificationWaiver?.scope.profileSha256 !== currentProfile.profileSha256
    ) {
      reasons.push('verification waiver scope does not match the current Verification Profile')
    }
  }

  if (!latest) reasons.push('no execution version exists')
  if (!latest?.runId) reasons.push('latest execution version is not bound to a run')
  if (!expectedSnapshotId) reasons.push('latest execution version has no workspace snapshot')
  if (!latest?.workspaceSnapshotManifest) {
    reasons.push('latest execution version has no offline-verifiable workspace manifest')
  } else if (
    !expectedSnapshotId ||
    !verifyWorkspaceSnapshotId(latest.workspaceSnapshotManifest, expectedSnapshotId)
  ) {
    reasons.push('workspace manifest does not reproduce the latest workspace snapshot id')
  } else {
    if (!latest.baseCommit || latest.baseCommit !== latest.workspaceSnapshotManifest.baseCommit) {
      reasons.push('execution base commit does not match the workspace manifest')
    }
    if (!latest.headCommit || latest.headCommit !== latest.workspaceSnapshotManifest.headCommit) {
      reasons.push('execution head commit does not match the workspace manifest')
    }
    if (!latest.runId || latest.runId !== latest.workspaceSnapshotManifest.runId) {
      reasons.push('execution run does not match the workspace manifest')
    }
  }

  const verification = evaluateVerificationGate(
    verificationResults,
    expectedSnapshotId,
    task.verificationWaiver
  )
  if (!verification.allowed) {
    reasons.push(verification.reason || 'verification evidence gate failed')
  }

  if (enabledReviewers.length === 0) reasons.push('at least one reviewer must be enabled')
  const currentReviews = latest
    ? task.codeReviews.filter(
        review =>
          (review.agent === 'B' || review.agent === 'C') &&
          review.runId === latest.runId &&
          review.version === latest.version &&
          review.workspaceSnapshotId === expectedSnapshotId &&
          review.guidanceSnapshotId === latestGuidanceId &&
          !review.invalidatedAt
      )
    : []
  const successfulReviewerSet = new Set<AgentRole>(currentReviews.map(review => review.agent))
  const successfulReviewers = enabledReviewers.filter(role => successfulReviewerSet.has(role))
  const missingReviewers = enabledReviewers.filter(role => !successfulReviewerSet.has(role))
  if (missingReviewers.length > 0) {
    reasons.push(`missing successful reviewer evidence: ${missingReviewers.join(', ')}`)
  }

  const blockingIssues = currentReviews.flatMap(review => review.issues.filter(isBlockingIssue))
  if (blockingIssues.length > 0) {
    reasons.push(`${blockingIssues.length} unresolved reviewer issue(s) remain`)
  }

  return {
    allowed: reasons.length === 0,
    expectedSnapshotId,
    enabledReviewers,
    successfulReviewers,
    blockingIssues,
    reasons,
    expectedRunId: latest?.runId,
    expectedExecutionVersion: latest?.version,
    expectedGuidanceId: latestGuidanceId
  }
}
