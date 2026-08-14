#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { TextDecoder } from 'node:util'

const SECTION_NAMES = [
  'exportMetadata', 'task', 'messages', 'planVersions', 'finalPlan', 'humanApproval',
  'executionVersions', 'codeReviews', 'tokenUsage', 'runs', 'monitoring',
  'authorizations', 'auditEvents', 'resourceBudget', 'budgetEvents', 'queueEntries',
  'leases', 'verificationBaselines', 'workspaceArtifactLedger', 'workspaceArtifacts'
]
const SHA256_HEX = /^[a-f0-9]{64}$/
const FULL_COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const BIGINT_ID = /^[1-9]\d{0,18}$/

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([key, entry]) => [key, canonicalize(entry)])
    )
  }
  return value
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value))
}

function sha256Bytes(value) {
  return createHash('sha256').update(value).digest('hex')
}

function sha256Text(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function fail(message) {
  process.stderr.write(`Evidence verification failed: ${message}\n`)
  process.exitCode = 1
}

function decodeBlob(hash, value) {
  if (
    !value ||
    value.encoding !== 'base64' ||
    !Number.isSafeInteger(value.sizeBytes) ||
    value.sizeBytes < 0 ||
    !Array.isArray(value.mediaTypes) ||
    value.mediaTypes.some(type => typeof type !== 'string') ||
    typeof value.data !== 'string' ||
    value.data.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.data)
  ) {
    throw new Error(`workspace artifact ${hash} is malformed`)
  }
  const bytes = Buffer.from(value.data, 'base64')
  if (bytes.toString('base64') !== value.data) {
    throw new Error(`workspace artifact ${hash} has a non-canonical base64 encoding`)
  }
  if (bytes.length !== value.sizeBytes || sha256Bytes(bytes) !== hash) {
    throw new Error(`workspace artifact ${hash} content or size mismatch`)
  }
  return bytes
}

function artifactRef(value, blobs, expectedMediaType) {
  if (
    !value ||
    !SHA256_HEX.test(value.sha256 || '') ||
    !Number.isSafeInteger(value.sizeBytes) ||
    value.sizeBytes < 0 ||
    value.mediaType !== expectedMediaType
  ) {
    throw new Error('workspace artifact reference is malformed')
  }
  const blob = blobs.get(value.sha256)
  if (!blob || blob.bytes.length !== value.sizeBytes || !blob.mediaTypes.includes(value.mediaType)) {
    throw new Error(`workspace artifact ${value.sha256} is missing or metadata does not match`)
  }
  return {
    sha256: value.sha256.toLowerCase(),
    sizeBytes: value.sizeBytes,
    mediaType: value.mediaType
  }
}

function parseNulPaths(bytes, label) {
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`${label} contains a non-UTF-8 path`)
  }
  const fields = text.split('\0')
  if (fields.at(-1) === '') fields.pop()
  if (fields.some(path => !path)) throw new Error(`${label} contains an empty path`)
  return fields
}

function parseNameStatus(bytes) {
  const fields = parseNulPaths(bytes, 'tracked name-status')
  const changes = []
  for (let index = 0; index < fields.length; ) {
    const status = fields[index++]
    const pathCount = /^[RC]/.test(status) ? 2 : 1
    const paths = fields.slice(index, index + pathCount)
    if (paths.length !== pathCount || paths.some(path => !path)) {
      throw new Error(`tracked name-status is malformed at ${status}`)
    }
    index += pathCount
    changes.push({ status, paths })
  }
  return changes
}

