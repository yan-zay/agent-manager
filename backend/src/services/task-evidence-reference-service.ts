import type { DbClient } from '../db.js'
import { query, withTransaction } from '../db.js'
import type { ExecutionVersion } from '../types/session.js'
import type {
  TaskEvidenceReference,
  TaskEvidenceReferenceState
} from '../types/evidence-reference.js'
import { isCanonicalPositiveBigIntId } from '../utils/positive-bigint-id.js'
import {
  buildAuditEventHash,
  canonicalJson,
  sha256,
  appendTaskAuditEventWithClient
} from './task-audit-service.js'
import { readWorkspaceArtifact } from './workspace-artifact-store.js'
import {
  canonicalWorkspaceSnapshotManifest,
  computeWorkspaceSnapshotId,
  getWorkspaceSnapshotManifestError,
  type WorkspaceArtifactRef,
  type WorkspaceSnapshotManifest
} from './workspace-snapshot-service.js'

export const MAX_TASK_EVIDENCE_REFERENCES = 100
export const TASK_EVIDENCE_REFERENCE_POLICY = 'local-accepted-evidence-v1' as const

const SHA256_HEX = /^[a-f0-9]{64}$/
const SNAPSHOT_ID = /^sha256:([a-f0-9]{64})$/

export class TaskEvidenceReferenceConflictError extends Error {
  readonly statusCode = 409

  constructor(message: string) {
    super(message)
    this.name = 'TaskEvidenceReferenceConflictError'
  }
}

export class TaskEvidenceReferenceDriftError extends TaskEvidenceReferenceConflictError {
  constructor(message: string) {
    super(message)
    this.name = 'TaskEvidenceReferenceDriftError'
  }
}

interface AcceptancePayload {
  actorLabel: string
  evidenceRootSha256: string
  executionVersion: number
  workspaceSnapshotId: string
  guidanceId: string | null
  reviewers: string[]
  verificationProfileSha256: string
  verificationProfileVersion: string
}

interface AcceptanceEventRow {
  id: string | number
  task_id: string | number
  run_id: string | number | null
  event_type: string
  actor_type: string
  request_id: string
  payload: unknown
  payload_sha256: string
  previous_event_sha256: string | null
  event_sha256: string
}

interface ExecutionHistoryRow {
  id: string | number
  inline_payload: unknown | null
  artifact_sha256: string | null
  payload_sha256: string
  trust_level: string
  artifact_size_bytes: string | number | null
  artifact_media_type: string | null
}

interface ReferenceRow {
  id: string | number
  task_id: string | number
  upstream_task_id: string | number
  upstream_run_id: string | number
  upstream_execution_version: string | number
  execution_history_record_id: string | number
  execution_artifact_sha256: string | null
  workspace_snapshot_id: string
  evidence_root_sha256: string
  acceptance_audit_event_id: string | number
  acceptance_event_sha256: string
  execution_payload_sha256: string
  workspace_manifest_sha256: string
  workspace_artifact_count: string | number
  binding_sha256: string
  trust_source: string
  attestation: string
  usage_scope: string
  created_by: string
  request_id: string
  created_at: Date | string
}

interface DerivedEvidence {
  upstreamRunId: string
  upstreamExecutionVersion: number
  executionHistoryRecordId: string
  executionArtifactSha256?: string
  workspaceSnapshotId: string
  evidenceRootSha256: string
  acceptanceAuditEventId: string
  acceptanceEventSha256: string
  executionPayloadSha256: string
  workspaceManifestSha256: string
  workspaceArtifactCount: number
}

export interface EvidenceReferenceBindingInput extends DerivedEvidence {
  taskId: string
  upstreamTaskId: string
  createdBy: string
  requestId: string
}

export interface ReplaceTaskEvidenceReferencesInput {
  taskId: string
  upstreamTaskIds: string[]
  actorLabel: string
  requestId: string
}

export interface TaskEvidenceReferenceAdmissionProjection {
  validationPolicy: typeof TASK_EVIDENCE_REFERENCE_POLICY
  usageScope: 'context_only'
  referenceCount: number
  references: Array<{
    upstreamTaskId: string
    bindingSha256: string
    evidenceRootSha256: string
    workspaceSnapshotId: string
  }>
  inheritedAuthorities: TaskEvidenceReferenceState['inheritedAuthorities']
}

