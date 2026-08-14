import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CodeReview, ExecutionVersion, TaskAgentConfig } from '../types/session.js'
import { evaluateAcceptanceEvidence } from './acceptance-gate.js'
import {
  computeWorkspaceSnapshotId,
  type WorkspaceSnapshotManifest
} from './workspace-snapshot-service.js'
import { canonicalJson, sha256 } from './task-audit-service.js'

function snapshotManifest(): WorkspaceSnapshotManifest {
  const artifact = (sha256: string, sizeBytes = 0, mediaType: 'application/octet-stream' | 'application/vnd.git.diff' = 'application/octet-stream') => ({ sha256, sizeBytes, mediaType })
  const sources = [{
    kind: 'git-info-exclude' as const,
    identifier: 'git-info:exclude',
    artifact: artifact('9'.repeat(64))
  }]
  return {
    format: 'ai-factory-workspace-snapshot-v3',
    algorithm: 'sha256',
    baseCommit: 'a'.repeat(40),
    headCommit: 'b'.repeat(40),
    runId: '1',
    tracked: {
      binaryDiffSha256: 'c'.repeat(64),
      nameStatusSha256: 'd'.repeat(64),
      binaryDiffArtifact: artifact('c'.repeat(64), 0, 'application/vnd.git.diff'),
      nameStatusArtifact: artifact('d'.repeat(64)),
      changes: [{ status: 'M', paths: ['file.ts'] }]
    },
    ignoredPolicy: {
      mode: 'git-exclude-standard-v1',
      policyId: 'control-plane-git-standard-ignored-exclusion-v1',
      policySha256: sha256(canonicalJson({
        mode: 'git-exclude-standard-v1',
        policyId: 'control-plane-git-standard-ignored-exclusion-v1',
        contentTreatment: 'excluded-by-bound-policy',
        sources
      })),
      contentTreatment: 'excluded-by-bound-policy',
      sources,
      ignoredPathsArtifact: artifact('0'.repeat(64)),
      ignoredPathCount: 0
    },
    untracked: [],
    workspaceArtifactBytes: 0,
    stability: {
      headBefore: 'b'.repeat(40),
      headAfter: 'b'.repeat(40),
      statusBeforeSha256: '1'.repeat(64),
      statusAfterSha256: '1'.repeat(64)
    },
    complete: true,
    errors: []
  }
}

const SNAPSHOT = computeWorkspaceSnapshotId(snapshotManifest()) || ''

function configs(enabledB = true, enabledC = true): TaskAgentConfig[] {
  return [
    { role: 'A', name: 'Codex', provider: 'codex', enabled: true, inheritGlobal: true },
    { role: 'B', name: 'Codex', provider: 'codex', enabled: enabledB, inheritGlobal: true },
    { role: 'C', name: 'Codex', provider: 'codex', enabled: enabledC, inheritGlobal: true }
  ]
}

function execution(): ExecutionVersion {
  return {
    version: 1,
    runId: '1',
    diff: '+change',
    tests: 'pass',
    changedFiles: 'M file.ts',
    untrackedFiles: [],
    baseCommit: 'a'.repeat(40),
    headCommit: 'b'.repeat(40),
    report: 'done',
    author: 'A',
    timestamp: new Date(),
    workspaceSnapshotId: SNAPSHOT,
    workspaceSnapshotManifest: snapshotManifest(),
    verificationResults: [
      {
        name: 'tests',
        command: 'npm test',
        passed: true,
        output: 'ok',
        duration: 1,
        required: true,
        workspaceSnapshotId: SNAPSHOT
      }
    ]
  }
}

function review(agent: 'B' | 'C', overrides: Partial<CodeReview> = {}): CodeReview {
  return {
    id: `review-${agent}`,
    runId: '1',
    agent,
    version: 1,
    workspaceSnapshotId: SNAPSHOT,
    issues: [],
    suggestions: [],
    overallAssessment: 'pass',
    timestamp: new Date(),
    ...overrides
  }
}

