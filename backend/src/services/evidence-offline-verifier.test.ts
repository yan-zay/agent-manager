import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildEvidenceManifest } from './evidence-bundle-service.js'
import { canonicalJson, sha256 } from './task-audit-service.js'
import {
  computeWorkspaceSnapshotId,
  type WorkspaceSnapshotManifest
} from './workspace-snapshot-service.js'
import {
  bindBaselineVerificationResults,
  buildVerificationProfileSnapshot,
  compareVerificationResults,
  computeVerificationBaselineSha256
} from './verification-baseline-service.js'

function hash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

describe('offline evidence verifier', () => {
  it('recomputes raw workspace artifacts, verifies fixed sections, and rejects tampering', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ai-factory-evidence-'))
    try {
      const diff = Buffer.from('diff --git a/src/index.ts b/src/index.ts\n')
      const names = Buffer.from('M\0src/index.ts\0')
      const ignored = Buffer.alloc(0)
      const diffHash = hash(diff)
      const namesHash = hash(names)
      const ignoredHash = hash(ignored)
      const policySources = [{
        kind: 'git-info-exclude' as const,
        identifier: 'git-info:exclude',
        artifact: {
          sha256: ignoredHash,
          sizeBytes: 0,
          mediaType: 'application/octet-stream' as const
        }
      }]
      const workspaceSnapshotManifest: WorkspaceSnapshotManifest = {
        format: 'ai-factory-workspace-snapshot-v3',
        algorithm: 'sha256',
        baseCommit: 'a'.repeat(40),
        headCommit: 'b'.repeat(40),
        runId: '8',
        tracked: {
          binaryDiffSha256: diffHash,
          nameStatusSha256: namesHash,
          binaryDiffArtifact: {
            sha256: diffHash,
            sizeBytes: diff.length,
            mediaType: 'application/vnd.git.diff'
          },
          nameStatusArtifact: {
            sha256: namesHash,
            sizeBytes: names.length,
            mediaType: 'application/octet-stream'
          },
          changes: [{ status: 'M', paths: ['src/index.ts'] }]
        },
        ignoredPolicy: {
          mode: 'git-exclude-standard-v1',
          policyId: 'control-plane-git-standard-ignored-exclusion-v1',
          policySha256: sha256(canonicalJson({
            mode: 'git-exclude-standard-v1',
            policyId: 'control-plane-git-standard-ignored-exclusion-v1',
            contentTreatment: 'excluded-by-bound-policy',
            sources: policySources
          })),
          contentTreatment: 'excluded-by-bound-policy',
          sources: policySources,
          ignoredPathsArtifact: {
            sha256: ignoredHash,
            sizeBytes: 0,
            mediaType: 'application/octet-stream'
          },
          ignoredPathCount: 0
        },
        untracked: [],
        workspaceArtifactBytes: diff.length + names.length,
        stability: {
          headBefore: 'b'.repeat(40),
          headAfter: 'b'.repeat(40),
          statusBeforeSha256: '1'.repeat(64),
          statusAfterSha256: '1'.repeat(64)
        },
        complete: true,
        errors: []
      }
      const workspaceSnapshotId = computeWorkspaceSnapshotId(workspaceSnapshotManifest)
      if (!workspaceSnapshotId) throw new Error('test workspace manifest must be complete')
      const profile = buildVerificationProfileSnapshot('stored', 'CI', 'v1', [
        { name: 'tests', command: 'npm test', required: true, timeout: 120000 }
      ])
      const baselineResults = bindBaselineVerificationResults(
        [{
          name: 'tests', command: 'npm test', passed: false, output: 'known failure',
          duration: 1, required: true, failureKind: 'process_exit'
        }],
        profile,
        'a'.repeat(40),
        `sha256:${'9'.repeat(64)}`
      )
      const baselineInput = {
        taskId: '12', runId: '8', projectPath: '/repo', baseCommit: 'a'.repeat(40),
        workspaceSnapshotId: `sha256:${'9'.repeat(64)}`, profile, results: baselineResults
      }
      const verificationBaseline = {
        ...baselineInput,
        evidenceSha256: computeVerificationBaselineSha256(baselineInput)
      }
      const verificationResults = compareVerificationResults(
        [{
          name: 'tests', command: 'npm test', passed: false, output: 'known failure',
          duration: 2, required: true, failureKind: 'process_exit'
        }],
        profile,
        verificationBaseline,
        { baseCommit: 'a'.repeat(40), workspaceSnapshotId, executionVersion: 1 }
      )
      const executionVersions = [
        {
          version: 1,
          runId: '8',
          baseCommit: 'a'.repeat(40),
          headCommit: 'b'.repeat(40),
          workspaceSnapshotManifest,
          workspaceSnapshotId,
          verificationResults
        }
      ]
      const historyLedger = {
        storageVersion: 1,
        records: [
          {
            id: '1',
            kind: 'execution_version',
            sequenceNo: 1,
            payload: executionVersions[0],
            payloadSha256: sha256(canonicalJson(executionVersions[0])),
            trustLevel: 'local'
          }
        ]
      }
      const sections: Record<string, unknown> = {
        exportMetadata: {
          schemaVersion: '3.0',
          exportedAt: '2026-08-13T00:00:00.000Z',
          attestation: {
            status: 'unsigned',
            authenticity: 'not_authenticated',
            integrityClaim: 'internal_self_consistency_only',
            warning: '内部自洽但来源未认证。'
          }
        },
        task: {
          id: '12',
          status: 'awaiting_acceptance',
          historyLedger
        },
        messages: [],
        planVersions: [],
        finalPlan: null,
        humanApproval: null,
        executionVersions,
        codeReviews: [],
        tokenUsage: {},
        runs: [{ id: '8', status: 'completed' }],
        monitoring: {},
        authorizations: [],
        auditEvents: [],
        resourceBudget: { usage: { artifactBytes: 1_000 } },
        budgetEvents: [],
        queueEntries: [],
        leases: [],
        verificationBaselines: [verificationBaseline],
        workspaceArtifactLedger: [
          { task_id: '12', sha256: diffHash, size_bytes: diff.length, first_run_id: '8' },
          { task_id: '12', sha256: namesHash, size_bytes: names.length, first_run_id: '8' },
          { task_id: '12', sha256: ignoredHash, size_bytes: 0, first_run_id: '8' }
        ],
        workspaceArtifacts: {
          [diffHash]: {
            sizeBytes: diff.length,
            mediaTypes: ['application/vnd.git.diff'],
            encoding: 'base64',
            data: diff.toString('base64')
          },
          [namesHash]: {
            sizeBytes: names.length,
            mediaTypes: ['application/octet-stream'],
            encoding: 'base64',
            data: names.toString('base64')
          },
          [ignoredHash]: {
            sizeBytes: 0,
            mediaTypes: ['application/octet-stream'],
            encoding: 'base64',
            data: ''
          }
        }
      }
      const bundle: Record<string, unknown> = {
        version: '3.0',
        ...sections,
        evidenceManifest: buildEvidenceManifest(sections)
      }
      const file = join(directory, 'evidence.json')
      writeFileSync(file, JSON.stringify({ success: true, data: bundle }), 'utf8')
      const script = resolve(process.cwd(), 'scripts', 'verify-evidence.mjs')

      const output = execFileSync(process.execPath, [script, file], { encoding: 'utf8' })
      assert.match(output, /Evidence internally consistent: sha256:[a-f0-9]{64}/)
      assert.match(output, /verification comparisons: 1/)
      assert.match(output, /UNSIGNED \/ NOT AUTHENTICATED/)

      const taskSection = bundle.task as {
        status: string
        historyLedger?: { storageVersion: number; records: unknown[] }
      }
      const originalHistoryLedger = taskSection.historyLedger
      delete taskSection.historyLedger
      bundle.evidenceManifest = buildEvidenceManifest(
        Object.fromEntries(Object.keys(sections).map(key => [key, bundle[key as keyof typeof bundle]]))
      )
      writeFileSync(file, JSON.stringify(bundle), 'utf8')
      const missingLedger = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
      assert.equal(missingLedger.status, 1)
      assert.match(missingLedger.stderr, /task history ledger is required/)
      taskSection.historyLedger = { storageVersion: 0, records: [] }
      bundle.evidenceManifest = buildEvidenceManifest(
        Object.fromEntries(Object.keys(sections).map(key => [key, bundle[key as keyof typeof bundle]]))
      )
      writeFileSync(file, JSON.stringify(bundle), 'utf8')
      const downgradedLedger = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
      assert.equal(downgradedLedger.status, 1)
      assert.match(downgradedLedger.stderr, /requires normalized task history storage version 1/)

      taskSection.historyLedger = originalHistoryLedger
      bundle.evidenceManifest = buildEvidenceManifest(
        Object.fromEntries(Object.keys(sections).map(key => [key, bundle[key as keyof typeof bundle]]))
      )

      const exportedVerification = (bundle.executionVersions as Array<{
        verificationResults: Array<{ classification: string }>
      }>)[0].verificationResults[0]
      exportedVerification.classification = 'passed'
      bundle.evidenceManifest = buildEvidenceManifest(
        Object.fromEntries(Object.keys(sections).map(key => [key, bundle[key as keyof typeof bundle]]))
      )
      writeFileSync(file, JSON.stringify(bundle), 'utf8')
      const forgedComparison = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
      assert.equal(forgedComparison.status, 1)
      assert.match(
        forgedComparison.stderr,
        /task history execution_version payload hash mismatch|classification cannot be recomputed|comparison hash mismatch/
      )
      exportedVerification.classification = 'historical_failure'
      bundle.evidenceManifest = buildEvidenceManifest(
        Object.fromEntries(Object.keys(sections).map(key => [key, bundle[key as keyof typeof bundle]]))
      )

      taskSection.status = 'completed'
      writeFileSync(file, JSON.stringify(bundle), 'utf8')
      const tampered = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
      assert.equal(tampered.status, 1)
      assert.match(tampered.stderr, /section hash mismatch: task/)

      taskSection.status = 'awaiting_acceptance'
      const artifacts = bundle.workspaceArtifacts as Record<string, { data: string }>
      artifacts[diffHash].data = Buffer.from('forged').toString('base64')
      bundle.evidenceManifest = buildEvidenceManifest(
        Object.fromEntries(Object.keys(sections).map(key => [key, bundle[key as keyof typeof bundle]]))
      )
      writeFileSync(file, JSON.stringify(bundle), 'utf8')
      const forgedOriginal = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
      assert.equal(forgedOriginal.status, 1)
      assert.match(forgedOriginal.stderr, /workspace artifact .* content or size mismatch/)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