function compareBigIntIds(left: string, right: string): number {
  const leftId = BigInt(left)
  const rightId = BigInt(right)
  return leftId < rightId ? -1 : leftId > rightId ? 1 : 0
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function isBigIntId(value: string): boolean {
  return isCanonicalPositiveBigIntId(value)
}

function parseJson(value: unknown, label: string): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch (error: unknown) {
    throw new TaskEvidenceReferenceDriftError(`${label} is not valid JSON: ${
      error instanceof Error ? error.message : String(error)
    }`)
  }
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  const parsed = parseJson(value, label)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TaskEvidenceReferenceDriftError(`${label} is not an object`)
  }
  return parsed as Record<string, unknown>
}

function parseAcceptancePayload(value: unknown): AcceptancePayload {
  const payload = asObject(value, 'human acceptance payload')
  const reviewers = payload.reviewers
  if (
    typeof payload.actorLabel !== 'string' ||
    !payload.actorLabel ||
    typeof payload.evidenceRootSha256 !== 'string' ||
    !SHA256_HEX.test(payload.evidenceRootSha256) ||
    !Number.isSafeInteger(payload.executionVersion) ||
    Number(payload.executionVersion) < 1 ||
    typeof payload.workspaceSnapshotId !== 'string' ||
    !SNAPSHOT_ID.test(payload.workspaceSnapshotId) ||
    !Array.isArray(reviewers) ||
    reviewers.some(reviewer => typeof reviewer !== 'string' || !reviewer) ||
    typeof payload.verificationProfileSha256 !== 'string' ||
    !SHA256_HEX.test(payload.verificationProfileSha256) ||
    typeof payload.verificationProfileVersion !== 'string' ||
    !payload.verificationProfileVersion ||
    !(
      payload.guidanceId === null ||
      (typeof payload.guidanceId === 'string' && payload.guidanceId.length > 0)
    )
  ) {
    throw new TaskEvidenceReferenceDriftError('human acceptance payload shape is invalid')
  }
  return {
    actorLabel: payload.actorLabel,
    evidenceRootSha256: payload.evidenceRootSha256,
    executionVersion: Number(payload.executionVersion),
    workspaceSnapshotId: payload.workspaceSnapshotId,
    guidanceId: payload.guidanceId as string | null,
    reviewers: reviewers as string[],
    verificationProfileSha256: payload.verificationProfileSha256,
    verificationProfileVersion: payload.verificationProfileVersion
  }
}

/** Reproduce the root committed by SessionManager.acceptTask without accepting provider claims. */
export function computeHumanAcceptanceEvidenceRoot(
  input: Pick<AcceptancePayload,
    | 'executionVersion'
    | 'workspaceSnapshotId'
    | 'guidanceId'
    | 'reviewers'
    | 'verificationProfileSha256'
    | 'verificationProfileVersion'> & {
    runId: string
    verification: unknown[]
  }
): string {
  return sha256(
    JSON.stringify({
      runId: input.runId,
      executionVersion: input.executionVersion,
      workspaceSnapshotId: input.workspaceSnapshotId,
      guidanceId: input.guidanceId || null,
      reviewers: input.reviewers,
      verificationProfile: {
        profileSha256: input.verificationProfileSha256,
        version: input.verificationProfileVersion
      },
      verification: input.verification
    })
  )
}

/** The immutable binding explicitly records that no downstream authority is inherited. */
export function buildTaskEvidenceReferenceBinding(input: EvidenceReferenceBindingInput): string {
  return sha256(
    canonicalJson({
      format: 'ai-factory-task-evidence-reference-v1',
      taskId: input.taskId,
      upstreamTaskId: input.upstreamTaskId,
      upstreamRunId: input.upstreamRunId,
      upstreamExecutionVersion: input.upstreamExecutionVersion,
      executionHistoryRecordId: input.executionHistoryRecordId,
      executionArtifactSha256: input.executionArtifactSha256 || null,
      workspaceSnapshotId: input.workspaceSnapshotId,
      evidenceRootSha256: input.evidenceRootSha256,
      acceptanceAuditEventId: input.acceptanceAuditEventId,
      acceptanceEventSha256: input.acceptanceEventSha256,
      executionPayloadSha256: input.executionPayloadSha256,
      workspaceManifestSha256: input.workspaceManifestSha256,
      workspaceArtifactCount: input.workspaceArtifactCount,
      trustSource: 'local_control',
      attestation: 'unsigned_internal',
      usageScope: 'context_only',
      createdBy: input.createdBy,
      requestId: input.requestId,
      inheritedAuthorities: {
        executionAuthorization: false,
        verificationWaiver: false,
        reviewerApproval: false,
        humanAcceptance: false
      }
    })
  )
}

