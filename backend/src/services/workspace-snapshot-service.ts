import { canonicalJson, sha256 } from './task-audit-service.js'

export interface WorkspaceTrackedChange {
  status: string
  paths: string[]
}

export interface WorkspaceArtifactRef {
  sha256: string
  sizeBytes: number
  mediaType: 'application/octet-stream' | 'application/vnd.git.diff' | 'application/json'
}

export interface WorkspaceIgnoredPolicySource {
  kind: 'repository-gitignore' | 'git-info-exclude' | 'global-excludes-file'
  identifier: string
  artifact: WorkspaceArtifactRef
}

export interface WorkspaceUntrackedEntry {
  path: string
  kind: 'file' | 'symlink' | 'non_regular' | 'unreadable'
  mode: number | null
  sizeBytes: number | null
  /** File bytes for files; link-target bytes for symlinks. */
  contentSha256: string | null
  /** Content-addressed original bytes. Missing originals make the snapshot unverifiable offline. */
  artifact: WorkspaceArtifactRef | null
}

export interface WorkspaceSnapshotManifest {
  format: 'ai-factory-workspace-snapshot-v3'
  algorithm: 'sha256'
  baseCommit: string
  headCommit: string
  runId: string
  tracked: {
    binaryDiffSha256: string
    nameStatusSha256: string
    binaryDiffArtifact: WorkspaceArtifactRef
    nameStatusArtifact: WorkspaceArtifactRef
    changes: WorkspaceTrackedChange[]
  }
  ignoredPolicy: {
    mode: 'git-exclude-standard-v1'
    policyId: 'control-plane-git-standard-ignored-exclusion-v1'
    policySha256: string
    contentTreatment: 'excluded-by-bound-policy'
    sources: WorkspaceIgnoredPolicySource[]
    /** Exact NUL-delimited ignored-path set excluded from this snapshot. */
    ignoredPathsArtifact: WorkspaceArtifactRef
    ignoredPathCount: number
  }
  untracked: WorkspaceUntrackedEntry[]
  /** Sum of logical raw artifact sizes referenced by this manifest. */
  workspaceArtifactBytes: number
  stability: {
    headBefore: string
    headAfter: string
    statusBeforeSha256: string
    statusAfterSha256: string
  }
  complete: boolean
  errors: string[]
}

const SHA256_HEX = /^[a-f0-9]{64}$/
const FULL_COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareCodeUnits)
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function canonicalArtifactRef(ref: WorkspaceArtifactRef): WorkspaceArtifactRef {
  return {
    sha256: ref.sha256.toLowerCase(),
    sizeBytes: ref.sizeBytes,
    mediaType: ref.mediaType
  }
}

/**
 * Produces the canonical value that is signed by workspaceSnapshotId. The manifest deliberately
 * stores hashes rather than trusting a rendered diff excerpt, so binary tracked content and every
 * untracked entry participate in the same reproducible identity.
 */
export function canonicalWorkspaceSnapshotManifest(
  manifest: WorkspaceSnapshotManifest
): WorkspaceSnapshotManifest {
  return {
    format: 'ai-factory-workspace-snapshot-v3',
    algorithm: 'sha256',
    baseCommit: manifest.baseCommit.toLowerCase(),
    headCommit: manifest.headCommit.toLowerCase(),
    runId: manifest.runId,
    tracked: {
      binaryDiffSha256: manifest.tracked.binaryDiffSha256.toLowerCase(),
      nameStatusSha256: manifest.tracked.nameStatusSha256.toLowerCase(),
      binaryDiffArtifact: canonicalArtifactRef(manifest.tracked.binaryDiffArtifact),
      nameStatusArtifact: canonicalArtifactRef(manifest.tracked.nameStatusArtifact),
      changes: manifest.tracked.changes.map(change => ({
        status: change.status,
        paths: [...change.paths]
      }))
    },
    ignoredPolicy: {
      mode: 'git-exclude-standard-v1',
      policyId: 'control-plane-git-standard-ignored-exclusion-v1',
      policySha256: manifest.ignoredPolicy.policySha256.toLowerCase(),
      contentTreatment: 'excluded-by-bound-policy',
      sources: [...manifest.ignoredPolicy.sources]
        .map(source => ({
          kind: source.kind,
          identifier: source.identifier,
          artifact: canonicalArtifactRef(source.artifact)
        }))
        .sort((left, right) => compareCodeUnits(left.identifier, right.identifier)),
      ignoredPathsArtifact: canonicalArtifactRef(manifest.ignoredPolicy.ignoredPathsArtifact),
      ignoredPathCount: manifest.ignoredPolicy.ignoredPathCount
    },
    untracked: [...manifest.untracked]
      .map(entry => ({
        path: entry.path,
        kind: entry.kind,
        mode: entry.mode,
        sizeBytes: entry.sizeBytes,
        contentSha256: entry.contentSha256?.toLowerCase() || null,
        artifact: entry.artifact ? canonicalArtifactRef(entry.artifact) : null
      }))
      .sort((left, right) => compareCodeUnits(left.path, right.path)),
    workspaceArtifactBytes: manifest.workspaceArtifactBytes,
    stability: {
      headBefore: manifest.stability.headBefore.toLowerCase(),
      headAfter: manifest.stability.headAfter.toLowerCase(),
      statusBeforeSha256: manifest.stability.statusBeforeSha256.toLowerCase(),
      statusAfterSha256: manifest.stability.statusAfterSha256.toLowerCase()
    },
    complete: manifest.complete,
    errors: sortedUnique(manifest.errors)
  }
}