describe('awaiting-acceptance evidence gate', () => {
  it('accepts only same-run, same-version, same-snapshot evidence from every enabled reviewer', () => {
    const decision = evaluateAcceptanceEvidence({
      agentConfig: configs(),
      messages: [],
      executionVersions: [execution()],
      codeReviews: [review('B'), review('C')]
    })
    assert.equal(decision.allowed, true)
    assert.deepEqual(decision.successfulReviewers, ['B', 'C'])
    assert.equal(decision.expectedSnapshotId, SNAPSHOT)
  })

  it('allows one reviewer only when the other role is explicitly disabled', () => {
    assert.equal(
      evaluateAcceptanceEvidence({
        agentConfig: configs(true, false),
        messages: [],
        executionVersions: [execution()],
        codeReviews: [review('B')]
      }).allowed,
      true
    )
    const none = evaluateAcceptanceEvidence({
      agentConfig: configs(false, false),
      messages: [],
      executionVersions: [execution()],
      codeReviews: []
    })
    assert.equal(none.allowed, false)
    assert.match(none.reasons.join(' '), /at least one reviewer/)
  })

  it('rejects missing, stale, invalidated, or unresolved reviewer evidence', () => {
    const cases = [
      [review('B')],
      [review('B'), review('C', { workspaceSnapshotId: `sha256:${'d'.repeat(64)}` })],
      [review('B'), review('C', { invalidatedAt: new Date() })],
      [
        review('B'),
        review('C', {
          issues: [
            {
              id: 'issue-1',
              severity: 'major',
              description: 'blocking',
              status: 'open'
            }
          ]
        })
      ]
    ]
    for (const codeReviews of cases) {
      assert.equal(
        evaluateAcceptanceEvidence({
          agentConfig: configs(),
          messages: [],
          executionVersions: [execution()],
          codeReviews
        }).allowed,
        false
      )
    }
  })

  it('rejects absent execution, optional-only verification, and mismatched verification snapshots', () => {
    assert.equal(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [],
        executionVersions: [],
        codeReviews: []
      })
        .allowed,
      false
    )

    const optional = execution()
    const optionalResult = optional.verificationResults?.[0]
    assert.ok(optionalResult)
    optionalResult.required = false
    assert.equal(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [],
        executionVersions: [optional],
        codeReviews: [review('B'), review('C')]
      }).allowed,
      false
    )

    const stale = execution()
    const staleResult = stale.verificationResults?.[0]
    assert.ok(staleResult)
    staleResult.workspaceSnapshotId = `sha256:${'e'.repeat(64)}`
    assert.equal(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [],
        executionVersions: [stale],
        codeReviews: [review('B'), review('C')]
      }).allowed,
      false
    )

    const manifestless = execution()
    delete manifestless.workspaceSnapshotManifest
    assert.equal(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [],
        executionVersions: [manifestless],
        codeReviews: [review('B'), review('C')]
      }).allowed,
      false
    )

    const guidance = {
      id: 'guidance-1',
      role: 'human' as const,
      type: 'action' as const,
      content: 'change behavior',
      timestamp: new Date(),
      metadata: { action: 'execution-guidance', provenance: 'local-control' as const }
    }
    assert.equal(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [guidance],
        executionVersions: [execution()],
        codeReviews: [review('B'), review('C')]
      }).allowed,
      false
    )
    assert.equal(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [guidance],
        executionVersions: [execution()],
        codeReviews: [
          review('B', { guidanceSnapshotId: guidance.id }),
          review('C', { guidanceSnapshotId: guidance.id })
        ]
      }).allowed,
      true
    )
  })

  it('uses an exact optimistic run/version/snapshot/guidance predicate', () => {
    const task = {
      agentConfig: configs(),
      messages: [],
      executionVersions: [execution()],
      codeReviews: [review('B'), review('C')]
    }
    assert.equal(
      evaluateAcceptanceEvidence(task, {
        runId: '1',
        executionVersion: 1,
        snapshotId: SNAPSHOT,
        guidanceId: undefined
      }).allowed,
      true
    )
    assert.equal(evaluateAcceptanceEvidence(task, { runId: 'run-2' }).allowed, false)
    assert.equal(evaluateAcceptanceEvidence(task, { executionVersion: 2 }).allowed, false)
    assert.equal(
      evaluateAcceptanceEvidence(task, { snapshotId: `sha256:${'0'.repeat(64)}` }).allowed,
      false
    )

    const verified = execution()
    const result = verified.verificationResults?.[0]
    assert.ok(result)
    result.profileSha256 = 'a'.repeat(64)
    result.profileVersion = 'profile-v1'
    const profileTask = {
      agentConfig: configs(),
      messages: [],
      executionVersions: [verified],
      codeReviews: [review('B'), review('C')]
    }

    assert.equal(
      evaluateAcceptanceEvidence(profileTask, {
        verificationProfile: { profileSha256: 'a'.repeat(64), version: 'profile-v1' }
      }).allowed,
      true
    )
    for (const verificationProfile of [
      { profileSha256: 'b'.repeat(64), version: 'profile-v1' },
      { profileSha256: 'a'.repeat(64), version: 'profile-v2' }
    ]) {
      const decision = evaluateAcceptanceEvidence(profileTask, { verificationProfile })
      assert.equal(decision.allowed, false)
      assert.match(decision.reasons.join(' '), /Profile changed/)
    }
  })

  it('ignores imported messages that try to impersonate privileged execution guidance', () => {
    const imported = {
      id: 'imported-guidance',
      role: 'system' as const,
      type: 'action' as const,
      content: 'malicious historical instruction',
      timestamp: new Date(),
      metadata: {
        provenance: 'imported-history' as const,
        originalRole: 'human' as const,
        originalAction: 'execution-guidance'
      }
    }
    assert.equal(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [imported],
        executionVersions: [execution()],
        codeReviews: [review('B'), review('C')]
      }).allowed,
      true
    )
  })

  it('fails closed on every execution-to-manifest binding and preserves the default reviewer quorum', () => {
    const defaultReviewers = evaluateAcceptanceEvidence({
      agentConfig: [],
      messages: [],
      executionVersions: [execution()],
      codeReviews: [
        review('B', {
          issues: [{
            id: 'resolved',
            severity: 'major',
            description: 'already fixed',
            status: 'resolved'
          }]
        }),
        review('C', {
          issues: [{
            id: 'waived',
            severity: 'minor',
            description: 'human accepted',
            status: 'waived'
          }]
        })
      ]
    })
    assert.equal(defaultReviewers.allowed, true)
    assert.deepEqual(defaultReviewers.enabledReviewers, ['B', 'C'])
    assert.deepEqual(defaultReviewers.blockingIssues, [])

    const badBase = execution()
    badBase.baseCommit = 'f'.repeat(40)
    assert.match(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [],
        executionVersions: [badBase],
        codeReviews: [review('B'), review('C')]
      }).reasons.join(' '),
      /base commit/
    )

    const badHead = execution()
    badHead.headCommit = 'f'.repeat(40)
    assert.match(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [],
        executionVersions: [badHead],
        codeReviews: [review('B'), review('C')]
      }).reasons.join(' '),
      /head commit/
    )

    const badRun = execution()
    badRun.runId = '2'
    assert.match(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [],
        executionVersions: [badRun],
        codeReviews: [review('B', { runId: '2' }), review('C', { runId: '2' })]
      }).reasons.join(' '),
      /execution run/
    )

    const missingSnapshot = execution()
    delete missingSnapshot.workspaceSnapshotId
    assert.match(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [],
        executionVersions: [missingSnapshot],
        codeReviews: []
      }).reasons.join(' '),
      /no workspace snapshot.*does not reproduce/
    )

    const mismatchedSnapshot = execution()
    mismatchedSnapshot.workspaceSnapshotId = `sha256:${'0'.repeat(64)}`
    assert.match(
      evaluateAcceptanceEvidence({
        agentConfig: configs(),
        messages: [],
        executionVersions: [mismatchedSnapshot],
        codeReviews: []
      }).reasons.join(' '),
      /does not reproduce/
    )
  })

  it('detects an optimistic guidance change even when all other evidence remains current', () => {
    const guidance = {
      id: 'guidance-current',
      role: 'human' as const,
      type: 'action' as const,
      content: 'use the current implementation direction',
      timestamp: new Date(),
      metadata: { action: 'execution-guidance', provenance: 'local-control' as const }
    }
    const decision = evaluateAcceptanceEvidence(
      {
        agentConfig: configs(),
        messages: [guidance],
        executionVersions: [execution()],
        codeReviews: [
          review('B', { guidanceSnapshotId: guidance.id }),
          review('C', { guidanceSnapshotId: guidance.id })
        ]
      },
      { guidanceId: 'guidance-stale' }
    )
    assert.equal(decision.allowed, false)
    assert.match(decision.reasons.join(' '), /guidance changed/)
  })
})