function workspaceReferences(manifest: WorkspaceSnapshotManifest): WorkspaceArtifactRef[] {
  return [
    manifest.tracked.binaryDiffArtifact,
    manifest.tracked.nameStatusArtifact,
    manifest.ignoredPolicy.ignoredPathsArtifact,
    ...manifest.ignoredPolicy.sources.map(source => source.artifact),
    ...manifest.untracked.flatMap(entry => (entry.artifact ? [entry.artifact] : []))
  ]
}

async function decodeLocalExecutionVersion(
  client: DbClient,
  taskId: string,
  version: number
): Promise<{
  historyRecordId: string
  artifactSha256?: string
  payloadSha256: string
  execution: ExecutionVersion
}> {
  const row = await client.queryOne<ExecutionHistoryRow>(
    `SELECT history.id, history.inline_payload, history.artifact_sha256,
            history.payload_sha256, history.trust_level,
            artifact.size_bytes AS artifact_size_bytes,
            artifact.media_type AS artifact_media_type
       FROM task_history_records history
       LEFT JOIN content_artifacts artifact ON artifact.sha256 = history.artifact_sha256
      WHERE history.task_id = ? AND history.record_kind = 'execution_version'
        AND history.sequence_no = ?
      FOR SHARE`,
    [taskId, version]
  )
  if (!row) {
    throw new TaskEvidenceReferenceDriftError(
      `upstream execution version ${version} has no normalized history record`
    )
  }
  if (row.trust_level !== 'local') {
    throw new TaskEvidenceReferenceConflictError(
      'imported_untrusted execution evidence cannot become a trusted reference'
    )
  }

  let json: string
  if (row.artifact_sha256) {
    if (
      !SHA256_HEX.test(row.artifact_sha256) ||
      row.artifact_size_bytes === null ||
      row.artifact_media_type !== 'application/json'
    ) {
      throw new TaskEvidenceReferenceDriftError('execution history CAS metadata is invalid')
    }
    const bytes = await readWorkspaceArtifact(row.artifact_sha256)
    if (bytes.length !== Number(row.artifact_size_bytes)) {
      throw new TaskEvidenceReferenceDriftError('execution history CAS size has drifted')
    }
    json = bytes.toString('utf8')
    if (sha256(json) !== row.artifact_sha256) {
      throw new TaskEvidenceReferenceDriftError('execution history CAS address has drifted')
    }
  } else if (row.inline_payload !== null) {
    json = canonicalJson(parseJson(row.inline_payload, 'execution history payload'))
  } else {
    throw new TaskEvidenceReferenceDriftError('execution history payload is missing')
  }
  if (sha256(json) !== row.payload_sha256) {
    throw new TaskEvidenceReferenceDriftError('execution history payload hash has drifted')
  }
  const execution = asObject(JSON.parse(json) as unknown, 'execution version') as unknown as ExecutionVersion
  if (
    execution.version !== version ||
    execution.author !== 'A' ||
    typeof execution.runId !== 'string' ||
    !isBigIntId(execution.runId)
  ) {
    throw new TaskEvidenceReferenceDriftError('execution history identity is inconsistent')
  }
  return {
    historyRecordId: String(row.id),
    ...(row.artifact_sha256 ? { artifactSha256: row.artifact_sha256 } : {}),
    payloadSha256: row.payload_sha256,
    execution
  }
}

