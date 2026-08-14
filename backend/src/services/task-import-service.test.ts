import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EVIDENCE_SECTION_NAMES,
  buildEvidenceManifest
} from './evidence-bundle-service.js'
import {
  ImportPackageIntegrityError,
  inspectDeclaredEvidenceIntegrity
} from './task-import-service.js'

function evidencePackage(): Record<string, unknown> {
  const sections = Object.fromEntries(
    EVIDENCE_SECTION_NAMES.map(section => [section, section === 'task' ? { id: '1' } : []])
  )
  return { ...sections, evidenceManifest: buildEvidenceManifest(sections) }
}

describe('strict task import evidence preflight', () => {
  it('accepts an internally consistent unsigned bundle but keeps the claim distinct from trust', () => {
    const payload = evidencePackage()
    const result = inspectDeclaredEvidenceIntegrity(payload)
    assert.equal(result.internalIntegrity, 'verified')
    assert.equal(result.claimedRootSha256, (payload.evidenceManifest as { rootHash: string }).rootHash)
  })

  it('rejects a mutated declared bundle before a transaction can create a task', () => {
    const payload = evidencePackage()
    payload.messages = [{ content: 'tampered' }]
    assert.throws(
      () => inspectDeclaredEvidenceIntegrity(payload),
      (error: unknown) =>
        error instanceof ImportPackageIntegrityError && /hash verification/.test(error.message)
    )
  })

  it('allows legacy packages without a manifest and marks them not declared', () => {
    assert.deepEqual(inspectDeclaredEvidenceIntegrity({ task: {} }), {
      internalIntegrity: 'not_declared'
    })
  })
})
