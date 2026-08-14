import { createHash } from 'node:crypto'
import { query, withTransaction, type DbClient } from '../db.js'

export type AuditActorType = 'human' | 'system'

export interface TaskAuthorizationInput {
  taskId: string
  authorizationType:
    | 'direct_execution_consent'
    | 'direct_execution_plan_grant'
    | 'plan_approval'
    | 'continue_execution'
    | 'retry_execution'
  actorType: AuditActorType
  actorLabel: string
  requestId: string
  riskAcknowledged?: boolean
  planContent?: string
  parentAuthorizationId?: string
  metadata?: Record<string, unknown>
}

export interface TaskAuthorizationRecord {
  id: string
  taskId: string
  authorizationType: string
  actorType: AuditActorType
  actorLabel: string
  requestId: string
  policyVersion: string
  riskAcknowledged: boolean
  planSha256?: string
  parentAuthorizationId?: string
  metadata: Record<string, unknown>
  createdAt: Date
}

export interface TaskAuditEventInput {
  taskId: string
  eventType: string
  actorType: AuditActorType
  requestId: string
  payload?: Record<string, unknown>
  runId?: string
  authorizationId?: string
}

export const EXECUTION_POLICY_VERSION = '1'

function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJson)
  if (value instanceof Date) return value.toISOString()
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, normalizeJson(entry)])
    )
  }
  return value
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalizeJson(value))
}

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function buildAuditEventHash(
  taskId: string,
  eventType: string,
  requestId: string,
  payloadSha256: string,
  previousEventSha256?: string
): string {
  return sha256(
    canonicalJson({
      taskId,
      eventType,
      requestId,
      payloadSha256,
      previousEventSha256: previousEventSha256 ?? null,
    })
  )
}

export async function appendTaskAuditEventWithClient(
  client: DbClient,
  input: TaskAuditEventInput
): Promise<string> {
  const task = await client.queryOne<{ id: string | number }>(
    'SELECT id FROM tasks WHERE id = ? FOR UPDATE',
    [input.taskId]
  )
  if (!task) throw new Error(`Task ${input.taskId} not found while appending audit event`)
  const previous = await client.queryOne<{ event_sha256: string }>(
    'SELECT event_sha256 FROM task_audit_events WHERE task_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE',
    [input.taskId]
  )
  const payload = input.payload ?? {}
  const payloadJson = canonicalJson(payload)
  const payloadSha256 = sha256(payloadJson)
  const eventSha256 = buildAuditEventHash(
    input.taskId,
    input.eventType,
    input.requestId,
    payloadSha256,
    previous?.event_sha256
  )
  const result = await client.execute(
    `INSERT INTO task_audit_events
     (task_id, run_id, authorization_id, event_type, actor_type, request_id, payload,
      payload_sha256, previous_event_sha256, event_sha256)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.taskId,
      input.runId ?? null,
      input.authorizationId ?? null,
      input.eventType,
      input.actorType,
      input.requestId,
      payloadJson,
      payloadSha256,
      previous?.event_sha256 ?? null,
      eventSha256,
    ]
  )
  return String(result.insertId)
}

export async function appendTaskAuditEvent(input: TaskAuditEventInput): Promise<string> {
  return withTransaction(client => appendTaskAuditEventWithClient(client, input))
}

export async function createTaskAuthorization(
  input: TaskAuthorizationInput
): Promise<string> {
  return withTransaction(client => createTaskAuthorizationWithClient(client, input))
}

export async function createTaskAuthorizationWithClient(
  client: DbClient,
  input: TaskAuthorizationInput
): Promise<string> {
  const task = await client.queryOne<{ id: string | number }>(
    'SELECT id FROM tasks WHERE id = ? FOR UPDATE',
    [input.taskId]
  )
  if (!task) throw new Error(`Task ${input.taskId} not found while creating authorization`)
  const planSha256 = input.planContent === undefined ? null : sha256(input.planContent)
  const metadata = canonicalJson(input.metadata ?? {})
  const result = await client.execute(
    `INSERT INTO task_authorizations
     (task_id, authorization_type, actor_type, actor_label, request_id, policy_version,
      risk_acknowledged, plan_sha256, parent_authorization_id, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.taskId,
      input.authorizationType,
      input.actorType,
      input.actorLabel,
      input.requestId,
      EXECUTION_POLICY_VERSION,
      input.riskAcknowledged === true,
      planSha256,
      input.parentAuthorizationId ?? null,
      metadata,
    ]
  )
  const authorizationId = String(result.insertId)
  await appendTaskAuditEventWithClient(client, {
    taskId: input.taskId,
    authorizationId,
    eventType: `authorization.${input.authorizationType}`,
    actorType: input.actorType,
    requestId: input.requestId,
    payload: {
      actorLabel: input.actorLabel,
      policyVersion: EXECUTION_POLICY_VERSION,
      riskAcknowledged: input.riskAcknowledged === true,
      planSha256,
      parentAuthorizationId: input.parentAuthorizationId ?? null,
      metadata: input.metadata ?? {},
    },
  })
  return authorizationId
}

interface AuthorizationRow {
  id: string | number
  task_id: string | number
  authorization_type: string
  actor_type: AuditActorType
  actor_label: string
  request_id: string
  policy_version: string
  risk_acknowledged: boolean | number
  plan_sha256: string | null
  parent_authorization_id: string | number | null
  metadata: string | Record<string, unknown>
  created_at: Date | string
}

function parseObject(value: string | Record<string, unknown>): Record<string, unknown> {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as Record<string, unknown>
  } catch {
    return {}
  }
}

function toAuthorization(row: AuthorizationRow): TaskAuthorizationRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    authorizationType: row.authorization_type,
    actorType: row.actor_type,
    actorLabel: row.actor_label,
    requestId: row.request_id,
    policyVersion: row.policy_version,
    riskAcknowledged: Boolean(row.risk_acknowledged),
    ...(row.plan_sha256 ? { planSha256: row.plan_sha256 } : {}),
    ...(row.parent_authorization_id !== null
      ? { parentAuthorizationId: String(row.parent_authorization_id) }
      : {}),
    metadata: parseObject(row.metadata),
    createdAt: new Date(row.created_at),
  }
}

export async function listTaskAuthorizations(taskId: string): Promise<TaskAuthorizationRecord[]> {
  const rows = await query<AuthorizationRow>(
    'SELECT * FROM task_authorizations WHERE task_id = ? ORDER BY id ASC',
    [taskId]
  )
  return rows.map(toAuthorization)
}

export async function getLatestTaskAuthorization(
  taskId: string
): Promise<TaskAuthorizationRecord | undefined> {
  const rows = await query<AuthorizationRow>(
    'SELECT * FROM task_authorizations WHERE task_id = ? ORDER BY id DESC LIMIT 1',
    [taskId]
  )
  return rows[0] ? toAuthorization(rows[0]) : undefined
}

export async function listTaskAuditEvents(taskId: string): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT id, task_id, run_id, authorization_id, event_type, actor_type, request_id,
            payload, payload_sha256, previous_event_sha256, event_sha256, created_at
     FROM task_audit_events WHERE task_id = ? ORDER BY id ASC`,
    [taskId]
  )
}