async function verifyWorkspaceCasWithClient(
  client: DbClient,
  taskId: string,
  manifest: WorkspaceSnapshotManifest
): Promise<number> {
  const unique = new Map<string, number>()
  for (const ref of workspaceReferences(manifest)) {
    const existing = unique.get(ref.sha256)
    if (existing !== undefined && existing !== ref.sizeBytes) {
      throw new TaskEvidenceReferenceDriftError(
        `workspace artifact ${ref.sha256} has conflicting manifest sizes`
      )
    }
    unique.set(ref.sha256, ref.sizeBytes)
  }
  if (unique.size < 1) {
    throw new TaskEvidenceReferenceDriftError('workspace manifest has no CAS references')
  }
  const placeholders = [...unique].map(() => '?').join(', ')
  const ledger = await client.query<{ sha256: string; size_bytes: string | number }>(
    `SELECT sha256, size_bytes FROM task_workspace_artifacts
      WHERE task_id = ? AND sha256 IN (${placeholders})
      ORDER BY sha256 ASC FOR SHARE`,
    [taskId, ...[...unique.keys()].sort(compareCodeUnits)]
  )
  if (
    ledger.length !== unique.size ||
    ledger.some(row => Number(row.size_bytes) !== unique.get(row.sha256))
  ) {
    throw new TaskEvidenceReferenceDriftError(
      'workspace manifest is not fully bound to the upstream local CAS ledger'
    )
  }
  for (const [artifactSha256, expectedSize] of [...unique.entries()].sort(([left], [right]) =>
    compareCodeUnits(left, right)
  )) {
    const bytes = await readWorkspaceArtifact(artifactSha256)
    if (bytes.length !== expectedSize) {
      throw new TaskEvidenceReferenceDriftError(
        `workspace artifact ${artifactSha256} size has drifted`
      )
    }
  }
  return unique.size
}

