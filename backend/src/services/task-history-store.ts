import { randomUUID } from 'node:crypto'
import type { DbClient } from '../db.js'
import { query, withTransaction } from '../db.js'
import { canonicalJson, sha256 } from './task-audit-service.js'
import {
  readWorkspaceArtifact,
  storeWorkspaceArtifactBuffer
} from './workspace-artifact-store.js'

export const TASK_HISTORY_STORAGE_VERSION = 1
export const TASK_HISTORY_INLINE_LIMIT_BYTES = 64 * 1024

export type TaskHistoryRecordKind =
  | 'message'
  | 'plan_version'
  | 'execution_version'
  | 'code_review'

export type TaskHistoryTrustLevel = 'local' | 'imported_untrusted'

export interface TaskHistoryRecordInput {
  taskId: string
  kind: TaskHistoryRecordKind
  payload: unknown
  logicalId?: string
  trustLevel?: TaskHistoryTrustLevel
  sequenceNo?: number
}

interface TaskHistoryRow {
  id: string | number
  task_id: string | number
  record_kind: TaskHistoryRecordKind
  sequence_no: string | number
  logical_id: string | null
  inline_payload: string | unknown | null
  artifact_sha256: string | null
  payload_sha256: string
  trust_level: TaskHistoryTrustLevel
  created_at: string | Date
}

export interface LoadedTaskHistoryRecord {
  id: string
  taskId: string
  kind: TaskHistoryRecordKind
  sequenceNo: number
  logicalId?: string
  payload: unknown
  payloadSha256: string
  trustLevel: TaskHistoryTrustLevel
  createdAt: Date
}

export interface TaskHistoryCollections {
  messages: unknown[]
  planVersions: unknown[]
  executionVersions: unknown[]
  codeReviews: unknown[]
}

export interface TaskHistoryExportLedger {
  storageVersion: number
  records: Array<{
    id: string
    kind: TaskHistoryRecordKind
    sequenceNo: number
    logicalId?: string
    payload: unknown
    payloadSha256: string
    artifactSha256?: string
    artifactSizeBytes?: number
    trustLevel: TaskHistoryTrustLevel
  }>
}

export interface ImportedEvidenceRecord {
  id: string
  taskId: string
  evidenceKind: string
  artifactSha256: string
  sizeBytes: number
  claimedRootSha256?: string
  internalIntegrity: 'not_declared' | 'verified'
  trustLevel: 'imported_untrusted'
  receivedAt: Date
}

const COUNT_COLUMN_BY_KIND: Record<TaskHistoryRecordKind, string> = {
  message: 'message_count',
  plan_version: 'plan_version_count',
  execution_version: 'execution_version_count',
  code_review: 'code_review_count'
}

const CODE_REVIEW_TOMBSTONE_KEY = '__aiFactoryTaskHistoryTombstone'

function createCodeReviewTombstone(logicalId: string): Record<string, unknown> {
  return {
    [CODE_REVIEW_TOMBSTONE_KEY]: {
      version: 1,
      kind: 'code_review_removed',
      logicalId
    }
  }
}

function isCodeReviewTombstone(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const outer = value as Record<string, unknown>
  if (Object.keys(outer).length !== 1) return false
  const marker = outer[CODE_REVIEW_TOMBSTONE_KEY]
  if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return false
  const fields = marker as Record<string, unknown>
  return (
    Object.keys(fields).length === 3 &&
    fields.version === 1 &&
    fields.kind === 'code_review_removed' &&
    typeof fields.logicalId === 'string'
  )
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  return JSON.parse(value) as unknown
}

