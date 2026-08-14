import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildEvidenceManifest, verifyEvidenceManifest } from './evidence-bundle-service.js'

function sections(taskStatus = 'reviewing'): Record<string, unknown> {
  return {
    exportMetadata: {
      schemaVersion: '3.0',
      exportedAt: '2026-08-13T00:00:00.000Z',
      attestation: {
        status: 'unsigned',
        authenticity: 'not_authenticated',
        integrityClaim: 'internal_self_consistency_only',
        warning: 'unsigned'
      }
    },
    task: { id: '12', status: taskStatus },
    messages: [],
    planVersions: [],
    finalPlan: null,
    humanApproval: null,
    executionVersions: [],
    codeReviews: [],
    tokenUsage: {},
    runs: [{ id: '8' }],
    monitoring: {},
    authorizations: [],
    auditEvents: [],
    resourceBudget: null,
    budgetEvents: [],
    queueEntries: [],
    leases: [],
    verificationBaselines: [],
    workspaceArtifactLedger: [],
    workspaceArtifacts: {}
  }
}

describe('evidence bundle manifest', () => {
  it('is stable across section key ordering and detects tampering', () => {
    const original = sections()
    const manifest = buildEvidenceManifest(original)
    assert.equal(manifest.rootHash, buildEvidenceManifest({ ...original }).rootHash)
    assert.equal(verifyEvidenceManifest(original, manifest), true)
    assert.equal(
      verifyEvidenceManifest(sections('completed'), manifest),
      false
    )
    assert.throws(() => buildEvidenceManifest({ task: {} }), /exactly/)
  })
})