async function deriveAcceptedEvidenceWithClient(
  client: DbClient,
  upstreamTaskId: string
): Promise<DerivedEvidence> {
  const upstream = await client.queryOne<{
    status: string
    history_storage_version: string | number
  }>('SELECT status, history_storage_version FROM tasks WHERE id = ? FOR SHARE', [upstreamTaskId])
  if (!upstream) throw new TaskEvidenceReferenceConflictError(`Upstream task ${upstreamTaskId} not found`)
  if (upstream.status !== 'completed') {
    throw new TaskEvidenceReferenceConflictError(
      `Upstream task ${upstreamTaskId} is ${upstream.status}; completed is required`
    )
  }
  if (Number(upstream.history_storage_version) !== 1) {
    throw new TaskEvidenceReferenceConflictError(
      'Only normalized local execution history can become a trusted reference'
    )
  }

  const event = await client.queryOne<AcceptanceEventRow>(
    `SELECT id, task_id, run_id, event_type, actor_type, request_id, payload,
            payload_sha256, previous_event_sha256, event_sha256
       FROM task_audit_events
      WHERE task_id = ? AND event_type = 'task.human_accepted'
      ORDER BY id DESC LIMIT 1 FOR SHARE`,
    [upstreamTaskId]
  )
  if (!event || event.actor_type !== 'human' || event.run_id === null) {
    throw new TaskEvidenceReferenceConflictError(
      'Upstream task lacks a local human acceptance audit event'
    )
  }
  const payload = parseAcceptancePayload(event.payload)
  const payloadJson = canonicalJson(parseJson(event.payload, 'human acceptance payload'))
  if (sha256(payloadJson) !== event.payload_sha256) {
    throw new TaskEvidenceReferenceDriftError('human acceptance payload hash has drifted')
  }
  const expectedEventSha256 = buildAuditEventHash(
    upstreamTaskId,
    event.event_type,
    event.request_id,
    event.payload_sha256,
    event.previous_event_sha256 || undefined
  )
  if (event.event_sha256 !== expectedEventSha256) {
    throw new TaskEvidenceReferenceDriftError('human acceptance audit hash has drifted')
  }
  const runId = String(event.run_id)
  const run = await client.queryOne<{
    id: string | number
    task_id: string | number
    run_type: string
    status: string
  }>('SELECT id, task_id, run_type, status FROM task_runs WHERE id = ? FOR SHARE', [runId])
  if (
    !run ||
    String(run.task_id) !== upstreamTaskId ||
    run.run_type !== 'execute' ||
    run.status !== 'completed'
  ) {
    throw new TaskEvidenceReferenceDriftError(
      'human acceptance is not bound to a completed upstream execute run'
    )
  }

  const history = await decodeLocalExecutionVersion(
    client,
    upstreamTaskId,
    payload.executionVersion
  )
  const execution = history.execution
  if (
    execution.runId !== runId ||
    execution.workspaceSnapshotId !== payload.workspaceSnapshotId ||
    !execution.workspaceSnapshotManifest
  ) {
    throw new TaskEvidenceReferenceDriftError(
      'accepted execution, run and workspace snapshot identities have drifted'
    )
  }
  const manifest = execution.workspaceSnapshotManifest
  const manifestError = getWorkspaceSnapshotManifestError(manifest)
  const computedSnapshotId = computeWorkspaceSnapshotId(manifest)
  if (
    manifestError ||
    !manifest.complete ||
    !computedSnapshotId ||
    computedSnapshotId !== payload.workspaceSnapshotId ||
    manifest.runId !== runId ||
    execution.baseCommit !== manifest.baseCommit ||
    execution.headCommit !== manifest.headCommit
  ) {
    throw new TaskEvidenceReferenceDriftError(
      `workspace snapshot manifest has drifted: ${manifestError || 'identity mismatch'}`
    )
  }
  const verification = Array.isArray(execution.verificationResults)
    ? execution.verificationResults
    : []
  const recomputedEvidenceRoot = computeHumanAcceptanceEvidenceRoot({
    runId,
    executionVersion: payload.executionVersion,
    workspaceSnapshotId: payload.workspaceSnapshotId,
    guidanceId: payload.guidanceId,
    reviewers: payload.reviewers,
    verificationProfileSha256: payload.verificationProfileSha256,
    verificationProfileVersion: payload.verificationProfileVersion,
    verification
  })
  if (recomputedEvidenceRoot !== payload.evidenceRootSha256) {
    throw new TaskEvidenceReferenceDriftError('human acceptance evidence root has drifted')
  }
  const workspaceArtifactCount = await verifyWorkspaceCasWithClient(
    client,
    upstreamTaskId,
    manifest
  )
  const workspaceManifestSha256 = sha256(
    canonicalJson(canonicalWorkspaceSnapshotManifest(manifest))
  )
  if (`sha256:${workspaceManifestSha256}` !== payload.workspaceSnapshotId) {
    throw new TaskEvidenceReferenceDriftError('workspace manifest hash no longer matches snapshot ID')
  }
  return {
    upstreamRunId: runId,
    upstreamExecutionVersion: payload.executionVersion,
    executionHistoryRecordId: history.historyRecordId,
    ...(history.artifactSha256 ? { executionArtifactSha256: history.artifactSha256 } : {}),
    workspaceSnapshotId: payload.workspaceSnapshotId,
    evidenceRootSha256: payload.evidenceRootSha256,
    acceptanceAuditEventId: String(event.id),
    acceptanceEventSha256: event.event_sha256,
    executionPayloadSha256: history.payloadSha256,
    workspaceManifestSha256,
    workspaceArtifactCount
  }
}

function toReference(row: ReferenceRow): TaskEvidenceReference {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    upstreamTaskId: String(row.upstream_task_id),
    upstreamRunId: String(row.upstream_run_id),
    upstreamExecutionVersion: Number(row.upstream_execution_version),
    executionHistoryRecordId: String(row.execution_history_record_id),
    ...(row.execution_artifact_sha256
      ? { executionArtifactSha256: row.execution_artifact_sha256 }
      : {}),
    workspaceSnapshotId: row.workspace_snapshot_id,
    evidenceRootSha256: row.evidence_root_sha256,
    acceptanceAuditEventId: String(row.acceptance_audit_event_id),
    acceptanceEventSha256: row.acceptance_event_sha256,
    executionPayloadSha256: row.execution_payload_sha256,
    workspaceManifestSha256: row.workspace_manifest_sha256,
    workspaceArtifactCount: Number(row.workspace_artifact_count),
    bindingSha256: row.binding_sha256,
    trustSource: 'local_control',
    attestation: 'unsigned_internal',
    usageScope: 'context_only',
    createdBy: row.created_by,
    requestId: row.request_id,
    createdAt: new Date(row.created_at)
  }
}