async function registerContentArtifactWithClient(
  client: DbClient,
  artifact: { sha256: string; sizeBytes: number },
  mediaType = 'application/json',
  retentionUntil?: Date
): Promise<void> {
  await client.execute(
    `INSERT INTO content_artifacts
       (sha256, size_bytes, media_type, storage_namespace, retention_until, last_verified_at)
     VALUES (?, ?, ?, 'sha256', ?, UTC_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE
       last_verified_at = UTC_TIMESTAMP(3),
       retention_until = CASE
         WHEN VALUES(retention_until) IS NULL THEN retention_until
         WHEN retention_until IS NULL OR VALUES(retention_until) > retention_until
           THEN VALUES(retention_until)
         ELSE retention_until
       END`,
    [artifact.sha256, artifact.sizeBytes, mediaType, retentionUntil || null]
  )
  const persisted = await client.queryOne<{ size_bytes: string | number; media_type: string }>(
    'SELECT size_bytes, media_type FROM content_artifacts WHERE sha256 = ?',
    [artifact.sha256]
  )
  if (!persisted || Number(persisted.size_bytes) !== artifact.sizeBytes) {
    throw new Error(`Content artifact ${artifact.sha256} metadata conflicts with stored bytes`)
  }
}

async function preparePayload(payload: unknown): Promise<{
  json: string
  payloadSha256: string
  inlinePayload: string | null
  artifact: { sha256: string; sizeBytes: number } | null
}> {
  const json = canonicalJson(payload)
  const bytes = Buffer.from(json, 'utf8')
  const payloadSha256 = sha256(json)
  if (bytes.length <= TASK_HISTORY_INLINE_LIMIT_BYTES) {
    return { json, payloadSha256, inlinePayload: json, artifact: null }
  }
  const artifact = await storeWorkspaceArtifactBuffer(
    bytes,
    'application/json',
    Math.max(bytes.length, TASK_HISTORY_INLINE_LIMIT_BYTES + 1)
  )
  if (artifact.sha256 !== payloadSha256) {
    throw new Error('Canonical task-history payload hash does not match its CAS address')
  }
  return { json, payloadSha256, inlinePayload: null, artifact }
}

async function insertTaskHistoryCollectionWithClient(
  client: DbClient,
  taskId: string,
  kind: TaskHistoryRecordKind,
  payloads: readonly unknown[],
  trustLevel: TaskHistoryTrustLevel
): Promise<void> {
  const countColumn = COUNT_COLUMN_BY_KIND[kind]
  const rows: unknown[][] = []
  const flush = async (): Promise<void> => {
    if (rows.length === 0) return
    const placeholders = rows
      .map(() => '(?, ?, ?, ?, CAST(? AS JSON), ?, ?, ?)')
      .join(',')
    await client.execute(
      `INSERT INTO task_history_records
         (task_id, record_kind, sequence_no, logical_id, inline_payload, artifact_sha256,
          payload_sha256, trust_level)
       VALUES ${placeholders}`,
      rows.flat()
    )
    rows.length = 0
  }
  for (const [index, payload] of payloads.entries()) {
    const prepared = await preparePayload(payload)
    if (prepared.artifact) await registerContentArtifactWithClient(client, prepared.artifact)
    const logicalId =
      payload && typeof payload === 'object' && typeof (payload as { id?: unknown }).id === 'string'
        ? String((payload as { id: string }).id)
        : null
    rows.push([
      taskId,
      kind,
      index + 1,
      logicalId,
      prepared.inlinePayload,
      prepared.artifact?.sha256 || null,
      prepared.payloadSha256,
      trustLevel
    ])
    if (rows.length === 250) await flush()
  }
  await flush()
  await client.execute(
    `UPDATE tasks SET ${countColumn} = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
    [payloads.length, taskId]
  )
}

/**
 * Append one immutable history record. Callers may pass an already-open transaction; the task row
 * lock serializes sequence allocation across processes and makes count updates atomic.
 */
export async function appendTaskHistoryRecordWithClient(
  client: DbClient,
  input: TaskHistoryRecordInput
): Promise<{ id: string; sequenceNo: number; payloadSha256: string }> {
  const task = await client.queryOne<{ history_storage_version: string | number }>(
    'SELECT history_storage_version FROM tasks WHERE id = ? FOR UPDATE',
    [input.taskId]
  )
  if (!task) throw new Error(`Task ${input.taskId} not found`)
  if (Number(task.history_storage_version) !== TASK_HISTORY_STORAGE_VERSION) {
    throw new Error(`Task ${input.taskId} is not using normalized history storage`)
  }
  const prepared = await preparePayload(input.payload)
  if (prepared.artifact) {
    await registerContentArtifactWithClient(client, prepared.artifact)
  }
  const latest = await client.queryOne<{ latest: string | number | null }>(
    `SELECT MAX(sequence_no) AS latest FROM task_history_records
     WHERE task_id = ? AND record_kind = ?`,
    [input.taskId, input.kind]
  )
  const sequenceNo = input.sequenceNo ?? Number(latest?.latest || 0) + 1
  if (!Number.isSafeInteger(sequenceNo) || sequenceNo < 1) {
    throw new Error('Task history sequence must be a positive safe integer')
  }
  const result = await client.execute(
    `INSERT INTO task_history_records
       (task_id, record_kind, sequence_no, logical_id, inline_payload, artifact_sha256,
        payload_sha256, trust_level)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.taskId,
      input.kind,
      sequenceNo,
      input.logicalId || null,
      prepared.inlinePayload,
      prepared.artifact?.sha256 || null,
      prepared.payloadSha256,
      input.trustLevel || 'local'
    ]
  )
  const countColumn = COUNT_COLUMN_BY_KIND[input.kind]
  await client.execute(
    `UPDATE tasks SET ${countColumn} = ${countColumn} + 1, updated_at = UTC_TIMESTAMP(3)
     WHERE id = ?`,
    [input.taskId]
  )
  return { id: String(result.insertId), sequenceNo, payloadSha256: prepared.payloadSha256 }
}