function normalizeWorkspaceManifest(value, blobs) {
  if (
    !value ||
    value.format !== 'ai-factory-workspace-snapshot-v3' ||
    value.algorithm !== 'sha256' ||
    typeof value.baseCommit !== 'string' ||
    !FULL_COMMIT.test(value.baseCommit.toLowerCase()) ||
    typeof value.headCommit !== 'string' ||
    !FULL_COMMIT.test(value.headCommit.toLowerCase()) ||
    typeof value.runId !== 'string' ||
    !BIGINT_ID.test(value.runId) ||
    !value.tracked ||
    !Array.isArray(value.tracked.changes) ||
    !value.ignoredPolicy ||
    value.ignoredPolicy.mode !== 'git-exclude-standard-v1' ||
    value.ignoredPolicy.policyId !== 'control-plane-git-standard-ignored-exclusion-v1' ||
    value.ignoredPolicy.contentTreatment !== 'excluded-by-bound-policy' ||
    !SHA256_HEX.test(value.ignoredPolicy.policySha256 || '') ||
    !Array.isArray(value.ignoredPolicy.sources) ||
    !value.ignoredPolicy.sources.some(source => source?.kind === 'git-info-exclude') ||
    !Number.isSafeInteger(value.ignoredPolicy.ignoredPathCount) ||
    value.ignoredPolicy.ignoredPathCount < 0 ||
    !Array.isArray(value.untracked) ||
    !Number.isSafeInteger(value.workspaceArtifactBytes) ||
    value.workspaceArtifactBytes < 0 ||
    !value.stability ||
    value.complete !== true ||
    !Array.isArray(value.errors) ||
    value.errors.length !== 0
  ) {
    throw new Error('workspace snapshot manifest is incomplete or malformed')
  }
  const binaryDiffArtifact = artifactRef(
    value.tracked.binaryDiffArtifact,
    blobs,
    'application/vnd.git.diff'
  )
  const nameStatusArtifact = artifactRef(
    value.tracked.nameStatusArtifact,
    blobs,
    'application/octet-stream'
  )
  if (
    binaryDiffArtifact.sha256 !== value.tracked.binaryDiffSha256 ||
    nameStatusArtifact.sha256 !== value.tracked.nameStatusSha256
  ) {
    throw new Error('tracked hashes do not match their raw artifacts')
  }
  const derivedChanges = parseNameStatus(blobs.get(nameStatusArtifact.sha256).bytes)
  if (canonicalJson(derivedChanges) !== canonicalJson(value.tracked.changes)) {
    throw new Error('tracked changes do not reproduce from raw name-status bytes')
  }
  const ignoredPathsArtifact = artifactRef(
    value.ignoredPolicy.ignoredPathsArtifact,
    blobs,
    'application/octet-stream'
  )
  const ignoredPaths = parseNulPaths(blobs.get(ignoredPathsArtifact.sha256).bytes, 'ignored path set')
  if (ignoredPaths.length !== value.ignoredPolicy.ignoredPathCount) {
    throw new Error('ignored path count does not reproduce from raw artifact')
  }
  const sourceIdentifiers = new Set()
  const policySources = value.ignoredPolicy.sources
    .map(source => {
      if (
        !source ||
        !['repository-gitignore', 'git-info-exclude', 'global-excludes-file'].includes(source.kind) ||
        typeof source.identifier !== 'string' ||
        !source.identifier ||
        sourceIdentifiers.has(source.identifier)
      ) {
        throw new Error('ignored exclusion policy source is malformed')
      }
      sourceIdentifiers.add(source.identifier)
      return {
        kind: source.kind,
        identifier: source.identifier,
        artifact: artifactRef(source.artifact, blobs, 'application/octet-stream')
      }
    })
    .sort((left, right) => compareCodeUnits(left.identifier, right.identifier))
  const policySha256 = sha256Text(
    canonicalJson({
      mode: 'git-exclude-standard-v1',
      policyId: 'control-plane-git-standard-ignored-exclusion-v1',
      contentTreatment: 'excluded-by-bound-policy',
      sources: policySources
    })
  )
  if (policySha256 !== value.ignoredPolicy.policySha256) {
    throw new Error('ignored exclusion policy hash does not reproduce from sources')
  }

  const seenPaths = new Set()
  const untracked = value.untracked
    .map(entry => {
      if (
        !entry ||
        typeof entry.path !== 'string' ||
        !entry.path ||
        seenPaths.has(entry.path) ||
        !['file', 'symlink'].includes(entry.kind) ||
        !Number.isSafeInteger(entry.mode) ||
        entry.mode < 0 ||
        !Number.isSafeInteger(entry.sizeBytes) ||
        entry.sizeBytes < 0 ||
        !SHA256_HEX.test(entry.contentSha256 || '')
      ) {
        throw new Error('workspace untracked entry is malformed')
      }
      const artifact = artifactRef(entry.artifact, blobs, 'application/octet-stream')
      if (
        artifact.sha256 !== entry.contentSha256 ||
        artifact.sizeBytes !== entry.sizeBytes
      ) {
        throw new Error(`untracked artifact does not reproduce ${entry.path}`)
      }
      seenPaths.add(entry.path)
      return {
        path: entry.path,
        kind: entry.kind,
        mode: entry.mode,
        sizeBytes: entry.sizeBytes,
        contentSha256: entry.contentSha256.toLowerCase(),
        artifact
      }
    })
    .sort((left, right) => compareCodeUnits(left.path, right.path))

  const referencedBytes = [
    binaryDiffArtifact,
    nameStatusArtifact,
    ignoredPathsArtifact,
    ...policySources.map(source => source.artifact),
    ...untracked.map(entry => entry.artifact)
  ].reduce((total, ref) => total + ref.sizeBytes, 0)
  if (referencedBytes !== value.workspaceArtifactBytes) {
    throw new Error('workspace artifact byte count does not match raw references')
  }
  const stability = value.stability
  if (
    !FULL_COMMIT.test(stability.headBefore?.toLowerCase() || '') ||
    !FULL_COMMIT.test(stability.headAfter?.toLowerCase() || '') ||
    !SHA256_HEX.test(stability.statusBeforeSha256 || '') ||
    !SHA256_HEX.test(stability.statusAfterSha256 || '') ||
    stability.headBefore.toLowerCase() !== stability.headAfter.toLowerCase() ||
    stability.headBefore.toLowerCase() !== value.headCommit.toLowerCase() ||
    stability.statusBeforeSha256 !== stability.statusAfterSha256
  ) {
    throw new Error('workspace stability evidence is malformed or records mutation')
  }
  return {
    format: 'ai-factory-workspace-snapshot-v3',
    algorithm: 'sha256',
    baseCommit: value.baseCommit.toLowerCase(),
    headCommit: value.headCommit.toLowerCase(),
    runId: value.runId,
    tracked: {
      binaryDiffSha256: binaryDiffArtifact.sha256,
      nameStatusSha256: nameStatusArtifact.sha256,
      binaryDiffArtifact,
      nameStatusArtifact,
      changes: derivedChanges
    },
    ignoredPolicy: {
      mode: 'git-exclude-standard-v1',
      policyId: 'control-plane-git-standard-ignored-exclusion-v1',
      policySha256,
      contentTreatment: 'excluded-by-bound-policy',
      sources: policySources,
      ignoredPathsArtifact,
      ignoredPathCount: ignoredPaths.length
    },
    untracked,
    workspaceArtifactBytes: referencedBytes,
    stability: {
      headBefore: stability.headBefore.toLowerCase(),
      headAfter: stability.headAfter.toLowerCase(),
      statusBeforeSha256: stability.statusBeforeSha256.toLowerCase(),
      statusAfterSha256: stability.statusAfterSha256.toLowerCase()
    },
    complete: true,
    errors: []
  }
}

