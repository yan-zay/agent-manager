import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { VerificationResult, VerificationWaiver } from '../types/session.js'
import { computeVerificationWaiverSha256, evaluateVerificationGate } from './verification-gate.js'
import {
  bindBaselineVerificationResults,
  buildVerificationProfileSnapshot,
  compareVerificationResults,
  computeVerificationBaselineSha256
} from './verification-baseline-service.js'

const SNAPSHOT = `sha256:${'a'.repeat(64)}`
const WAIVER_PROFILE = buildVerificationProfileSnapshot('stored', 'No commands', 'v1', [])
const WAIVER: VerificationWaiver = {
  id: 'waiver-1',
  reason: 'No automated command exists for this documentation-only task.',
  approvedBy: 'human',
  actor: { type: 'human', label: 'local-user' },
  approvedAt: new Date('2026-08-12T00:00:00.000Z'),
  expiresAt: new Date('2099-08-13T00:00:00.000Z'),
  scope: { kind: 'verification-coverage', profileSha256: WAIVER_PROFILE.profileSha256 },
  auditRequestId: 'request-1'
}

function result(overrides: Partial<VerificationResult> = {}): VerificationResult {
  return {
    name: 'tests',
    command: 'npm test',
    passed: true,
    output: 'ok',
    duration: 1,
    required: true,
    workspaceSnapshotId: SNAPSHOT,
    ...overrides
  }
}

describe('verification acceptance gate', () => {
  it('accepts a required PASS on the exact reviewed snapshot', () => {
    const decision = evaluateVerificationGate([result()], SNAPSHOT)
    assert.equal(decision.allowed, true)
    assert.equal(decision.hasRequiredPass, true)
    assert.equal(decision.snapshotConsistent, true)
  })

  it('accepts an explicit human waiver on the exact reviewed snapshot', () => {
    const [waiverResult] = compareVerificationResults(
      [
        result({
          name: 'verification waiver',
          command: 'explicit human waiver',
          required: false,
          waived: true,
          waiverId: WAIVER.id,
          waiverSha256: computeVerificationWaiverSha256(WAIVER),
          waiverAuditRequestId: WAIVER.auditRequestId
        })
      ],
      WAIVER_PROFILE,
      undefined,
      { baseCommit: 'b'.repeat(40), workspaceSnapshotId: SNAPSHOT, executionVersion: 1 }
    )
    const decision = evaluateVerificationGate(
      [waiverResult],
      SNAPSHOT,
      WAIVER
    )
    assert.equal(decision.allowed, true)
    assert.equal(decision.hasExplicitWaiver, true)
  })

  it('rejects empty or all-optional evidence even when nothing failed', () => {
    assert.equal(evaluateVerificationGate([], SNAPSHOT).allowed, false)
    const optionalOnly = evaluateVerificationGate([result({ required: false })], SNAPSHOT)
    assert.equal(optionalOnly.allowed, false)
    assert.match(optionalOnly.reason || '', /required PASS|waiver/)
  })

  it('rejects failed required evidence even when another required command passed', () => {
    const decision = evaluateVerificationGate(
      [result(), result({ name: 'build', command: 'npm run build', passed: false })],
      SNAPSHOT
    )
    assert.equal(decision.allowed, false)
    assert.deepEqual(decision.failedRequiredNames, ['build'])
  })

  it('rejects missing, stale, or mixed workspace snapshot bindings', () => {
    assert.equal(evaluateVerificationGate([result({ workspaceSnapshotId: undefined })], SNAPSHOT).allowed, false)
    assert.equal(evaluateVerificationGate([result()], undefined).allowed, false)
    assert.equal(
      evaluateVerificationGate(
        [result(), result({ name: 'build', workspaceSnapshotId: `sha256:${'b'.repeat(64)}` })],
        SNAPSHOT
      ).allowed,
      false
    )
  })

  it('does not accept a failed, required, or unmarked waiver', () => {
    for (const invalid of [
      result({ required: false, waived: true, passed: false }),
      result({ required: true, waived: true, passed: true }),
      result({ required: false, waived: false, passed: true })
    ]) {
      assert.equal(evaluateVerificationGate([invalid], SNAPSHOT).allowed, false)
    }
  })

  it('rejects a waiver that is not bound to the locally persisted authorization', () => {
    const unsigned = result({ required: false, waived: true })
    assert.equal(evaluateVerificationGate([unsigned], SNAPSHOT, WAIVER).allowed, false)
    const forged = result({
      required: false,
      waived: true,
      waiverId: WAIVER.id,
      waiverSha256: '0'.repeat(64),
      waiverAuditRequestId: WAIVER.auditRequestId
    })
    assert.equal(evaluateVerificationGate([forged], SNAPSHOT, WAIVER).allowed, false)
  })

  it('fails closed after waiver expiry or under the wrong profile scope', () => {
    const expired = { ...WAIVER, expiresAt: new Date('2026-08-12T12:00:00.000Z') }
    assert.equal(
      computeVerificationWaiverSha256(expired, new Date('2026-08-13T00:00:00.000Z')),
      undefined
    )
    const wrongScope = result({
      required: false,
      waived: true,
      waiverId: WAIVER.id,
      waiverSha256: computeVerificationWaiverSha256(WAIVER),
      waiverAuditRequestId: WAIVER.auditRequestId,
      profileSha256: 'e'.repeat(64)
    })
    assert.equal(evaluateVerificationGate([wrongScope], SNAPSHOT, WAIVER).allowed, false)
  })

  it('allows exact historical failures while blocking new and environmental failures', () => {
    const profile = buildVerificationProfileSnapshot('stored', 'CI', 'v1', [
      { name: 'tests', command: 'npm test', required: true, timeout: 120000 }
    ])
    const baselineResults = bindBaselineVerificationResults(
      [result({ passed: false, output: 'known', failureKind: 'process_exit' })],
      profile,
      'b'.repeat(40),
      `sha256:${'b'.repeat(64)}`
    )
    const baselineInput = {
      taskId: '1',
      runId: '2',
      projectPath: '/repo',
      baseCommit: 'b'.repeat(40),
      workspaceSnapshotId: `sha256:${'b'.repeat(64)}`,
      profile,
      results: baselineResults
    }
    const [historical] = compareVerificationResults(
      [result({ passed: false, output: 'known', failureKind: 'process_exit' })],
      profile,
      { ...baselineInput, evidenceSha256: computeVerificationBaselineSha256(baselineInput) },
      { baseCommit: 'b'.repeat(40), workspaceSnapshotId: SNAPSHOT, executionVersion: 1 }
    )
    const accepted = evaluateVerificationGate(
      [historical],
      SNAPSHOT
    )
    assert.equal(accepted.allowed, true)
    assert.deepEqual(accepted.historicalFailureNames, ['tests'])
    assert.equal(
      evaluateVerificationGate(
        [result({ passed: false, classification: 'new_failure' })],
        SNAPSHOT
      ).allowed,
      false
    )
    assert.equal(
      evaluateVerificationGate(
        [result({ passed: false, classification: 'environment_blocked' })],
        SNAPSHOT
      ).allowed,
      false
    )
  })
})
