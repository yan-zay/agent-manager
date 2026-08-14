import { createHash } from 'crypto'
import type { VerificationResult, VerificationWaiver } from '../types/session.js'
import { verifyVerificationComparison } from './verification-baseline-service.js'

export interface VerificationGateDecision {
  allowed: boolean
  failedRequiredNames: string[]
  historicalFailureNames: string[]
  newFailureNames: string[]
  blockedNames: string[]
  hasRequiredPass: boolean
  hasExplicitWaiver: boolean
  snapshotConsistent: boolean
  reason?: string
}

export function computeVerificationWaiverSha256(
  waiver: VerificationWaiver | null | undefined,
  now: Date = new Date()
): string | undefined {
  if (
    !waiver ||
    !waiver.id ||
    !waiver.reason.trim() ||
    waiver.approvedBy !== 'human' ||
    waiver.actor?.type !== 'human' ||
    !waiver.actor.label.trim() ||
    waiver.scope?.kind !== 'verification-coverage' ||
    !/^[a-f0-9]{64}$/.test(waiver.scope.profileSha256) ||
    !waiver.auditRequestId
  ) {
    return undefined
  }
  const approvedAt = new Date(waiver.approvedAt)
  const expiresAt = new Date(waiver.expiresAt)
  if (
    Number.isNaN(approvedAt.getTime()) ||
    Number.isNaN(expiresAt.getTime()) ||
    approvedAt.getTime() > now.getTime() ||
    expiresAt.getTime() <= now.getTime() ||
    expiresAt.getTime() <= approvedAt.getTime()
  ) return undefined
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: waiver.id,
        reason: waiver.reason,
        approvedBy: waiver.approvedBy,
        actor: waiver.actor,
        approvedAt: approvedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        scope: waiver.scope,
        auditRequestId: waiver.auditRequestId
      })
    )
    .digest('hex')
}

/**
 * A task may converge only when its verification evidence is complete and bound to the exact
 * workspace snapshot being reviewed. Merely having no failed required command is insufficient:
 * at least one required PASS or one explicit human waiver must exist.
 */
export function evaluateVerificationGate(
  results: readonly VerificationResult[],
  expectedSnapshotId: string | undefined,
  persistedWaiver?: VerificationWaiver | null
): VerificationGateDecision {
  const historicalFailureNames = results
    .filter(
      result =>
        result.required &&
        !result.passed &&
        result.classification === 'historical_failure' &&
        verifyVerificationComparison(result)
    )
    .map(result => result.name)
  const newFailureNames = results
    .filter(result => result.required && !result.passed && result.classification === 'new_failure')
    .map(result => result.name)
  const blockedNames = results
    .filter(result =>
      result.required &&
      !result.passed &&
      (result.classification === 'interactive_blocked' || result.classification === 'environment_blocked')
    )
    .map(result => result.name)
  const invalidComparisonNames = results
    .filter(
      result =>
        result.required &&
        Boolean(result.classification || result.comparisonSha256) &&
        !verifyVerificationComparison(result)
    )
    .map(result => result.name)
  const unclassifiedFailureNames = results
    .filter(result => result.required && !result.passed && !result.classification)
    .map(result => result.name)
  const failedRequiredNames = [...new Set([
    ...newFailureNames,
    ...blockedNames,
    ...invalidComparisonNames,
    ...unclassifiedFailureNames
  ])]
  const hasRequiredPass = results.some(result => result.required && result.passed)
  const expectedWaiverSha256 = computeVerificationWaiverSha256(persistedWaiver)
  const hasExplicitWaiver = results.some(
    result =>
      result.waived === true &&
      result.passed &&
      result.required === false &&
      Boolean(expectedWaiverSha256) &&
      result.waiverId === persistedWaiver?.id &&
      result.waiverSha256 === expectedWaiverSha256 &&
      result.waiverAuditRequestId === persistedWaiver?.auditRequestId &&
      result.profileSha256 === persistedWaiver?.scope.profileSha256 &&
      verifyVerificationComparison(result)
  )
  const hasMalformedWaiver = results.some(
    result =>
      result.waived === true &&
      (!result.passed ||
        result.required ||
        !expectedWaiverSha256 ||
        result.waiverId !== persistedWaiver?.id ||
        result.waiverSha256 !== expectedWaiverSha256 ||
        result.waiverAuditRequestId !== persistedWaiver?.auditRequestId ||
        result.profileSha256 !== persistedWaiver?.scope.profileSha256 ||
        !verifyVerificationComparison(result))
  )
  const snapshotConsistent = Boolean(
    expectedSnapshotId &&
      results.length > 0 &&
      results.every(result => result.workspaceSnapshotId === expectedSnapshotId)
  )

  if (failedRequiredNames.length > 0) {
    return {
      allowed: false,
      failedRequiredNames,
      historicalFailureNames,
      newFailureNames,
      blockedNames,
      hasRequiredPass,
      hasExplicitWaiver,
      snapshotConsistent,
      reason: `required verification failed: ${failedRequiredNames.join(', ')}`
    }
  }
  if (hasMalformedWaiver) {
    return {
      allowed: false,
      failedRequiredNames,
      historicalFailureNames,
      newFailureNames,
      blockedNames,
      hasRequiredPass,
      hasExplicitWaiver,
      snapshotConsistent,
      reason: 'verification waiver evidence is malformed'
    }
  }
  if (!snapshotConsistent) {
    return {
      allowed: false,
      failedRequiredNames,
      historicalFailureNames,
      newFailureNames,
      blockedNames,
      hasRequiredPass,
      hasExplicitWaiver,
      snapshotConsistent,
      reason: 'verification evidence is missing or bound to a different workspace snapshot'
    }
  }
  if (!hasRequiredPass && historicalFailureNames.length === 0 && !hasExplicitWaiver) {
    return {
      allowed: false,
      failedRequiredNames,
      historicalFailureNames,
      newFailureNames,
      blockedNames,
      hasRequiredPass,
      hasExplicitWaiver,
      snapshotConsistent,
      reason: 'verification requires at least one required PASS or an explicit human waiver'
    }
  }
  return {
    allowed: true,
    failedRequiredNames,
    historicalFailureNames,
    newFailureNames,
    blockedNames,
    hasRequiredPass,
    hasExplicitWaiver,
    snapshotConsistent
  }
}