function loadWorkspaceBlobs(bundle) {
  const source = bundle.workspaceArtifacts
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('workspaceArtifacts section is malformed')
  }
  const blobs = new Map()
  for (const [hash, value] of Object.entries(source)) {
    if (!SHA256_HEX.test(hash)) throw new Error(`workspace artifact key ${hash} is malformed`)
    blobs.set(hash, { bytes: decodeBlob(hash, value), mediaTypes: value.mediaTypes })
  }
  return blobs
}

function verifyWorkspaceSnapshots(bundle) {
  const versions = Array.isArray(bundle.executionVersions) ? bundle.executionVersions : []
  const blobs = loadWorkspaceBlobs(bundle)
  const referenced = new Set()
  if (['awaiting_acceptance', 'completed'].includes(bundle.task?.status)) {
    const latest = versions.at(-1)
    if (!latest?.workspaceSnapshotId || !latest?.workspaceSnapshotManifest) {
      throw new Error('accepted task has no offline-verifiable workspace snapshot')
    }
  }
  let verified = 0
  versions.forEach((version, index) => {
    if (!version?.workspaceSnapshotId && !version?.workspaceSnapshotManifest) return
    if (!version.workspaceSnapshotId || !version.workspaceSnapshotManifest) {
      throw new Error(`execution version ${index + 1} has partial workspace snapshot evidence`)
    }
    const normalized = normalizeWorkspaceManifest(version.workspaceSnapshotManifest, blobs)
    if (
      version.baseCommit !== normalized.baseCommit ||
      version.headCommit !== normalized.headCommit ||
      version.runId !== normalized.runId
    ) {
      throw new Error(`execution version ${index + 1} base/head/run binding mismatch`)
    }
    const actual = `sha256:${sha256Text(canonicalJson(normalized))}`
    if (actual !== version.workspaceSnapshotId) {
      throw new Error(`execution version ${index + 1} workspaceSnapshotId mismatch`)
    }
    const manifest = normalized
    ;[
      manifest.tracked.binaryDiffArtifact,
      manifest.tracked.nameStatusArtifact,
      manifest.ignoredPolicy.ignoredPathsArtifact,
      ...manifest.ignoredPolicy.sources.map(source => source.artifact),
      ...manifest.untracked.map(entry => entry.artifact)
    ].forEach(ref => referenced.add(ref.sha256))
    verified++
  })
  const importedEvidenceReferenced = verifyImportedEvidenceArtifacts(bundle, blobs)
  const allReferenced = new Set([...referenced, ...importedEvidenceReferenced])
  const unreferenced = [...blobs.keys()].filter(hash => !allReferenced.has(hash))
  if (unreferenced.length > 0) {
    throw new Error(`workspaceArtifacts contains unreferenced blobs: ${unreferenced.join(', ')}`)
  }
  verifyWorkspaceArtifactLedger(bundle, referenced, blobs)
  return verified
}