function evidenceState(taskId: string, references: TaskEvidenceReference[]): TaskEvidenceReferenceState {
  return {
    taskId,
    references,
    referenceCount: references.length,
    validated: true,
    validationPolicy: TASK_EVIDENCE_REFERENCE_POLICY,
    usageScope: 'context_only',
    inheritedAuthorities: {
      executionAuthorization: false,
      verificationWaiver: false,
      reviewerApproval: false,
      humanAcceptance: false
    }
  }
}

/** Minimal immutable context copied into every run admission snapshot. */
export function getTaskEvidenceReferenceAdmissionProjection(
  state: TaskEvidenceReferenceState
): TaskEvidenceReferenceAdmissionProjection {
  return {
    validationPolicy: state.validationPolicy,
    usageScope: state.usageScope,
    referenceCount: state.referenceCount,
    references: state.references.map(reference => ({
      upstreamTaskId: reference.upstreamTaskId,
      bindingSha256: reference.bindingSha256,
      evidenceRootSha256: reference.evidenceRootSha256,
      workspaceSnapshotId: reference.workspaceSnapshotId
    })),
    inheritedAuthorities: { ...state.inheritedAuthorities }
  }
}

async function loadReferenceRowsWithClient(
  client: DbClient,
  taskId: string
): Promise<ReferenceRow[]> {
  return client.query<ReferenceRow>(
    `SELECT id, task_id, upstream_task_id, upstream_run_id, upstream_execution_version,
            execution_history_record_id, execution_artifact_sha256, workspace_snapshot_id,
            evidence_root_sha256, acceptance_audit_event_id, acceptance_event_sha256,
            execution_payload_sha256, workspace_manifest_sha256, workspace_artifact_count,
            binding_sha256, trust_source, attestation, usage_scope, created_by, request_id, created_at
       FROM task_evidence_references WHERE task_id = ? ORDER BY upstream_task_id ASC`,
    [taskId]
  )
}

function assertStoredReferenceMatches(row: ReferenceRow, derived: DerivedEvidence): void {
  const taskId = String(row.task_id)
  const upstreamTaskId = String(row.upstream_task_id)
  const expectedBinding = buildTaskEvidenceReferenceBinding({
    taskId,
    upstreamTaskId,
    ...derived,
    createdBy: row.created_by,
    requestId: row.request_id
  })
  const mismatched =
    String(row.upstream_run_id) !== derived.upstreamRunId ||
    Number(row.upstream_execution_version) !== derived.upstreamExecutionVersion ||
    String(row.execution_history_record_id) !== derived.executionHistoryRecordId ||
    (row.execution_artifact_sha256 || undefined) !== derived.executionArtifactSha256 ||
    row.workspace_snapshot_id !== derived.workspaceSnapshotId ||
    row.evidence_root_sha256 !== derived.evidenceRootSha256 ||
    String(row.acceptance_audit_event_id) !== derived.acceptanceAuditEventId ||
    row.acceptance_event_sha256 !== derived.acceptanceEventSha256 ||
    row.execution_payload_sha256 !== derived.executionPayloadSha256 ||
    row.workspace_manifest_sha256 !== derived.workspaceManifestSha256 ||
    Number(row.workspace_artifact_count) !== derived.workspaceArtifactCount ||
    row.binding_sha256 !== expectedBinding ||
    row.trust_source !== 'local_control' ||
    row.attestation !== 'unsigned_internal' ||
    row.usage_scope !== 'context_only'
  if (mismatched) {
    throw new TaskEvidenceReferenceDriftError(
      `Evidence reference ${row.id} no longer matches its accepted upstream evidence`
    )
  }
}

