import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  DELIVERY_ACTIONS,
  DELIVERY_POLICY_VERSION,
  assertPreparedDeliveryIntegrity,
  buildDeliveryEvidenceBundle,
  normalizeDeliveryTarget,
  rejectExternalDraftDelivery,
  verifyDeliveryEvidenceBundle,
  type DeliveryAuthorizationRecord,
  type DeliveryEvidenceBinding,
  type DeliveryRequestRecord,
  type PreparedDelivery
} from './delivery-service.js'

const HASH = (character: string) => character.repeat(64)
const SNAPSHOT = `sha256:${HASH('a')}`
const TITLE = 'Draft delivery'
const BODY = 'Evidence-bound body'

function binding(): DeliveryEvidenceBinding {
  return {
    format: 'ai-factory-delivery-binding-v1',
    policyVersion: DELIVERY_POLICY_VERSION,
    mode: 'draft',
    authorizedActions: DELIVERY_ACTIONS,
    target: {
      provider: 'github',
      repository: 'example/project',
      baseBranch: 'main'
    },
    content: { titleSha256: HASH('1'), bodySha256: HASH('2') },
    task: {
      id: '7',
      status: 'completed',
      updatedAt: '2026-08-20T00:00:00.000Z',
      finalPlanSha256: HASH('3'),
      guidanceSnapshotId: null
    },
    source: {
      branch: 'ai-task/7',
      baseCommit: '4'.repeat(40),
      headCommit: '5'.repeat(40),
      snapshotId: SNAPSHOT,
      workspaceManifestSha256: HASH('6'),
      runId: '9',
      executionVersion: 3,
      clean: true
    },
    verification: {
      profileSha256: HASH('7'),
      profileVersion: 'v1',
      resultSha256: [HASH('8')]
    },
    reviewers: [
      { role: 'B', reviewId: 'review-b', reviewSha256: HASH('9') },
      { role: 'C', reviewId: 'review-c', reviewSha256: HASH('a') }
    ],
    publishability: { ready: true, blockers: [] }
  }
}

function fixtures(): {
  request: DeliveryRequestRecord
  authorization: DeliveryAuthorizationRecord
  current: PreparedDelivery
} {
  const bound = binding()
  bound.content = {
    titleSha256: createHash('sha256').update(TITLE).digest('hex'),
    bodySha256: createHash('sha256').update(BODY).digest('hex')
  }
  const evidence = buildDeliveryEvidenceBundle(
    bound,
    '2026-08-20T00:00:00.000Z'
  )
  const current: PreparedDelivery = {
    target: evidence.binding.target,
    title: TITLE,
    body: BODY,
    evidence,
    evidenceSha256: evidence.integrity.evidenceSha256,
    publishability: evidence.binding.publishability
  }
  const request: DeliveryRequestRecord = {
    id: '11',
    taskId: '7',
    runId: '9',
    target: evidence.binding.target,
    mode: 'draft',
    sourceBranch: evidence.binding.source.branch,
    sourceBaseCommit: evidence.binding.source.baseCommit,
    sourceHeadCommit: evidence.binding.source.headCommit,
    sourceSnapshotId: evidence.binding.source.snapshotId,
    executionVersion: evidence.binding.source.executionVersion,
    title: current.title,
    body: current.body,
    evidence,
    evidenceSha256: current.evidenceSha256,
    state: 'authorized',
    createdBy: 'local-user',
    requestId: 'request-prepare',
    createdAt: new Date('2026-08-20T00:00:00.000Z'),
    updatedAt: new Date('2026-08-20T00:01:00.000Z')
  }
  const authorization: DeliveryAuthorizationRecord = {
    id: '12',
    deliveryRequestId: request.id,
    taskId: request.taskId,
    actorLabel: 'local-user',
    requestId: 'request-authorize',
    policyVersion: DELIVERY_POLICY_VERSION,
    riskAcknowledged: true,
    reason: 'Create a draft for human review',
    authorizedActions: [...DELIVERY_ACTIONS],
    evidenceSha256: request.evidenceSha256,
    sourceSnapshotId: request.sourceSnapshotId,
    sourceHeadCommit: request.sourceHeadCommit,
    sourceBranch: request.sourceBranch,
    expiresAt: new Date('2026-08-20T01:00:00.000Z'),
    createdAt: new Date('2026-08-20T00:02:00.000Z')
  }
  return { request, authorization, current }
}

describe('draft delivery target and evidence', () => {
  it('accepts credential-free GitHub/GitLab paths and rejects URLs or malformed branches', () => {
    assert.deepEqual(
      normalizeDeliveryTarget({
        provider: 'GitHub',
        repository: 'deepseek-ai/deepseek-harness',
        baseBranch: 'release/v1'
      }),
      {
        provider: 'github',
        repository: 'deepseek-ai/deepseek-harness',
        baseBranch: 'release/v1'
      }
    )
    assert.throws(
      () =>
        normalizeDeliveryTarget({
          provider: 'github',
          repository: 'https://token@example.com/repo',
          baseBranch: 'main'
        }),
      /credential-free/
    )
    assert.throws(
      () =>
        normalizeDeliveryTarget({
          provider: 'gitlab',
          repository: 'group/project',
          baseBranch: '-force'
        }),
      /valid Git branch/
    )
  })

  it('hashes only the canonical binding, not generation time, and detects tampering', () => {
    const first = buildDeliveryEvidenceBundle(
      binding(),
      '2026-08-20T00:00:00.000Z'
    )
    const second = buildDeliveryEvidenceBundle(
      binding(),
      '2026-08-20T01:00:00.000Z'
    )
    assert.equal(
      first.integrity.evidenceSha256,
      second.integrity.evidenceSha256
    )
    assert.equal(verifyDeliveryEvidenceBundle(first), true)
    first.binding.target.repository = 'attacker/replaced'
    assert.equal(verifyDeliveryEvidenceBundle(first), false)
  })

  it('rejects top-level target, content or publishability that diverges from the binding', () => {
    const { current } = fixtures()
    assert.doesNotThrow(() => assertPreparedDeliveryIntegrity(current))
    assert.throws(
      () =>
        assertPreparedDeliveryIntegrity({
          ...current,
          title: 'Changed after evidence capture'
        }),
      /do not match/
    )
    assert.throws(
      () =>
        assertPreparedDeliveryIntegrity({
          ...current,
          publishability: { ready: false, blockers: ['changed'] }
        }),
      /do not match/
    )
  })
})

describe('external draft delivery kill switch', () => {
  it('never invokes an adapter candidate while external publish is disabled', () => {
    let calls = 0
    const fakeAdapter = {
      provider: 'github',
      async publishDraft() {
        calls += 1
        return {
          providerDeliveryId: '123',
          providerDeliveryUrl: 'https://github.com/example/project/pull/123',
          draft: true
        }
      }
    }

    assert.throws(
      () => rejectExternalDraftDelivery(fakeAdapter),
      (error: unknown) =>
        error instanceof Error &&
        /performs no push or GitHub\/GitLab write/.test(error.message)
    )
    assert.equal(calls, 0)
  })
})
