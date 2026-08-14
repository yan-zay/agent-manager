import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { VerificationResult } from '../types/session.js'
import {
  bindBaselineVerificationResults,
  buildVerificationProfileSnapshot,
  compareVerificationResults,
  computeVerificationBaselineSha256,
  verifyVerificationComparison,
  type VerificationBaselineRecord
} from './verification-baseline-service.js'

const BASE = 'a'.repeat(40)
const BASE_SNAPSHOT = `sha256:${'b'.repeat(64)}`
const CURRENT_SNAPSHOT = `sha256:${'c'.repeat(64)}`
const profile = buildVerificationProfileSnapshot('stored', 'CI', '2026-08-13T00:00:00.000Z', [
  { name: 'tests', command: 'npm test', required: true, timeout: 120000 }
])

function failure(output = 'AssertionError: expected 1 to equal 2'): VerificationResult {
  return {
    name: 'tests',
    command: 'npm test',
    passed: false,
    output,
    duration: 25,
    required: true,
    failureKind: 'process_exit'
  }
}

function makeBaseline(output?: string): VerificationBaselineRecord {
  const results = bindBaselineVerificationResults([failure(output)], profile, BASE, BASE_SNAPSHOT)
  const input = {
    taskId: '1',
    runId: '2',
    projectPath: 'C:\\repo',
    baseCommit: BASE,
    workspaceSnapshotId: BASE_SNAPSHOT,
    profile,
    results
  }
  return { ...input, evidenceSha256: computeVerificationBaselineSha256(input) }
}

describe('Verification baseline differential', () => {
  it('recomputes an exact historical failure offline', () => {
    assert.throws(
      () =>
        buildVerificationProfileSnapshot('stored', 'broken', 'v1', [
          { name: 'unsafe', command: 'npm test && echo bypassed', required: true, timeout: 120000 }
        ]),
      /Shell operator/
    )
    const [result] = compareVerificationResults([failure()], profile, makeBaseline(), {
      baseCommit: BASE,
      workspaceSnapshotId: CURRENT_SNAPSHOT,
      executionVersion: 3
    })
    assert.equal(result.classification, 'historical_failure')
    assert.equal(result.baseline?.workspaceSnapshotId, BASE_SNAPSHOT)
    assert.equal(verifyVerificationComparison(result), true)
  })

  it('classifies changed output, profile drift, and base-commit drift as new failures', () => {
    const baseline = makeBaseline()
    const [changed] = compareVerificationResults([failure('different failure')], profile, baseline, {
      baseCommit: BASE,
      workspaceSnapshotId: CURRENT_SNAPSHOT,
      executionVersion: 1
    })
    assert.equal(changed.classification, 'new_failure')

    const changedProfile = buildVerificationProfileSnapshot('stored', 'CI', 'v2', profile.commands)
    const [profileDrift] = compareVerificationResults([failure()], changedProfile, baseline, {
      baseCommit: BASE,
      workspaceSnapshotId: CURRENT_SNAPSHOT,
      executionVersion: 1
    })
    assert.equal(profileDrift.classification, 'new_failure')
    const driftedPass = compareVerificationResults(
      [{ ...failure(), passed: true, output: 'ok', failureKind: undefined }],
      changedProfile,
      baseline,
      { baseCommit: BASE, workspaceSnapshotId: CURRENT_SNAPSHOT, executionVersion: 1 }
    )
    assert.equal(driftedPass[0].classification, 'passed')
    assert.equal(driftedPass.at(-1)?.name, 'verification baseline binding')
    assert.equal(driftedPass.at(-1)?.classification, 'environment_blocked')

    const [baseDrift] = compareVerificationResults([failure()], profile, baseline, {
      baseCommit: 'd'.repeat(40),
      workspaceSnapshotId: CURRENT_SNAPSHOT,
      executionVersion: 1
    })
    assert.equal(baseDrift.classification, 'new_failure')
  })

  it('never treats interaction or environment blocking as historical', () => {
    for (const failureKind of [
      'no_progress_timeout',
      'aborted',
      'total_timeout',
      'workspace_mutation'
    ] as const) {
      const [result] = compareVerificationResults(
        [{ ...failure('blocked'), failureKind }],
        profile,
        makeBaseline('blocked'),
        { baseCommit: BASE, workspaceSnapshotId: CURRENT_SNAPSHOT, executionVersion: 1 }
      )
      assert.equal(
        result.classification,
        failureKind === 'no_progress_timeout' ? 'interactive_blocked' : 'environment_blocked'
      )
    }
  })

  it('detects tampering with the embedded comparison evidence', () => {
    const [result] = compareVerificationResults([failure()], profile, makeBaseline(), {
      baseCommit: BASE,
      workspaceSnapshotId: CURRENT_SNAPSHOT,
      executionVersion: 1
    })
    assert.equal(verifyVerificationComparison(result), true)
    result.classification = 'passed'
    assert.equal(verifyVerificationComparison(result), false)
  })

  it('rejects a baseline whose evidence hash was polluted', () => {
    const baseline = makeBaseline()
    baseline.results[0].output = 'forged but evidence hash unchanged'
    const [result] = compareVerificationResults([failure()], profile, baseline, {
      baseCommit: BASE,
      workspaceSnapshotId: CURRENT_SNAPSHOT,
      executionVersion: 1
    })
    assert.equal(result.classification, 'new_failure')
    assert.equal(result.baseline, undefined)
  })
})