function verifyImportedEvidenceArtifacts(bundle, blobs) {
  const records = bundle.task?.importedEvidence
  if (records === undefined) return new Set()
  if (!Array.isArray(records)) throw new Error('task.importedEvidence is malformed')
  const referenced = new Set()
  for (const record of records) {
    const sizeBytes = Number(record?.sizeBytes)
    const hash = record?.artifactSha256
    const blob = blobs.get(hash)
    if (
      !record ||
      !BIGINT_ID.test(String(record.id)) ||
      String(record.taskId) !== String(bundle.task?.id) ||
      !SHA256_HEX.test(hash || '') ||
      referenced.has(hash) ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 0 ||
      record.trustLevel !== 'imported_untrusted' ||
      !['not_declared', 'verified'].includes(record.internalIntegrity) ||
      !blob ||
      blob.bytes.length !== sizeBytes ||
      !Array.isArray(blob.mediaTypes) ||
      !blob.mediaTypes.includes('application/json')
    ) {
      throw new Error('imported evidence artifact reference is malformed')
    }
    referenced.add(hash)
  }
  return referenced
}

function getCodeReviewTombstone(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (Object.keys(value).length !== 1) return null
  const marker = value.__aiFactoryTaskHistoryTombstone
  if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return null
  if (
    Object.keys(marker).length !== 3 ||
    marker.version !== 1 ||
    marker.kind !== 'code_review_removed' ||
    typeof marker.logicalId !== 'string'
  ) {
    return null
  }
  return marker
}

function materializeCodeReviews(records) {
  const latest = new Map()
  let legacyReviewSlot = 0
  for (const record of [...records].sort((left, right) => left.sequenceNo - right.sequenceNo)) {
    let key = record.logicalId
    if (!key) {
      legacyReviewSlot++
      key = `legacy-index:${legacyReviewSlot}`
    }
    if (getCodeReviewTombstone(record.payload)) latest.delete(key)
    else latest.set(key, record.payload)
  }
  return [...latest.values()]
}

