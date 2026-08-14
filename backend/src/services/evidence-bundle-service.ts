import { canonicalJson, sha256 } from './task-audit-service.js'
import type { ExecutionVersion } from '../types/session.js'
import { readWorkspaceArtifact } from './workspace-artifact-store.js'
import {
  getWorkspaceSnapshotManifestError,
  type WorkspaceArtifactRef
} from './workspace-snapshot-service.js'

export const EVIDENCE_SECTION_NAMES = [
  'exportMetadata',
  'task',
  'messages',
  'planVersions',
  'finalPlan',
  'humanApproval',
  'executionVersions',
  'codeReviews',
  'tokenUsage',
  'runs',
  'monitoring',
  'authorizations',
  'auditEvents',
  'resourceBudget',
  'budgetEvents',
  'queueEntries',
  'leases',
  'verificationBaselines',
  'workspaceArtifactLedger',
  'workspaceArtifacts'
] as const

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export interface ExportedWorkspaceArtifact {
  sizeBytes: number
  mediaTypes: WorkspaceArtifactRef['mediaType'][]
  encoding: 'base64'
  data: string
}

export async function collectWorkspaceArtifacts(
  executionVersions: readonly ExecutionVersion[]
): Promise<Record<string, ExportedWorkspaceArtifact>> {
  const refs = new Map<string, { sizeBytes: number; mediaTypes: Set<WorkspaceArtifactRef['mediaType']> }>()
  for (const [index, version] of executionVersions.entries()) {
    if (!version.workspaceSnapshotId && !version.workspaceSnapshotManifest) continue
    if (!version.workspaceSnapshotId || !version.workspaceSnapshotManifest) {
      throw new Error(`execution version ${index + 1} contains partial workspace evidence`)
    }
    const error = getWorkspaceSnapshotManifestError(version.workspaceSnapshotManifest)
    if (error || !version.workspaceSnapshotManifest.complete) {
      throw new Error(`execution version ${index + 1} workspace manifest is not exportable: ${error || 'incomplete'}`)
    }
    const manifest = version.workspaceSnapshotManifest
    const versionRefs = [
      manifest.tracked.binaryDiffArtifact,
      manifest.tracked.nameStatusArtifact,
      manifest.ignoredPolicy.ignoredPathsArtifact,
      ...manifest.ignoredPolicy.sources.map(source => source.artifact),
      ...manifest.untracked.flatMap(entry => (entry.artifact ? [entry.artifact] : []))
    ]
    for (const ref of versionRefs) {
      const existing = refs.get(ref.sha256)
      if (existing && existing.sizeBytes !== ref.sizeBytes) {
        throw new Error(`workspace artifact ${ref.sha256} has conflicting metadata`)
      }
      if (existing) existing.mediaTypes.add(ref.mediaType)
      else refs.set(ref.sha256, { sizeBytes: ref.sizeBytes, mediaTypes: new Set([ref.mediaType]) })
    }
  }
  const output: Record<string, ExportedWorkspaceArtifact> = {}
  for (const hash of [...refs.keys()].sort(compareCodeUnits)) {
    const ref = refs.get(hash)
    if (!ref) throw new Error(`workspace artifact ${hash} metadata disappeared during export`)
    const bytes = await readWorkspaceArtifact(hash)
    if (bytes.length !== ref.sizeBytes) {
      throw new Error(`workspace artifact ${hash} size does not match manifest`)
    }
    output[hash] = {
      sizeBytes: bytes.length,
      mediaTypes: [...ref.mediaTypes].sort(compareCodeUnits),
      encoding: 'base64',
      data: bytes.toString('base64')
    }
  }
  return output
}

function getSectionNames(sections: Record<string, unknown>): string[] {
  return Object.keys(sections).sort(compareCodeUnits)
}

export function hasExactEvidenceSections(sections: Record<string, unknown>): boolean {
  return (
    canonicalJson(getSectionNames(sections)) ===
    canonicalJson([...EVIDENCE_SECTION_NAMES].sort(compareCodeUnits))
  )
}

export interface EvidenceManifest {
  format: 'ai-factory-evidence-v2'
  algorithm: 'sha256'
  sectionHashes: Record<string, string>
  rootHash: string
}

export function buildEvidenceManifest(sections: Record<string, unknown>): EvidenceManifest {
  if (!hasExactEvidenceSections(sections)) {
    throw new Error(`evidence bundle must contain exactly: ${EVIDENCE_SECTION_NAMES.join(', ')}`)
  }
  const sectionHashes = Object.fromEntries(
    Object.entries(sections)
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([name, value]) => [name, sha256(canonicalJson(value))])
  )
  return {
    format: 'ai-factory-evidence-v2',
    algorithm: 'sha256',
    sectionHashes,
    rootHash: sha256(canonicalJson(sectionHashes)),
  }
}

export function verifyEvidenceManifest(
  sections: Record<string, unknown>,
  manifest: EvidenceManifest
): boolean {
  if (manifest.format !== 'ai-factory-evidence-v2' || manifest.algorithm !== 'sha256') return false
  if (!hasExactEvidenceSections(sections)) return false
  const expected = buildEvidenceManifest(sections)
  return (
    expected.rootHash === manifest.rootHash &&
    canonicalJson(expected.sectionHashes) === canonicalJson(manifest.sectionHashes)
  )
}