function getArtifactRefError(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'artifact ref is missing'
  const ref = value as Partial<WorkspaceArtifactRef>
  if (!SHA256_HEX.test(ref.sha256 || '')) return 'artifact ref hash is malformed'
  if (!Number.isInteger(ref.sizeBytes) || Number(ref.sizeBytes) < 0) {
    return 'artifact ref size is malformed'
  }
  if (
    !['application/octet-stream', 'application/vnd.git.diff', 'application/json'].includes(
      ref.mediaType || ''
    )
  ) {
    return 'artifact ref media type is unsupported'
  }
  return undefined
}

export function getWorkspaceSnapshotManifestError(
  value: unknown
): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'workspace snapshot manifest is not an object'
  }
  const manifest = value as Partial<WorkspaceSnapshotManifest>
  if (
    manifest.format !== 'ai-factory-workspace-snapshot-v3' ||
    manifest.algorithm !== 'sha256'
  ) {
    return 'workspace snapshot manifest format is unsupported'
  }
  if (!manifest.baseCommit || !FULL_COMMIT.test(manifest.baseCommit.toLowerCase())) {
    return 'workspace snapshot baseCommit is not a full commit SHA'
  }
  if (!manifest.headCommit || !FULL_COMMIT.test(manifest.headCommit.toLowerCase())) {
    return 'workspace snapshot headCommit is not a full commit SHA'
  }
  if (typeof manifest.runId !== 'string' || !/^[1-9]\d{0,18}$/.test(manifest.runId)) {
    return 'workspace snapshot runId is not a positive BIGINT string'
  }
  if (
    !manifest.tracked ||
    !SHA256_HEX.test(manifest.tracked.binaryDiffSha256 || '') ||
    !SHA256_HEX.test(manifest.tracked.nameStatusSha256 || '') ||
    getArtifactRefError(manifest.tracked.binaryDiffArtifact) ||
    getArtifactRefError(manifest.tracked.nameStatusArtifact) ||
    manifest.tracked.binaryDiffArtifact?.sha256 !== manifest.tracked.binaryDiffSha256 ||
    manifest.tracked.nameStatusArtifact?.sha256 !== manifest.tracked.nameStatusSha256 ||
    !Array.isArray(manifest.tracked.changes)
  ) {
    return 'workspace snapshot tracked manifest is malformed'
  }
  for (const change of manifest.tracked.changes) {
    if (
      !change ||
      typeof change.status !== 'string' ||
      !change.status ||
      !Array.isArray(change.paths) ||
      change.paths.length < 1 ||
      change.paths.some(path => typeof path !== 'string' || !path)
    ) {
      return 'workspace snapshot tracked change is malformed'
    }
  }
  if (
    !manifest.ignoredPolicy ||
    manifest.ignoredPolicy.mode !== 'git-exclude-standard-v1' ||
    manifest.ignoredPolicy.policyId !== 'control-plane-git-standard-ignored-exclusion-v1' ||
    !SHA256_HEX.test(manifest.ignoredPolicy.policySha256 || '') ||
    manifest.ignoredPolicy.contentTreatment !== 'excluded-by-bound-policy' ||
    !Array.isArray(manifest.ignoredPolicy.sources) ||
    !manifest.ignoredPolicy.sources.some(source => source.kind === 'git-info-exclude') ||
    getArtifactRefError(manifest.ignoredPolicy.ignoredPathsArtifact) ||
    !Number.isInteger(manifest.ignoredPolicy.ignoredPathCount) ||
    manifest.ignoredPolicy.ignoredPathCount < 0
  ) {
    return 'workspace snapshot ignored exclusion policy is malformed'
  }
  const sourceIdentifiers = new Set<string>()
  for (const source of manifest.ignoredPolicy.sources) {
    if (
      !source ||
      !['repository-gitignore', 'git-info-exclude', 'global-excludes-file'].includes(source.kind) ||
      typeof source.identifier !== 'string' ||
      !source.identifier ||
      sourceIdentifiers.has(source.identifier) ||
      getArtifactRefError(source.artifact)
    ) {
      return 'workspace snapshot ignored exclusion source is malformed'
    }
    sourceIdentifiers.add(source.identifier)
  }
  const expectedPolicySha256 = sha256(
    canonicalJson({
      mode: manifest.ignoredPolicy.mode,
      policyId: manifest.ignoredPolicy.policyId,
      contentTreatment: manifest.ignoredPolicy.contentTreatment,
      sources: [...manifest.ignoredPolicy.sources]
        .map(source => ({
          kind: source.kind,
          identifier: source.identifier,
          artifact: canonicalArtifactRef(source.artifact)
        }))
        .sort((left, right) => compareCodeUnits(left.identifier, right.identifier))
    })
  )
  if (manifest.ignoredPolicy.policySha256 !== expectedPolicySha256) {
    return 'workspace snapshot ignored exclusion policy hash is inconsistent'
  }
  if (!Array.isArray(manifest.untracked)) {
    return 'workspace snapshot untracked manifest is missing'
  }
  const paths = new Set<string>()
  for (const entry of manifest.untracked) {
    if (
      !entry ||
      typeof entry.path !== 'string' ||
      !entry.path ||
      paths.has(entry.path) ||
      !['file', 'symlink', 'non_regular', 'unreadable'].includes(entry.kind) ||
      (entry.mode !== null && (!Number.isInteger(entry.mode) || entry.mode < 0)) ||
      (entry.sizeBytes !== null &&
        (!Number.isInteger(entry.sizeBytes) || entry.sizeBytes < 0)) ||
      (entry.contentSha256 !== null && !SHA256_HEX.test(entry.contentSha256 || '')) ||
      (entry.artifact !== null && Boolean(getArtifactRefError(entry.artifact)))
    ) {
      return 'workspace snapshot untracked entry is malformed'
    }
    if (
      (entry.kind === 'file' || entry.kind === 'symlink') &&
      (!Number.isInteger(entry.mode) ||
        Number(entry.mode) < 0 ||
        !Number.isInteger(entry.sizeBytes) ||
        Number(entry.sizeBytes) < 0 ||
        !SHA256_HEX.test(entry.contentSha256 || '') ||
        !entry.artifact ||
        entry.artifact.sha256 !== entry.contentSha256 ||
        entry.artifact.sizeBytes !== entry.sizeBytes)
    ) {
      return 'workspace snapshot content artifact is missing or inconsistent'
    }
    if (
      (entry.kind === 'unreadable' || entry.kind === 'non_regular') &&
      (entry.contentSha256 !== null || entry.artifact !== null)
    ) {
      return 'workspace snapshot uncaptured entry contains an artifact claim'
    }
    paths.add(entry.path)
  }
  if (
    !Number.isInteger(manifest.workspaceArtifactBytes) ||
    Number(manifest.workspaceArtifactBytes) < 0
  ) {
    return 'workspace snapshot artifact byte count is malformed'
  }
  const referencedBytes = [
    manifest.tracked.binaryDiffArtifact,
    manifest.tracked.nameStatusArtifact,
    manifest.ignoredPolicy.ignoredPathsArtifact,
    ...manifest.ignoredPolicy.sources.map(source => source.artifact),
    ...manifest.untracked.flatMap(entry => (entry.artifact ? [entry.artifact] : []))
  ].reduce((total, ref) => total + ref.sizeBytes, 0)
  if (referencedBytes !== manifest.workspaceArtifactBytes) {
    return 'workspace snapshot artifact byte count does not match references'
  }
  if (
    !manifest.stability ||
    !FULL_COMMIT.test(manifest.stability.headBefore?.toLowerCase() || '') ||
    !FULL_COMMIT.test(manifest.stability.headAfter?.toLowerCase() || '') ||
    !SHA256_HEX.test(manifest.stability.statusBeforeSha256 || '') ||
    !SHA256_HEX.test(manifest.stability.statusAfterSha256 || '')
  ) {
    return 'workspace snapshot stability evidence is malformed'
  }
  if (
    manifest.headCommit.toLowerCase() !== manifest.stability.headBefore.toLowerCase() ||
    manifest.stability.headBefore.toLowerCase() !== manifest.stability.headAfter.toLowerCase() ||
    manifest.stability.statusBeforeSha256 !== manifest.stability.statusAfterSha256
  ) {
    return 'workspace snapshot stability evidence records a concurrent mutation'
  }
  if (typeof manifest.complete !== 'boolean' || !Array.isArray(manifest.errors)) {
    return 'workspace snapshot completeness evidence is malformed'
  }
  if (manifest.errors.some(error => typeof error !== 'string' || !error)) {
    return 'workspace snapshot error evidence is malformed'
  }
  if (
    manifest.complete &&
    (manifest.errors.length > 0 ||
      manifest.untracked.some(entry =>
        entry.kind === 'unreadable' || entry.kind === 'non_regular'
      ))
  ) {
    return 'workspace snapshot claims completeness despite uncaptured entries'
  }
  return undefined
}

export function computeWorkspaceSnapshotId(
  manifest: WorkspaceSnapshotManifest
): string | undefined {
  if (getWorkspaceSnapshotManifestError(manifest) || !manifest.complete) return undefined
  return `sha256:${sha256(canonicalJson(canonicalWorkspaceSnapshotManifest(manifest)))}`
}

export function verifyWorkspaceSnapshotId(
  manifest: WorkspaceSnapshotManifest,
  expectedSnapshotId: string
): boolean {
  const actual = computeWorkspaceSnapshotId(manifest)
  return Boolean(actual && actual === expectedSnapshotId)
}