export function appendTaskHistoryRecord(
  input: TaskHistoryRecordInput
): Promise<{ id: string; sequenceNo: number; payloadSha256: string }> {
  return withTransaction(client => appendTaskHistoryRecordWithClient(client, input))
}

async function decodeHistoryRow(row: TaskHistoryRow): Promise<LoadedTaskHistoryRecord> {
  let json: string
  if (row.artifact_sha256) {
    const bytes = await readWorkspaceArtifact(row.artifact_sha256)
    json = bytes.toString('utf8')
    if (sha256(json) !== row.artifact_sha256) {
      throw new Error(`Task history artifact ${row.artifact_sha256} failed canonical hash verification`)
    }
  } else if (row.inline_payload !== null) {
    json = canonicalJson(parseJsonValue(row.inline_payload))
  } else {
    throw new Error(`Task history record ${row.id} has no payload`)
  }
  if (sha256(json) !== row.payload_sha256) {
    throw new Error(`Task history record ${row.id} failed payload hash verification`)
  }
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    kind: row.record_kind,
    sequenceNo: Number(row.sequence_no),
    ...(row.logical_id ? { logicalId: row.logical_id } : {}),
    payload: JSON.parse(json) as unknown,
    payloadSha256: row.payload_sha256,
    trustLevel: row.trust_level,
    createdAt: new Date(row.created_at)
  }
}

export async function loadTaskHistory(
  taskId: string,
  client?: DbClient
): Promise<LoadedTaskHistoryRecord[]> {
  const rows = client
    ? await client.query<TaskHistoryRow>(
        `SELECT * FROM task_history_records WHERE task_id = ?
         ORDER BY record_kind ASC, sequence_no ASC`,
        [taskId]
      )
    : await query<TaskHistoryRow>(
        `SELECT * FROM task_history_records WHERE task_id = ?
         ORDER BY record_kind ASC, sequence_no ASC`,
        [taskId]
      )
  return Promise.all(rows.map(decodeHistoryRow))
}

