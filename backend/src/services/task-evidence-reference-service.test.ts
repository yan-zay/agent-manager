import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DbClient } from '../db.js'
import {
  assertTaskEvidenceReferencesValidWithClient,
  buildTaskEvidenceReferenceBinding,
  computeHumanAcceptanceEvidenceRoot,
  type EvidenceReferenceBindingInput
} from './task-evidence-reference-service.js'
import { canonicalJson, sha256 } from './task-audit-service.js'

const HASH = (character: string): string => character.repeat(64)

function binding(overrides: Partial<EvidenceReferenceBindingInput> = {}): EvidenceReferenceBindingInput {
  return {
    taskId: '9007199254740993',
    upstreamTaskId: '9007199254740992',
    upstreamRunId: '7000000000000001',
    upstreamExecutionVersion: 2,
    executionHistoryRecordId: '8000000000000001',
    executionArtifactSha256: HASH('a'),
    workspaceSnapshotId: `sha256:${HASH('b')}`,
    evidenceRootSha256: HASH('c'),
    acceptanceAuditEventId: '6000000000000001',
    acceptanceEventSha256: HASH('d'),
    executionPayloadSha256: HASH('e'),
    workspaceManifestSha256: HASH('b'),
    workspaceArtifactCount: 4,
    createdBy: 'local-user',
    requestId: 'request-1',
    ...overrides
  }
}

describe('task evidence reference binding', () => {
  it('rejects non-canonical task aliases before reading any evidence row', async () => {
    const unexpectedClient = {
      async query() {
        throw new Error('unexpected query')
      },
      async queryOne() {
        throw new Error('unexpected queryOne')
      },
      async execute() {
        throw new Error('unexpected execute')
      }
    } as DbClient
    await assert.rejects(
      assertTaskEvidenceReferencesValidWithClient(unexpectedClient, '01'),
      /canonical positive BIGINT string/
    )
  })

  it('reproduces the human acceptance root from control-plane fields and verification evidence', () => {
    const input = {
      runId: '17',
      executionVersion: 3,
      workspaceSnapshotId: `sha256:${HASH('1')}`,
      guidanceId: null,
      reviewers: ['B', 'C'],
      verificationProfileSha256: HASH('2'),
      verificationProfileVersion: '7',
      verification: [{ name: 'test', required: true, passed: true }]
    }
    const expected = sha256(
      JSON.stringify({
        runId: input.runId,
        executionVersion: input.executionVersion,
        workspaceSnapshotId: input.workspaceSnapshotId,
        guidanceId: null,
        reviewers: input.reviewers,
        verificationProfile: {
          profileSha256: input.verificationProfileSha256,
          version: input.verificationProfileVersion
        },
        verification: input.verification
      })
    )
    assert.equal(computeHumanAcceptanceEvidenceRoot(input), expected)
  })

  it('binds every local evidence identity and the no-authority boundary deterministically', () => {
    const first = buildTaskEvidenceReferenceBinding(binding())
    const second = buildTaskEvidenceReferenceBinding(binding())
    assert.match(first, /^[a-f0-9]{64}$/)
    assert.equal(first, second)

    assert.notEqual(
      first,
      buildTaskEvidenceReferenceBinding(binding({ acceptanceEventSha256: HASH('f') }))
    )
    assert.notEqual(
      first,
      buildTaskEvidenceReferenceBinding(binding({ executionArtifactSha256: undefined }))
    )
    assert.notEqual(
      first,
      buildTaskEvidenceReferenceBinding(binding({ requestId: 'request-2' }))
    )
  })

  it('does not confuse canonical object ordering with the acceptance root ordering contract', () => {
    const verification = [{ output: 'ok', passed: true }]
    const root = computeHumanAcceptanceEvidenceRoot({
      runId: '9',
      executionVersion: 1,
      workspaceSnapshotId: `sha256:${HASH('9')}`,
      guidanceId: 'guidance-1',
      reviewers: ['B'],
      verificationProfileSha256: HASH('8'),
      verificationProfileVersion: '1',
      verification
    })
    const incorrectlyCanonicalized = sha256(
      canonicalJson({
        runId: '9',
        executionVersion: 1,
        workspaceSnapshotId: `sha256:${HASH('9')}`,
        guidanceId: 'guidance-1',
        reviewers: ['B'],
        verificationProfile: { profileSha256: HASH('8'), version: '1' },
        verification
      })
    )
    assert.notEqual(root, incorrectlyCanonicalized)
  })
})