/** Revalidate every immutable pointer and every referenced CAS object; any drift blocks admission. */
export async function assertTaskEvidenceReferencesValidWithClient(
  client: DbClient,
  taskId: string
): Promise<TaskEvidenceReferenceState> {
  if (!isBigIntId(taskId)) {
    throw new TaskEvidenceReferenceConflictError(
      'Evidence reference task ID must be a canonical positive BIGINT string'
    )
  }
  const task = await client.queryOne<{ id: string | number }>(
    'SELECT id FROM tasks WHERE id = ? FOR SHARE',
    [taskId]
  )
  if (!task) throw new TaskEvidenceReferenceConflictError(`Task ${taskId} not found`)
  const rows = await loadReferenceRowsWithClient(client, taskId)
  for (const row of rows) {
    const dependency = await client.queryOne<{ status: string }>(
      `SELECT upstream.status
         FROM task_dependencies edge
         INNER JOIN tasks upstream ON upstream.id = edge.depends_on_task_id
        WHERE edge.task_id = ? AND edge.depends_on_task_id = ?
        FOR SHARE`,
      [taskId, String(row.upstream_task_id)]
    )
    if (!dependency || dependency.status !== 'completed') {
      throw new TaskEvidenceReferenceDriftError(
        `Evidence reference ${row.id} is no longer backed by a completed declared dependency`
      )
    }
    const derived = await deriveAcceptedEvidenceWithClient(client, String(row.upstream_task_id))
    assertStoredReferenceMatches(row, derived)
  }
  return evidenceState(taskId, rows.map(toReference))
}

export async function listTaskEvidenceReferences(
  taskId: string
): Promise<TaskEvidenceReferenceState> {
  return withTransaction(client => assertTaskEvidenceReferencesValidWithClient(client, taskId))
}

/**
 * Replace the selected contextual inputs in one transaction. This low-level form exists so task
 * creation and integration fault tests can share the same atomic boundary.
 */