export async function loadTaskHistoryCollections(
  taskId: string,
  client?: DbClient
): Promise<TaskHistoryCollections> {
  const records = await loadTaskHistory(taskId, client)
  const codeReviewRecords = records.filter(record => record.kind === 'code_review')
  const latestCodeReviews = new Map<string, unknown>()
  let legacyReviewSlot = 0
  for (const record of codeReviewRecords) {
    let key = record.logicalId
    if (!key) {
      legacyReviewSlot += 1
      key = `legacy-index:${legacyReviewSlot}`
    }
    if (isCodeReviewTombstone(record.payload)) {
      latestCodeReviews.delete(key)
    } else {
      latestCodeReviews.set(key, record.payload)
    }
  }
  return {
    messages: records.filter(record => record.kind === 'message').map(record => record.payload),
    planVersions: records.filter(record => record.kind === 'plan_version').map(record => record.payload),
    executionVersions: records
      .filter(record => record.kind === 'execution_version')
      .map(record => record.payload),
    // Code-review decisions and lifecycle transitions are immutable revisions with the same
    // logical ID. Materialization returns only the latest revision while the export ledger keeps
    // every prior payload and hash.
    codeReviews: [...latestCodeReviews.values()]
  }
}

export async function listTaskHistoryExportLedger(
  taskId: string,
  client?: DbClient
): Promise<TaskHistoryExportLedger> {
  const task = client
    ? await client.query<{ history_storage_version: string | number }>(
        'SELECT history_storage_version FROM tasks WHERE id = ?',
        [taskId]
      )
    : await query<{ history_storage_version: string | number }>(
        'SELECT history_storage_version FROM tasks WHERE id = ?',
        [taskId]
      )
  if (!task[0]) throw new Error('Task not found')
  const ledgerSql = `SELECT history.*, artifact.size_bytes
    FROM task_history_records history
    LEFT JOIN content_artifacts artifact ON artifact.sha256 = history.artifact_sha256
    WHERE history.task_id = ? ORDER BY history.record_kind ASC, history.sequence_no ASC`
  const rows = client
    ? await client.query<TaskHistoryRow & { size_bytes: string | number | null }>(
        ledgerSql,
        [taskId]
      )
    : await query<TaskHistoryRow & { size_bytes: string | number | null }>(ledgerSql, [taskId])
  const decoded = await Promise.all(rows.map(decodeHistoryRow))
  return {
    storageVersion: Number(task[0].history_storage_version || 0),
    records: rows.map((row, index) => ({
      id: String(row.id),
      kind: row.record_kind,
      sequenceNo: Number(row.sequence_no),
      ...(row.logical_id ? { logicalId: row.logical_id } : {}),
      payload: decoded[index].payload,
      payloadSha256: row.payload_sha256,
      ...(row.artifact_sha256
        ? {
            artifactSha256: row.artifact_sha256,
            artifactSizeBytes: Number(row.size_bytes)
          }
        : {}),
      trustLevel: row.trust_level
    }))
  }
}