function verifyTaskHistoryLedger(bundle) {
  const ledger = bundle.task?.historyLedger
  if (ledger === undefined) {
    throw new Error('task history ledger is required by the fixed evidence schema')
  }
  if (!ledger || !Number.isSafeInteger(ledger.storageVersion) || !Array.isArray(ledger.records)) {
    throw new Error('task history ledger is malformed')
  }
  // Fixed schema v3 is the P1 normalized-history contract. Accepting an empty legacy-v0
  // marker here would let a caller discard every immutable payload hash, rewrite the
  // materialized collections, and merely recompute the unsigned outer manifest.
  if (ledger.storageVersion !== 1) {
    throw new Error('schema v3 requires normalized task history storage version 1')
  }
  const payloads = {
    message: Array.isArray(bundle.messages) ? bundle.messages : [],
    plan_version: Array.isArray(bundle.planVersions) ? bundle.planVersions : [],
    execution_version: Array.isArray(bundle.executionVersions) ? bundle.executionVersions : [],
    code_review: Array.isArray(bundle.codeReviews) ? bundle.codeReviews : []
  }
  const recordsByKind = new Map()
  const recordIds = new Set()
  for (const record of ledger.records) {
    if (
      !record ||
      !BIGINT_ID.test(String(record.id)) ||
      recordIds.has(String(record.id)) ||
      !Object.prototype.hasOwnProperty.call(payloads, record.kind) ||
      !Number.isSafeInteger(record.sequenceNo) ||
      record.sequenceNo < 1 ||
      !Object.prototype.hasOwnProperty.call(record, 'payload') ||
      !SHA256_HEX.test(record.payloadSha256 || '') ||
      (record.logicalId !== undefined &&
        (typeof record.logicalId !== 'string' || record.logicalId.length === 0)) ||
      !['local', 'imported_untrusted'].includes(record.trustLevel)
    ) {
      throw new Error('task history ledger record is malformed')
    }
    if (
      record.artifactSha256 !== undefined &&
      (record.artifactSha256 !== record.payloadSha256 ||
        !Number.isSafeInteger(record.artifactSizeBytes) ||
        record.artifactSizeBytes < 0)
    ) {
      throw new Error('task history artifact binding is malformed')
    }
    const canonical = canonicalJson(record.payload)
    if (record.payloadSha256 !== sha256Text(canonical)) {
      throw new Error(`task history ${record.kind} payload hash mismatch`)
    }
    const marker = getCodeReviewTombstone(record.payload)
    if (marker) {
      if (
        record.kind !== 'code_review' ||
        record.logicalId === undefined ||
        marker.logicalId !== record.logicalId
      ) {
        throw new Error('task history code_review tombstone logical id mismatch')
      }
    } else if (
      record.logicalId !== undefined &&
      String(record.payload?.id) !== record.logicalId
    ) {
      throw new Error(`task history ${record.kind} logical id mismatch`)
    }
    if (
      record.artifactSha256 !== undefined &&
      record.artifactSizeBytes !== Buffer.byteLength(canonical, 'utf8')
    ) {
      throw new Error(`task history ${record.kind} artifact size mismatch`)
    }
    recordIds.add(String(record.id))
    const rows = recordsByKind.get(record.kind) || []
    rows.push(record)
    recordsByKind.set(record.kind, rows)
  }
  let verified = 0
  for (const kind of Object.keys(payloads)) {
    const records = (recordsByKind.get(kind) || []).sort((left, right) => left.sequenceNo - right.sequenceNo)
    records.forEach((record, index) => {
      if (record.sequenceNo !== index + 1) throw new Error(`task history ${kind} sequence gap`)
      verified++
    })
  }
  const materialized = {
    message: (recordsByKind.get('message') || [])
      .sort((left, right) => left.sequenceNo - right.sequenceNo)
      .map(record => record.payload),
    plan_version: (recordsByKind.get('plan_version') || [])
      .sort((left, right) => left.sequenceNo - right.sequenceNo)
      .map(record => record.payload),
    execution_version: (recordsByKind.get('execution_version') || [])
      .sort((left, right) => left.sequenceNo - right.sequenceNo)
      .map(record => record.payload),
    code_review: materializeCodeReviews(recordsByKind.get('code_review') || [])
  }
  for (const [kind, values] of Object.entries(payloads)) {
    if (materialized[kind].length !== values.length) {
      throw new Error(`task history ${kind} count mismatch`)
    }
    if (canonicalJson(materialized[kind]) !== canonicalJson(values)) {
      throw new Error(`task history ${kind} payload hash mismatch`)
    }
  }
  return verified
}

function verifyWorkspaceArtifactLedger(bundle, referenced, blobs) {
  if (!Array.isArray(bundle.workspaceArtifactLedger)) {
    throw new Error('workspaceArtifactLedger section is malformed')
  }
  const ledger = new Map()
  for (const row of bundle.workspaceArtifactLedger) {
    const sizeBytes = Number(row?.size_bytes)
    if (
      !row ||
      String(row.task_id) !== String(bundle.task?.id) ||
      !SHA256_HEX.test(row.sha256 || '') ||
      ledger.has(row.sha256) ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 0 ||
      (row.first_run_id !== null && row.first_run_id !== undefined && !BIGINT_ID.test(String(row.first_run_id)))
    ) {
      throw new Error('workspace artifact ledger row is malformed')
    }
    ledger.set(row.sha256, sizeBytes)
  }
  for (const hash of referenced) {
    if (ledger.get(hash) !== blobs.get(hash)?.bytes.length) {
      throw new Error(`workspace artifact ${hash} is not bound to the task budget ledger`)
    }
  }
  if (referenced.size > 0) {
    const charged = Number(bundle.resourceBudget?.usage?.artifactBytes)
    const ledgerBytes = [...ledger.values()].reduce((total, value) => total + value, 0)
    if (!Number.isFinite(charged) || charged < ledgerBytes) {
      throw new Error('resource budget does not cover the workspace artifact ledger')
    }
  }
}