export async function replaceTaskEvidenceReferencesWithClient(
  client: DbClient,
  input: ReplaceTaskEvidenceReferencesInput
): Promise<TaskEvidenceReferenceState> {
  if (!isBigIntId(input.taskId) || input.upstreamTaskIds.some(taskId => !isBigIntId(taskId))) {
    throw new TaskEvidenceReferenceConflictError('Evidence reference task ID is invalid')
  }
  if (!input.actorLabel || input.actorLabel.length > 128) {
    throw new TaskEvidenceReferenceConflictError('Evidence reference actor label is invalid')
  }
  if (!input.requestId || input.requestId.length > 128) {
    throw new TaskEvidenceReferenceConflictError('Evidence reference request ID is invalid')
  }
  const upstreamTaskIds = [...new Set(input.upstreamTaskIds)].sort(compareBigIntIds)
  if (upstreamTaskIds.length > MAX_TASK_EVIDENCE_REFERENCES) {
    throw new TaskEvidenceReferenceConflictError(
      `A task may reference at most ${MAX_TASK_EVIDENCE_REFERENCES} upstream evidence sets`
    )
  }
  if (upstreamTaskIds.includes(input.taskId)) {
    throw new TaskEvidenceReferenceConflictError('A task cannot reference its own evidence')
  }

  const task = await client.queryOne<{ status: string }>(
    'SELECT status FROM tasks WHERE id = ? FOR UPDATE',
    [input.taskId]
  )
  if (!task) throw new TaskEvidenceReferenceConflictError(`Task ${input.taskId} not found`)
  if (task.status === 'completed' || task.status === 'cancelled') {
    throw new TaskEvidenceReferenceConflictError(
      `Evidence references cannot change for terminal task ${input.taskId}`
    )
  }
  const activeRun = await client.queryOne<{ id: string | number }>(
    `SELECT id FROM task_runs WHERE task_id = ? AND status IN ('running', 'paused')
     ORDER BY id DESC LIMIT 1 FOR UPDATE`,
    [input.taskId]
  )
  if (activeRun) {
    throw new TaskEvidenceReferenceConflictError(
      'Evidence references are frozen while a task run is active'
    )
  }
  const authorization = await client.queryOne<{ id: string | number }>(
    'SELECT id FROM task_authorizations WHERE task_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE',
    [input.taskId]
  )
  if (authorization) {
    throw new TaskEvidenceReferenceConflictError(
      'Evidence references are immutable after the task receives any execution authorization'
    )
  }

  const derivedByUpstream = new Map<string, DerivedEvidence>()
  for (const upstreamTaskId of upstreamTaskIds) {
    const dependency = await client.queryOne<{ status: string }>(
      `SELECT upstream.status
         FROM task_dependencies edge
         INNER JOIN tasks upstream ON upstream.id = edge.depends_on_task_id
        WHERE edge.task_id = ? AND edge.depends_on_task_id = ?
        FOR SHARE`,
      [input.taskId, upstreamTaskId]
    )
    if (!dependency) {
      throw new TaskEvidenceReferenceConflictError(
        `Upstream task ${upstreamTaskId} is not a declared dependency of task ${input.taskId}`
      )
    }
    if (dependency.status !== 'completed') {
      throw new TaskEvidenceReferenceConflictError(
        `Upstream task ${upstreamTaskId} is ${dependency.status}; completed is required`
      )
    }
    derivedByUpstream.set(
      upstreamTaskId,
      await deriveAcceptedEvidenceWithClient(client, upstreamTaskId)
    )
  }

  await client.execute('DELETE FROM task_evidence_references WHERE task_id = ?', [input.taskId])
  const inserted: TaskEvidenceReference[] = []
  for (const upstreamTaskId of upstreamTaskIds) {
    const derived = derivedByUpstream.get(upstreamTaskId)
    if (!derived) throw new Error(`Derived evidence for task ${upstreamTaskId} disappeared`)
    const bindingSha256 = buildTaskEvidenceReferenceBinding({
      taskId: input.taskId,
      upstreamTaskId,
      ...derived,
      createdBy: input.actorLabel,
      requestId: input.requestId
    })
    const result = await client.execute(
      `INSERT INTO task_evidence_references
       (task_id, upstream_task_id, upstream_run_id, upstream_execution_version,
        execution_history_record_id, execution_artifact_sha256, workspace_snapshot_id,
        evidence_root_sha256, acceptance_audit_event_id, acceptance_event_sha256,
        execution_payload_sha256, workspace_manifest_sha256, workspace_artifact_count,
        binding_sha256, trust_source, attestation, usage_scope, created_by, request_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local_control',
               'unsigned_internal', 'context_only', ?, ?)`,
      [
        input.taskId,
        upstreamTaskId,
        derived.upstreamRunId,
        derived.upstreamExecutionVersion,
        derived.executionHistoryRecordId,
        derived.executionArtifactSha256 || null,
        derived.workspaceSnapshotId,
        derived.evidenceRootSha256,
        derived.acceptanceAuditEventId,
        derived.acceptanceEventSha256,
        derived.executionPayloadSha256,
        derived.workspaceManifestSha256,
        derived.workspaceArtifactCount,
        bindingSha256,
        input.actorLabel,
        input.requestId
      ]
    )
    inserted.push({
      id: String(result.insertId),
      taskId: input.taskId,
      upstreamTaskId,
      ...derived,
      bindingSha256,
      trustSource: 'local_control',
      attestation: 'unsigned_internal',
      usageScope: 'context_only',
      createdBy: input.actorLabel,
      requestId: input.requestId,
      createdAt: new Date()
    })
  }
  await appendTaskAuditEventWithClient(client, {
    taskId: input.taskId,
    eventType: 'task.evidence_references_replaced',
    actorType: 'human',
    requestId: input.requestId,
    payload: {
      actorLabel: input.actorLabel,
      upstreamTaskIds,
      bindingSha256s: inserted.map(reference => reference.bindingSha256),
      validationPolicy: TASK_EVIDENCE_REFERENCE_POLICY,
      usageScope: 'context_only',
      inheritedAuthorities: {
        executionAuthorization: false,
        verificationWaiver: false,
        reviewerApproval: false,
        humanAcceptance: false
      },
      frozenAfterAuthorization: true,
      frozenDuringActiveRun: true
    }
  })
  return evidenceState(input.taskId, inserted)
}

export async function replaceTaskEvidenceReferences(
  input: ReplaceTaskEvidenceReferencesInput
): Promise<TaskEvidenceReferenceState> {
  return withTransaction(client => replaceTaskEvidenceReferencesWithClient(client, input))
}

export async function countTaskEvidenceReferences(taskId: string): Promise<number> {
  if (!isBigIntId(taskId)) {
    throw new TaskEvidenceReferenceConflictError(
      'Evidence reference task ID must be a canonical positive BIGINT string'
    )
  }
  const rows = await query<{ count: string | number }>(
    'SELECT COUNT(*) AS count FROM task_evidence_references WHERE task_id = ?',
    [taskId]
  )
  return Number(rows[0]?.count || 0)
}