export async function replaceTaskHistoryKindWithClient(
  client: DbClient,
  taskId: string,
  kind: TaskHistoryRecordKind,
  payloads: readonly unknown[],
  trustLevel: TaskHistoryTrustLevel = 'local'
): Promise<void> {
  const task = await client.queryOne<{ id: string | number; history_storage_version: number }>(
    'SELECT id, history_storage_version FROM tasks WHERE id = ? FOR UPDATE',
    [taskId]
  )
  if (!task || Number(task.history_storage_version) !== TASK_HISTORY_STORAGE_VERSION) {
    throw new Error(`Task ${taskId} is not using normalized history storage`)
  }
  if (kind !== 'code_review') {
    throw new Error('Normalized history replacement is allowed only as immutable code-review revisions')
  }
  const existingRecords = (await loadTaskHistory(taskId, client)).filter(
    record => record.kind === kind
  )
  const latest = new Map<string, LoadedTaskHistoryRecord>()
  let legacySlot = 0
  for (const record of existingRecords) {
    let key = record.logicalId
    if (!key) {
      legacySlot += 1
      key = `legacy-index:${legacySlot}`
    }
    latest.set(key, record)
  }
  const incoming = payloads.map((payload, index) => {
    const explicit =
      payload && typeof payload === 'object' && typeof (payload as { id?: unknown }).id === 'string'
        ? String((payload as { id: string }).id)
        : undefined
    return { key: explicit || `legacy-index:${index + 1}`, payload }
  })
  if (new Set(incoming.map(item => item.key)).size !== incoming.length) {
    throw new Error('Code-review collection contains duplicate logical IDs')
  }
  const incomingKeys = new Set(incoming.map(item => item.key))
  for (const [key, record] of latest) {
    if (!incomingKeys.has(key) && !isCodeReviewTombstone(record.payload)) {
      await appendTaskHistoryRecordWithClient(client, {
        taskId,
        kind,
        logicalId: key,
        payload: createCodeReviewTombstone(key),
        trustLevel
      })
    }
  }
  for (const item of incoming) {
    const payloadSha256 = sha256(canonicalJson(item.payload))
    if (latest.get(item.key)?.payloadSha256 === payloadSha256) continue
    await appendTaskHistoryRecordWithClient(client, {
      taskId,
      kind,
      logicalId: item.key,
      payload: item.payload,
      trustLevel
    })
  }
  const countColumn = COUNT_COLUMN_BY_KIND[kind]
  await client.execute(
    `UPDATE tasks SET ${countColumn} = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
    [payloads.length, taskId]
  )
}

export async function preserveImportedEvidenceWithClient(
  client: DbClient,
  input: {
    taskId: string
    evidenceKind: string
    value: unknown
    claimedRootSha256?: string
    internalIntegrity: 'not_declared' | 'verified'
  }
): Promise<string> {
  const json = canonicalJson(input.value)
  const artifact = await storeWorkspaceArtifactBuffer(
    Buffer.from(json, 'utf8'),
    'application/json',
    Math.max(Buffer.byteLength(json), 1)
  )
  await registerContentArtifactWithClient(client, artifact)
  const result = await client.execute(
    `INSERT INTO task_imported_evidence
       (task_id, evidence_kind, artifact_sha256, claimed_root_sha256, internal_integrity,
        trust_level)
     VALUES (?, ?, ?, ?, ?, 'imported_untrusted')`,
    [
      input.taskId,
      input.evidenceKind,
      artifact.sha256,
      input.claimedRootSha256 || null,
      input.internalIntegrity
    ]
  )
  return String(result.insertId)
}

export async function listTaskImportedEvidence(taskId: string): Promise<ImportedEvidenceRecord[]> {
  const rows = await query<{
    id: string | number
    task_id: string | number
    evidence_kind: string
    artifact_sha256: string
    size_bytes: string | number
    claimed_root_sha256: string | null
    internal_integrity: 'not_declared' | 'verified'
    trust_level: 'imported_untrusted'
    received_at: string | Date
  }>(
    `SELECT evidence.id, evidence.task_id, evidence.evidence_kind,
            evidence.artifact_sha256, artifact.size_bytes, evidence.claimed_root_sha256,
            evidence.internal_integrity, evidence.trust_level, evidence.received_at
     FROM task_imported_evidence evidence
     JOIN content_artifacts artifact ON artifact.sha256 = evidence.artifact_sha256
     WHERE evidence.task_id = ? ORDER BY evidence.id ASC`,
    [taskId]
  )
  return rows.map(row => ({
    id: String(row.id),
    taskId: String(row.task_id),
    evidenceKind: row.evidence_kind,
    artifactSha256: row.artifact_sha256,
    sizeBytes: Number(row.size_bytes),
    ...(row.claimed_root_sha256 ? { claimedRootSha256: row.claimed_root_sha256 } : {}),
    internalIntegrity: row.internal_integrity,
    trustLevel: row.trust_level,
    receivedAt: new Date(row.received_at)
  }))
}

export async function collectTaskImportedEvidenceArtifacts(
  records: readonly ImportedEvidenceRecord[]
): Promise<Record<string, { sizeBytes: number; mediaTypes: ['application/json']; encoding: 'base64'; data: string }>> {
  const output: Record<
    string,
    { sizeBytes: number; mediaTypes: ['application/json']; encoding: 'base64'; data: string }
  > = {}
  for (const record of [...records].sort((left, right) =>
    left.artifactSha256 < right.artifactSha256
      ? -1
      : left.artifactSha256 > right.artifactSha256
        ? 1
        : 0
  )) {
    if (output[record.artifactSha256]) continue
    const bytes = await readWorkspaceArtifact(record.artifactSha256)
    if (bytes.length !== record.sizeBytes) {
      throw new Error(`Imported evidence artifact ${record.artifactSha256} size mismatch`)
    }
    output[record.artifactSha256] = {
      sizeBytes: bytes.length,
      mediaTypes: ['application/json'],
      encoding: 'base64',
      data: bytes.toString('base64')
    }
  }
  return output
}

function asArray(value: unknown): unknown[] {
  const parsed = parseJsonValue(value)
  return Array.isArray(parsed) ? parsed : []
}

/**
 * Reversible online backfill. Each task is its own transaction: a crash can leave some tasks on
 * v0 and some on v1, but never a half-migrated task. The compatibility reader supports both.
 */
export async function migrateLegacyTaskHistoryBatch(
  limit = 100,
  rollbackDays = 30
): Promise<{ migrated: number; remaining: number }> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new Error('Invalid batch limit')
  if (!Number.isInteger(rollbackDays) || rollbackDays < 1 || rollbackDays > 365) {
    throw new Error('Invalid rollback retention')
  }
  const candidates = await query<{ id: string | number }>(
    `SELECT id FROM tasks WHERE history_storage_version = 0 ORDER BY id ASC LIMIT ${limit}`
  )
  let migrated = 0
  for (const candidate of candidates) {
    const changed = await withTransaction(async client => {
      const task = await client.queryOne<{
        id: string | number
        history_storage_version: string | number
        messages: string | unknown
        plan_versions: string | unknown
        execution_versions: string | unknown
        code_reviews: string | unknown
        updated_at: string | Date
      }>('SELECT * FROM tasks WHERE id = ? FOR UPDATE', [candidate.id])
      if (!task || Number(task.history_storage_version) !== 0) return false
      const collections: Array<[TaskHistoryRecordKind, unknown[]]> = [
        ['message', asArray(task.messages)],
        ['plan_version', asArray(task.plan_versions)],
        ['execution_version', asArray(task.execution_versions)],
        ['code_review', asArray(task.code_reviews)]
      ]
      const backup = {
        messages: collections[0][1],
        planVersions: collections[1][1],
        executionVersions: collections[2][1],
        codeReviews: collections[3][1]
      }
      await client.execute(
        `INSERT INTO task_history_migration_backups
           (task_id, source_storage_version, messages, plan_versions, execution_versions,
            code_reviews, source_sha256, rollback_expires_at)
         VALUES (?, 0, ?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY))`,
        [
          candidate.id,
          canonicalJson(backup.messages),
          canonicalJson(backup.planVersions),
          canonicalJson(backup.executionVersions),
          canonicalJson(backup.codeReviews),
          sha256(canonicalJson(backup)),
          rollbackDays
        ]
      )
      await client.execute(
        `UPDATE tasks SET history_storage_version = ?, message_count = 0,
           plan_version_count = 0, execution_version_count = 0, code_review_count = 0
         WHERE id = ?`,
        [TASK_HISTORY_STORAGE_VERSION, candidate.id]
      )
      for (const [kind, payloads] of collections) {
        await insertTaskHistoryCollectionWithClient(
          client,
          String(candidate.id),
          kind,
          payloads,
          'local'
        )
      }
      await client.execute(
        `UPDATE tasks SET messages = JSON_ARRAY(), plan_versions = JSON_ARRAY(),
           execution_versions = JSON_ARRAY(), code_reviews = JSON_ARRAY(),
           updated_at = ? WHERE id = ?`,
        [task.updated_at, candidate.id]
      )
      return true
    })
    if (changed) migrated++
  }
  const remainingRows = await query<{ count: string | number }>(
    'SELECT COUNT(*) AS count FROM tasks WHERE history_storage_version = 0'
  )
  return { migrated, remaining: Number(remainingRows[0]?.count || 0) }
}

export async function rollbackTaskHistoryMigration(taskId: string): Promise<boolean> {
  return withTransaction(async client => {
    const task = await client.queryOne<{ history_storage_version: string | number }>(
      'SELECT history_storage_version FROM tasks WHERE id = ? FOR UPDATE',
      [taskId]
    )
    if (!task) throw new Error('Task not found')
    if (Number(task.history_storage_version) === 0) return false
    const backup = await client.queryOne<{
      messages: string | unknown
      plan_versions: string | unknown
      execution_versions: string | unknown
      code_reviews: string | unknown
      source_sha256: string
      rollback_expires_at: string | Date
    }>('SELECT * FROM task_history_migration_backups WHERE task_id = ? FOR UPDATE', [taskId])
    if (!backup) throw new Error('Rollback backup is not available')
    if (new Date(backup.rollback_expires_at).getTime() < Date.now()) {
      throw new Error('Rollback backup has expired')
    }
    const restored = {
      messages: asArray(backup.messages),
      planVersions: asArray(backup.plan_versions),
      executionVersions: asArray(backup.execution_versions),
      codeReviews: asArray(backup.code_reviews)
    }
    if (sha256(canonicalJson(restored)) !== backup.source_sha256) {
      throw new Error('Rollback backup failed checksum verification')
    }
    const current = await loadTaskHistoryCollections(taskId, client)
    if (
      sha256(
        canonicalJson({
          messages: current.messages,
          planVersions: current.planVersions,
          executionVersions: current.executionVersions,
          codeReviews: current.codeReviews
        })
      ) !== backup.source_sha256
    ) {
      throw new Error('Rollback is blocked because normalized task history changed after migration')
    }
    await client.execute(
      `UPDATE tasks SET history_storage_version = 0, messages = ?, plan_versions = ?,
         execution_versions = ?, code_reviews = ?, message_count = ?, plan_version_count = ?,
         execution_version_count = ?, code_review_count = ? WHERE id = ?`,
      [
        canonicalJson(restored.messages),
        canonicalJson(restored.planVersions),
        canonicalJson(restored.executionVersions),
        canonicalJson(restored.codeReviews),
        restored.messages.length,
        restored.planVersions.length,
        restored.executionVersions.length,
        restored.codeReviews.length,
        taskId
      ]
    )
    await client.execute('DELETE FROM task_history_records WHERE task_id = ?', [taskId])
    return true
  })
}

export async function purgeExpiredTaskHistoryBackups(): Promise<number> {
  const result = await withTransaction(async client =>
    client.execute(
      `DELETE backup FROM task_history_migration_backups backup
       JOIN tasks task ON task.id = backup.task_id
       WHERE task.history_storage_version = ? AND backup.rollback_expires_at < UTC_TIMESTAMP(3)`,
      [TASK_HISTORY_STORAGE_VERSION]
    )
  )
  return result.affectedRows
}

export async function recordLifecycleOperation(input: {
  operationType: string
  status: 'started' | 'completed' | 'failed'
  manifestSha256?: string
  details?: Record<string, unknown>
  operationId?: string
}): Promise<string> {
  const operationId = input.operationId || randomUUID()
  await withTransaction(async client => {
    await client.execute(
      `INSERT INTO data_lifecycle_operations
         (operation_type, operation_id, status, manifest_sha256, details, completed_at)
       VALUES (?, ?, ?, ?, ?, CASE WHEN ? = 'started' THEN NULL ELSE UTC_TIMESTAMP(3) END)
       ON DUPLICATE KEY UPDATE status = VALUES(status),
         manifest_sha256 = VALUES(manifest_sha256), details = VALUES(details),
         completed_at = VALUES(completed_at)`,
      [
        input.operationType,
        operationId,
        input.status,
        input.manifestSha256 || null,
        canonicalJson(input.details || {}),
        input.status
      ]
    )
  })
  return operationId
}