function verifyAttestation(bundle) {
  const attestation = bundle.exportMetadata?.attestation
  if (
    bundle.exportMetadata?.schemaVersion !== '3.0' ||
    typeof bundle.exportMetadata?.exportedAt !== 'string' ||
    attestation?.status !== 'unsigned' ||
    attestation?.authenticity !== 'not_authenticated' ||
    attestation?.integrityClaim !== 'internal_self_consistency_only' ||
    typeof attestation?.warning !== 'string'
  ) {
    throw new Error('export metadata does not accurately declare unsigned provenance')
  }
  return attestation.warning
}

function verificationResultCore(result) {
  return {
    name: result.name,
    command: result.command ?? null,
    passed: result.passed,
    required: result.required,
    outputSha256: result.outputSha256 ?? sha256Text(result.output),
    failureKind: result.failureKind ?? null,
    profileSha256: result.profileSha256 ?? null,
    profileVersion: result.profileVersion ?? null,
    commandSha256: result.commandSha256 ?? null,
    baseCommit: result.baseCommit ?? null,
    workspaceSnapshotId: result.workspaceSnapshotId ?? null,
    executionVersion: result.executionVersion ?? null,
    waived: result.waived === true
  }
}

function exactBaselineBinding(result) {
  const baseline = result.baseline
  return Boolean(
    baseline &&
      baseline.profileSha256 === result.profileSha256 &&
      baseline.profileVersion === result.profileVersion &&
      baseline.commandSha256 === result.commandSha256 &&
      baseline.baseCommit === result.baseCommit &&
      /^sha256:[a-f0-9]{64}$/.test(baseline.workspaceSnapshotId || '') &&
      SHA256_HEX.test(baseline.outputSha256 || '') &&
      SHA256_HEX.test(baseline.resultSha256 || '')
  )
}

function classifyVerification(result) {
  if (result.waived) return 'waived'
  if (result.passed) return 'passed'
  if (result.failureKind === 'aborted') return 'interactive_blocked'
  if ([
    'total_timeout', 'no_progress_timeout', 'output_limit', 'resource_blocked',
    'invalid_command', 'profile_error', 'coverage_missing', 'workspace_mutation'
  ].includes(result.failureKind)) return 'environment_blocked'
  return exactBaselineBinding(result) &&
    result.baseline.passed === false &&
    result.baseline.failureKind === result.failureKind &&
    result.baseline.outputSha256 === result.outputSha256
    ? 'historical_failure'
    : 'new_failure'
}

function verificationComparisonCore(result) {
  return {
    classification: result.classification,
    profileSha256: result.profileSha256,
    profileVersion: result.profileVersion,
    commandSha256: result.commandSha256,
    baseCommit: result.baseCommit,
    workspaceSnapshotId: result.workspaceSnapshotId,
    executionVersion: result.executionVersion,
    outputSha256: result.outputSha256,
    resultSha256: result.resultSha256,
    failureKind: result.failureKind ?? null,
    baseline: result.baseline ?? null
  }
}

function verifyVerificationEvidence(bundle) {
  if (!Array.isArray(bundle.verificationBaselines)) {
    throw new Error('verificationBaselines section is malformed')
  }
  const baselineEvidence = new Set()
  for (const baseline of bundle.verificationBaselines) {
    const core = {
      taskId: baseline.taskId,
      runId: baseline.runId,
      projectPath: baseline.projectPath,
      baseCommit: baseline.baseCommit,
      workspaceSnapshotId: baseline.workspaceSnapshotId,
      profile: baseline.profile,
      results: baseline.results
    }
    if (baseline.evidenceSha256 !== sha256Text(canonicalJson(core))) {
      throw new Error(`verification baseline ${baseline.taskId}/${baseline.runId} hash mismatch`)
    }
    for (const result of baseline.results || []) {
      if (result.outputSha256 !== sha256Text(result.output || '')) {
        throw new Error('verification baseline output hash mismatch')
      }
      if (result.resultSha256 !== sha256Text(canonicalJson(verificationResultCore(result)))) {
        throw new Error('verification baseline result hash mismatch')
      }
      baselineEvidence.add(canonicalJson({
        profileSha256: result.profileSha256,
        profileVersion: result.profileVersion,
        commandSha256: result.commandSha256,
        baseCommit: result.baseCommit,
        workspaceSnapshotId: result.workspaceSnapshotId,
        passed: result.passed,
        failureKind: result.failureKind,
        outputSha256: result.outputSha256,
        resultSha256: result.resultSha256
      }))
    }
  }
  let verified = 0
  for (const version of bundle.executionVersions || []) {
    for (const result of version.verificationResults || []) {
      if (!result.comparisonSha256) continue
      if (
        !SHA256_HEX.test(result.profileSha256 || '') ||
        typeof result.profileVersion !== 'string' ||
        !result.profileVersion ||
        !SHA256_HEX.test(result.commandSha256 || '') ||
        !FULL_COMMIT.test(result.baseCommit || '') ||
        !/^sha256:[a-f0-9]{64}$/.test(result.workspaceSnapshotId || '') ||
        !Number.isSafeInteger(result.executionVersion) ||
        result.executionVersion < 1
      ) throw new Error('verification result binding is malformed')
      if (result.outputSha256 !== sha256Text(result.output || '')) {
        throw new Error('verification result output hash mismatch')
      }
      if (result.resultSha256 !== sha256Text(canonicalJson(verificationResultCore(result)))) {
        throw new Error('verification result hash mismatch')
      }
      if (result.classification !== classifyVerification(result)) {
        throw new Error('verification baseline classification cannot be recomputed')
      }
      if (
        result.classification === 'historical_failure' &&
        !baselineEvidence.has(canonicalJson(result.baseline))
      ) {
        throw new Error('historical verification result does not reference an exported baseline result')
      }
      if (
        result.comparisonSha256 !==
        sha256Text(canonicalJson(verificationComparisonCore(result)))
      ) {
        throw new Error('verification comparison hash mismatch')
      }
      verified++
    }
  }
  return verified
}

const file = process.argv[2]
if (!file) {
  fail('usage: npm run verify:evidence -- <task-export.json>')
} else {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const bundle = parsed?.success === true && parsed?.data ? parsed.data : parsed
    const manifest = bundle?.evidenceManifest
    if (manifest?.format !== 'ai-factory-evidence-v2' || manifest?.algorithm !== 'sha256') {
      throw new Error('unsupported or missing evidence manifest')
    }
    const names = Object.keys(manifest.sectionHashes || {}).sort(compareCodeUnits)
    const expectedNames = [...SECTION_NAMES].sort(compareCodeUnits)
    if (canonicalJson(names) !== canonicalJson(expectedNames)) {
      throw new Error(`evidence sections must be exactly: ${SECTION_NAMES.join(', ')}`)
    }
    const actualSectionHashes = Object.fromEntries(
      names.map(name => [name, sha256Text(canonicalJson(bundle[name]))])
    )
    const mismatches = names.filter(name => actualSectionHashes[name] !== manifest.sectionHashes[name])
    if (mismatches.length > 0) throw new Error(`section hash mismatch: ${mismatches.join(', ')}`)
    const rootHash = sha256Text(canonicalJson(actualSectionHashes))
    if (rootHash !== manifest.rootHash) throw new Error('root hash mismatch')
    const warning = verifyAttestation(bundle)
    const verifiedSnapshots = verifyWorkspaceSnapshots(bundle)
    const verifiedHistoryRecords = verifyTaskHistoryLedger(bundle)
    const verifiedVerificationResults = verifyVerificationEvidence(bundle)
    process.stdout.write(
      `Evidence internally consistent: sha256:${rootHash}; workspace snapshots: ${verifiedSnapshots}; task history records: ${verifiedHistoryRecords}; verification comparisons: ${verifiedVerificationResults}\n` +
      `Provenance: UNSIGNED / NOT AUTHENTICATED. ${warning}\n`
    )
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
}
