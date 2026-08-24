import {
  canonicalJson,
  sha256,
  appendTaskAuditEventWithClient
} from './task-audit-service.js'
import { evaluateAcceptanceEvidence } from './acceptance-gate.js'
import {
  getVerificationProfileProjectPath,
  resolveVerificationProfile,
  resolveVerificationProfileWithClient
} from './verification-baseline-service.js'
import { captureWorkspaceSnapshot } from './workspace-capture-service.js'
import { getRuntimeResourceLimits } from './resource-governor.js'
import {
  getGitStatus,
  getTaskBranchName,
  isValidBranchName
} from './git-service.js'
import { sessionManager } from './session/session-manager.js'
import { query, queryOne, withTransaction, type DbClient } from '../db.js'
import type { CodeReview, TaskSession, TaskStatus } from '../types/session.js'

export const DELIVERY_POLICY_VERSION = 'draft-only-v1'
export const DELIVERY_ACTIONS = [
  'push_branch',
  'create_draft_change_request'
] as const
export const SUPPORTED_DELIVERY_PROVIDERS = ['github', 'gitlab'] as const
export const EXTERNAL_DRAFT_DELIVERY_DISABLED_MESSAGE =
  'External draft delivery is not installed. This version only supports preview, prepared requests, and explicit short-lived authorization; it performs no push or GitHub/GitLab write.'

export type DeliveryAction = (typeof DELIVERY_ACTIONS)[number]
export type DeliveryProvider = (typeof SUPPORTED_DELIVERY_PROVIDERS)[number]
export type DeliveryRequestState =
  | 'prepared'
  | 'authorized'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'cancelled'

export interface DeliveryTarget {
  provider: DeliveryProvider
  repository: string
  baseBranch: string
}

export interface DeliveryPublishability {
  ready: boolean
  blockers: string[]
}

export interface DeliveryEvidenceBinding {
  format: 'ai-factory-delivery-binding-v1'
  policyVersion: typeof DELIVERY_POLICY_VERSION
  mode: 'draft'
  authorizedActions: readonly DeliveryAction[]
  target: DeliveryTarget
  content: {
    titleSha256: string
    bodySha256: string
  }
  task: {
    id: string
    status: Extract<TaskStatus, 'awaiting_acceptance' | 'completed'>
    updatedAt: string
    finalPlanSha256: string
    guidanceSnapshotId: string | null
  }
  source: {
    branch: string
    baseCommit: string
    headCommit: string
    snapshotId: string
    workspaceManifestSha256: string
    runId: string
    executionVersion: number
    clean: boolean
  }
  verification: {
    profileSha256: string
    profileVersion: string
    resultSha256: string[]
  }
  reviewers: Array<{
    role: 'B' | 'C'
    reviewId: string
    reviewSha256: string
  }>
  publishability: DeliveryPublishability
}

export interface DeliveryEvidenceBundle {
  format: 'ai-factory-delivery-evidence-v1'
  generatedAt: string
  binding: DeliveryEvidenceBinding
  integrity: {
    algorithm: 'sha256'
    evidenceSha256: string
  }
  attestation: {
    status: 'unsigned'
    authenticity: 'not_authenticated'
    warning: string
  }
}

export interface PreparedDelivery {
  target: DeliveryTarget
  title: string
  body: string
  evidence: DeliveryEvidenceBundle
  evidenceSha256: string
  publishability: DeliveryPublishability
}

export interface DeliveryRequestRecord {
  id: string
  taskId: string
  runId: string
  target: DeliveryTarget
  mode: 'draft'
  sourceBranch: string
  sourceBaseCommit: string
  sourceHeadCommit: string
  sourceSnapshotId: string
  executionVersion: number
  title: string
  body: string
  evidence: DeliveryEvidenceBundle
  evidenceSha256: string
  state: DeliveryRequestState
  providerDeliveryId?: string
  providerDeliveryUrl?: string
  lastError?: string
  createdBy: string
  requestId: string
  createdAt: Date
  updatedAt: Date
}

export interface DeliveryAuthorizationRecord {
  id: string
  deliveryRequestId: string
  taskId: string
  actorLabel: string
  requestId: string
  policyVersion: string
  riskAcknowledged: boolean
  reason: string
  authorizedActions: DeliveryAction[]
  evidenceSha256: string
  sourceSnapshotId: string
  sourceHeadCommit: string
  sourceBranch: string
  expiresAt: Date
  consumedAt?: Date
  revokedAt?: Date
  createdAt: Date
}

export class DeliveryPreconditionError extends Error {
  readonly statusCode: number

  constructor(message: string, statusCode = 409) {
    super(message)
    this.name = 'DeliveryPreconditionError'
    this.statusCode = statusCode
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function parseJson<T>(value: string | T): T {
  return typeof value === 'string' ? (JSON.parse(value) as T) : value
}

function requireBoundedText(
  value: unknown,
  name: string,
  maxLength: number
): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new DeliveryPreconditionError(
      `${name} must be a non-empty string`,
      400
    )
  }
  const normalized = value.trim()
  if (normalized.length > maxLength) {
    throw new DeliveryPreconditionError(
      `${name} must contain at most ${maxLength} characters`,
      400
    )
  }
  if (
    [...normalized].some((character) => {
      const code = character.charCodeAt(0)
      return (
        (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127
      )
    })
  ) {
    throw new DeliveryPreconditionError(
      `${name} contains control characters`,
      400
    )
  }
  return normalized
}

export function normalizeDeliveryTarget(value: unknown): DeliveryTarget {
  if (!isRecord(value)) {
    throw new DeliveryPreconditionError(
      'delivery target must be an object',
      400
    )
  }
  const provider =
    typeof value.provider === 'string'
      ? value.provider.trim().toLowerCase()
      : ''
  if (!(SUPPORTED_DELIVERY_PROVIDERS as readonly string[]).includes(provider)) {
    throw new DeliveryPreconditionError(
      'provider must be github or gitlab',
      400
    )
  }
  const repository = requireBoundedText(value.repository, 'repository', 512)
  const repositorySegments = repository.split('/')
  if (
    repositorySegments.length < 2 ||
    repositorySegments.some(
      (segment) =>
        !/^[A-Za-z0-9_.-]+$/.test(segment) ||
        segment === '.' ||
        segment === '..'
    )
  ) {
    throw new DeliveryPreconditionError(
      'repository must be a credential-free namespace/name path, not a URL',
      400
    )
  }
  const baseBranch = requireBoundedText(value.baseBranch, 'baseBranch', 255)
  if (!isValidBranchName(baseBranch)) {
    throw new DeliveryPreconditionError(
      'baseBranch is not a valid Git branch name',
      400
    )
  }
  return { provider: provider as DeliveryProvider, repository, baseBranch }
}

function currentReviews(
  task: TaskSession,
  runId: string,
  executionVersion: number,
  snapshotId: string,
  guidanceSnapshotId: string | undefined,
  enabledReviewers: readonly ('B' | 'C')[]
): CodeReview[] {
  return task.codeReviews
    .filter(
      (review) =>
        enabledReviewers.includes(review.agent as 'B' | 'C') &&
        review.runId === runId &&
        review.version === executionVersion &&
        review.workspaceSnapshotId === snapshotId &&
        review.guidanceSnapshotId === guidanceSnapshotId &&
        !review.invalidatedAt
    )
    .sort((left, right) => compareCodeUnits(left.agent, right.agent))
}

function defaultDeliveryBody(input: {
  task: TaskSession
  target: DeliveryTarget
  sourceBranch: string
  snapshotId: string
  profileSha256: string
}): string {
  return [
    '由 AI-Factory Manager 生成的草稿交付请求。',
    '',
    `- 任务：#${input.task.id} ${input.task.name}`,
    `- 交付：${input.target.provider} ${input.target.repository}`,
    `- 分支：${input.sourceBranch} → ${input.target.baseBranch}`,
    `- 工作区快照：${input.snapshotId}`,
    `- Verification Profile：sha256:${input.profileSha256}`,
    '',
    '安全边界：此请求只能创建 Draft PR/MR；不授权自动合并、自动 commit、强制 push、回滚或删除分支。'
  ].join('\n')
}

export function buildDeliveryEvidenceBundle(
  binding: DeliveryEvidenceBinding,
  generatedAt = new Date().toISOString()
): DeliveryEvidenceBundle {
  const evidenceSha256 = sha256(canonicalJson(binding))
  return {
    format: 'ai-factory-delivery-evidence-v1',
    generatedAt,
    binding,
    integrity: { algorithm: 'sha256', evidenceSha256 },
    attestation: {
      status: 'unsigned',
      authenticity: 'not_authenticated',
      warning:
        '此交付证据只有内部 SHA-256 自洽性，尚无外部签名；真实 SCM 沙箱验收前不得宣称来源认证。'
    }
  }
}

export function verifyDeliveryEvidenceBundle(
  bundle: DeliveryEvidenceBundle
): boolean {
  return (
    bundle.format === 'ai-factory-delivery-evidence-v1' &&
    bundle.integrity.algorithm === 'sha256' &&
    bundle.integrity.evidenceSha256 === sha256(canonicalJson(bundle.binding)) &&
    bundle.binding.format === 'ai-factory-delivery-binding-v1' &&
    bundle.binding.policyVersion === DELIVERY_POLICY_VERSION &&
    bundle.binding.mode === 'draft' &&
    canonicalJson(bundle.binding.authorizedActions) ===
      canonicalJson(DELIVERY_ACTIONS)
  )
}

/**
 * The persisted request columns are intentionally duplicated from the evidence bundle for indexed
 * lookup and display. Never let those mutable inputs diverge from the canonical binding.
 */
export function assertPreparedDeliveryIntegrity(
  prepared: PreparedDelivery
): void {
  if (!verifyDeliveryEvidenceBundle(prepared.evidence)) {
    throw new DeliveryPreconditionError(
      'delivery evidence bundle failed integrity validation'
    )
  }
  const binding = prepared.evidence.binding
  if (
    prepared.evidenceSha256 !== prepared.evidence.integrity.evidenceSha256 ||
    canonicalJson(prepared.target) !== canonicalJson(binding.target) ||
    sha256(prepared.title) !== binding.content.titleSha256 ||
    sha256(prepared.body) !== binding.content.bodySha256 ||
    canonicalJson(prepared.publishability) !==
      canonicalJson(binding.publishability) ||
    prepared.publishability.ready !==
      (prepared.publishability.blockers.length === 0) ||
    prepared.publishability.blockers.some(
      (blocker) => typeof blocker !== 'string' || !blocker
    )
  ) {
    throw new DeliveryPreconditionError(
      'prepared delivery fields do not match the evidence binding'
    )
  }
}

interface LockedDeliveryTaskRow {
  status: TaskStatus
  project_path: string | null
  source_project_path: string | null
  workspace_mode: 'strict_branch' | 'worktree' | null
  base_commit: string | null
  final_plan: string | { content?: unknown } | null
  updated_at: Date | string
}

function finalPlanContent(value: LockedDeliveryTaskRow['final_plan']): string {
  try {
    const parsed = parseJson<{ content?: unknown } | null>(value)
    return typeof parsed?.content === 'string' ? parsed.content : ''
  } catch {
    throw new DeliveryPreconditionError('persisted final plan is malformed')
  }
}

/**
 * Recheck all database-owned evidence while holding the same task/profile locks as the state
 * transition. This prevents a task acceptance or Verification Profile update from crossing the
 * prepare/authorize transaction after the live workspace capture completed.
 */
async function assertLockedDeliveryEvidence(
  client: DbClient,
  taskId: string,
  prepared: PreparedDelivery
): Promise<void> {
  assertPreparedDeliveryIntegrity(prepared)
  const binding = prepared.evidence.binding
  if (binding.task.id !== taskId) {
    throw new DeliveryPreconditionError(
      'delivery evidence belongs to a different task'
    )
  }
  const task = await client.queryOne<LockedDeliveryTaskRow>(
    `SELECT status, project_path, source_project_path, workspace_mode, base_commit,
            final_plan, updated_at
     FROM tasks WHERE id = ? FOR UPDATE`,
    [taskId]
  )
  if (!task)
    throw new DeliveryPreconditionError(`Task ${taskId} not found`, 404)
  const updatedAt = new Date(task.updated_at).toISOString()
  if (
    task.status !== binding.task.status ||
    updatedAt !== binding.task.updatedAt ||
    (task.base_commit || '').toLowerCase() !==
      binding.source.baseCommit.toLowerCase() ||
    sha256(finalPlanContent(task.final_plan)) !== binding.task.finalPlanSha256
  ) {
    throw new DeliveryPreconditionError(
      'task acceptance, plan or base commit changed after delivery evidence capture'
    )
  }
  if (!task.project_path) {
    throw new DeliveryPreconditionError(
      'task project path disappeared before delivery persistence'
    )
  }
  const profileProjectPath = getVerificationProfileProjectPath({
    projectPath: task.project_path,
    sourceProjectPath: task.source_project_path,
    workspaceMode: task.workspace_mode
  })
  if (!profileProjectPath) {
    throw new DeliveryPreconditionError(
      'task Verification Profile identity disappeared'
    )
  }
  const profile = await resolveVerificationProfileWithClient(
    client,
    profileProjectPath,
    task.project_path
  )
  if (
    profile.profileSha256 !== binding.verification.profileSha256 ||
    profile.version !== binding.verification.profileVersion
  ) {
    throw new DeliveryPreconditionError(
      'Verification Profile changed after delivery evidence capture; rerun verification and review'
    )
  }
}

export async function prepareDraftDelivery(input: {
  taskId: string
  target: unknown
  title?: unknown
  body?: unknown
}): Promise<PreparedDelivery> {
  const target = normalizeDeliveryTarget(input.target)
  const task = await sessionManager.getTask(input.taskId)
  if (!task)
    throw new DeliveryPreconditionError(`Task ${input.taskId} not found`, 404)
  if (task.status !== 'awaiting_acceptance' && task.status !== 'completed') {
    throw new DeliveryPreconditionError(
      'draft delivery requires a task in awaiting_acceptance or completed state'
    )
  }
  if (!task.projectPath || !task.baseCommit) {
    throw new DeliveryPreconditionError(
      'task has no trusted Git project path or base commit'
    )
  }
  const latest = task.executionVersions.at(-1)
  if (
    !latest?.runId ||
    !latest.workspaceSnapshotId ||
    !latest.workspaceSnapshotManifest
  ) {
    throw new DeliveryPreconditionError(
      'task has no complete latest workspace evidence'
    )
  }

  const profileProjectPath = getVerificationProfileProjectPath(task)
  if (!profileProjectPath) {
    throw new DeliveryPreconditionError(
      'task has no Verification Profile repository identity'
    )
  }
  const profile = await resolveVerificationProfile(
    profileProjectPath,
    task.projectPath
  )
  const gate = evaluateAcceptanceEvidence(task, {
    verificationProfile: profile
  })
  if (
    !gate.allowed ||
    !gate.expectedSnapshotId ||
    gate.expectedExecutionVersion === undefined
  ) {
    throw new DeliveryPreconditionError(
      `current task evidence is not deliverable: ${gate.reasons.join('; ')}`
    )
  }

  const gitStatus = getGitStatus(task.projectPath)
  if (!gitStatus.isRepo)
    throw new DeliveryPreconditionError('task project is not a Git repository')
  const sourceBranch = getTaskBranchName(input.taskId)
  if (gitStatus.branch !== sourceBranch) {
    throw new DeliveryPreconditionError(
      `current branch is ${gitStatus.branch || '(detached)'}, expected ${sourceBranch}`
    )
  }
  if (target.baseBranch === sourceBranch) {
    throw new DeliveryPreconditionError(
      'baseBranch must differ from the task source branch',
      400
    )
  }

  const live = await captureWorkspaceSnapshot({
    workingDirectory: task.projectPath,
    baseCommit: task.baseCommit,
    runId: latest.runId,
    maxArtifactBytes: getRuntimeResourceLimits().taskMaxArtifactBytes
  })
  if (!live.snapshotId || !live.manifest.complete) {
    throw new DeliveryPreconditionError(
      `live workspace evidence is incomplete: ${live.manifest.errors.join('; ') || 'snapshot unavailable'}`
    )
  }
  if (live.snapshotId !== gate.expectedSnapshotId) {
    throw new DeliveryPreconditionError(
      'live workspace changed after verification/reviewer evidence; rerun the control-plane gates'
    )
  }
  const gitStatusAfter = getGitStatus(task.projectPath)
  if (
    !gitStatusAfter.isRepo ||
    gitStatusAfter.branch !== sourceBranch ||
    gitStatusAfter.headCommit.toLowerCase() !==
      live.manifest.headCommit.toLowerCase() ||
    gitStatusAfter.headCommit.toLowerCase() !==
      gitStatus.headCommit.toLowerCase() ||
    gitStatusAfter.isDirty !== gitStatus.isDirty ||
    gitStatusAfter.dirtyFiles !== gitStatus.dirtyFiles
  ) {
    throw new DeliveryPreconditionError(
      'Git branch, HEAD or dirty state changed while delivery evidence was captured'
    )
  }
  const taskAfterCapture = await sessionManager.getTask(input.taskId)
  if (
    !taskAfterCapture ||
    taskAfterCapture.updatedAt.getTime() !== task.updatedAt.getTime() ||
    taskAfterCapture.status !== task.status
  ) {
    throw new DeliveryPreconditionError(
      'task evidence changed while the delivery preview was captured; retry the preview'
    )
  }
  const profileAfterCapture = await resolveVerificationProfile(
    profileProjectPath,
    task.projectPath
  )
  if (
    profileAfterCapture.profileSha256 !== profile.profileSha256 ||
    profileAfterCapture.version !== profile.version
  ) {
    throw new DeliveryPreconditionError(
      'Verification Profile changed while the delivery preview was captured; rerun verification and review'
    )
  }

  const blockers: string[] = []
  if (gitStatusAfter.isDirty) {
    blockers.push(
      'task branch contains uncommitted changes; commit explicitly, then rerun verification/review before authorizing delivery'
    )
  }
  if (
    live.manifest.headCommit.toLowerCase() ===
    live.manifest.baseCommit.toLowerCase()
  ) {
    blockers.push('task branch has no committed change beyond baseCommit')
  }
  const publishability: DeliveryPublishability = {
    ready: blockers.length === 0,
    blockers
  }

  const title =
    input.title === undefined
      ? requireBoundedText(`[AI-Factory] ${task.name}`, 'title', 512)
      : requireBoundedText(input.title, 'title', 512)
  const body =
    input.body === undefined
      ? defaultDeliveryBody({
          task,
          target,
          sourceBranch,
          snapshotId: live.snapshotId,
          profileSha256: profile.profileSha256
        })
      : requireBoundedText(input.body, 'body', 100_000)
  const reviews = currentReviews(
    task,
    latest.runId,
    latest.version,
    live.snapshotId,
    gate.expectedGuidanceId,
    gate.enabledReviewers
  )
  const resultSha256 = (latest.verificationResults || [])
    .map((result) => result.resultSha256 || sha256(canonicalJson(result)))
    .sort(compareCodeUnits)
  const binding: DeliveryEvidenceBinding = {
    format: 'ai-factory-delivery-binding-v1',
    policyVersion: DELIVERY_POLICY_VERSION,
    mode: 'draft',
    authorizedActions: DELIVERY_ACTIONS,
    target,
    content: {
      titleSha256: sha256(title),
      bodySha256: sha256(body)
    },
    task: {
      id: task.id,
      status: task.status,
      updatedAt: task.updatedAt.toISOString(),
      finalPlanSha256: sha256(task.finalPlan?.content || ''),
      guidanceSnapshotId: gate.expectedGuidanceId || null
    },
    source: {
      branch: sourceBranch,
      baseCommit: live.manifest.baseCommit,
      headCommit: live.manifest.headCommit,
      snapshotId: live.snapshotId,
      workspaceManifestSha256: sha256(canonicalJson(live.manifest)),
      runId: latest.runId,
      executionVersion: latest.version,
      clean: !gitStatusAfter.isDirty
    },
    verification: {
      profileSha256: profile.profileSha256,
      profileVersion: profile.version,
      resultSha256
    },
    reviewers: reviews.map((review) => ({
      role: review.agent as 'B' | 'C',
      reviewId: review.id,
      reviewSha256: sha256(canonicalJson(review))
    })),
    publishability
  }
  const evidence = buildDeliveryEvidenceBundle(binding)
  return {
    target,
    title,
    body,
    evidence,
    evidenceSha256: evidence.integrity.evidenceSha256,
    publishability
  }
}

interface DeliveryRequestRow {
  id: string | number
  task_id: string | number
  run_id: string | number
  provider: DeliveryProvider
  delivery_mode: 'draft'
  repository: string
  base_branch: string
  source_branch: string
  source_base_commit: string
  source_head_commit: string
  source_snapshot_id: string
  execution_version: string | number
  title: string
  body: string
  evidence_bundle: string | DeliveryEvidenceBundle
  evidence_sha256: string
  state: DeliveryRequestState
  provider_delivery_id: string | null
  provider_delivery_url: string | null
  last_error: string | null
  created_by: string
  request_id: string
  created_at: Date | string
  updated_at: Date | string
}

function toDeliveryRequest(row: DeliveryRequestRow): DeliveryRequestRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    runId: String(row.run_id),
    target: {
      provider: row.provider,
      repository: row.repository,
      baseBranch: row.base_branch
    },
    mode: row.delivery_mode,
    sourceBranch: row.source_branch,
    sourceBaseCommit: row.source_base_commit,
    sourceHeadCommit: row.source_head_commit,
    sourceSnapshotId: row.source_snapshot_id,
    executionVersion: Number(row.execution_version),
    title: row.title,
    body: row.body,
    evidence: parseJson(row.evidence_bundle),
    evidenceSha256: row.evidence_sha256,
    state: row.state,
    ...(row.provider_delivery_id
      ? { providerDeliveryId: row.provider_delivery_id }
      : {}),
    ...(row.provider_delivery_url
      ? { providerDeliveryUrl: row.provider_delivery_url }
      : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdBy: row.created_by,
    requestId: row.request_id,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at)
  }
}

function deliveryRequestMatchesPrepared(
  request: DeliveryRequestRecord,
  prepared: PreparedDelivery
): boolean {
  const binding = prepared.evidence.binding
  return (
    request.taskId === binding.task.id &&
    request.runId === binding.source.runId &&
    request.evidenceSha256 === prepared.evidenceSha256 &&
    request.sourceSnapshotId === binding.source.snapshotId &&
    request.sourceHeadCommit === binding.source.headCommit &&
    request.sourceBaseCommit === binding.source.baseCommit &&
    request.sourceBranch === binding.source.branch &&
    request.executionVersion === binding.source.executionVersion &&
    canonicalJson(request.target) === canonicalJson(prepared.target) &&
    sha256(request.title) === binding.content.titleSha256 &&
    sha256(request.body) === binding.content.bodySha256
  )
}

export async function createDeliveryRequest(input: {
  taskId: string
  prepared: PreparedDelivery
  actorLabel: string
  requestId: string
}): Promise<DeliveryRequestRecord> {
  assertPreparedDeliveryIntegrity(input.prepared)
  const source = input.prepared.evidence.binding.source
  const id = await withTransaction(async (client) => {
    await assertLockedDeliveryEvidence(client, input.taskId, input.prepared)
    const result = await client.execute(
      `INSERT INTO task_delivery_requests
       (task_id, run_id, provider, delivery_mode, repository, base_branch, source_branch,
        source_base_commit, source_head_commit, source_snapshot_id, execution_version,
        title, body, evidence_bundle, evidence_sha256, state, created_by, request_id)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?, ?)
       ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
      [
        input.taskId,
        source.runId,
        input.prepared.target.provider,
        input.prepared.target.repository,
        input.prepared.target.baseBranch,
        source.branch,
        source.baseCommit,
        source.headCommit,
        source.snapshotId,
        source.executionVersion,
        input.prepared.title,
        input.prepared.body,
        canonicalJson(input.prepared.evidence),
        input.prepared.evidenceSha256,
        requireBoundedText(input.actorLabel, 'actorLabel', 255),
        requireBoundedText(input.requestId, 'requestId', 128)
      ]
    )
    const deliveryRequestId = String(result.insertId)
    await appendTaskAuditEventWithClient(client, {
      taskId: input.taskId,
      runId: source.runId,
      eventType: 'delivery.draft_prepared',
      actorType: 'human',
      requestId: input.requestId,
      payload: {
        deliveryRequestId,
        provider: input.prepared.target.provider,
        repository: input.prepared.target.repository,
        baseBranch: input.prepared.target.baseBranch,
        sourceBranch: source.branch,
        sourceHeadCommit: source.headCommit,
        sourceSnapshotId: source.snapshotId,
        evidenceSha256: input.prepared.evidenceSha256,
        publishable: input.prepared.publishability.ready,
        mode: 'draft',
        externalWritePerformed: false
      }
    })
    return deliveryRequestId
  })
  const created = await getDeliveryRequest(id)
  if (!created)
    throw new Error(`delivery request ${id} disappeared after insertion`)
  return created
}

export async function getDeliveryRequest(
  id: string
): Promise<DeliveryRequestRecord | undefined> {
  const row = await queryOne<DeliveryRequestRow>(
    'SELECT * FROM task_delivery_requests WHERE id = ?',
    [id]
  )
  return row ? toDeliveryRequest(row) : undefined
}

export async function listTaskDeliveryRequests(
  taskId: string
): Promise<DeliveryRequestRecord[]> {
  const rows = await query<DeliveryRequestRow>(
    'SELECT * FROM task_delivery_requests WHERE task_id = ? ORDER BY id DESC',
    [taskId]
  )
  return rows.map(toDeliveryRequest)
}

interface DeliveryAuthorizationRow {
  id: string | number
  delivery_request_id: string | number
  task_id: string | number
  actor_label: string
  request_id: string
  policy_version: string
  risk_acknowledged: boolean | number
  reason: string
  authorized_actions: string | DeliveryAction[]
  evidence_sha256: string
  source_snapshot_id: string
  source_head_commit: string
  source_branch: string
  expires_at: Date | string
  consumed_at: Date | string | null
  revoked_at: Date | string | null
  created_at: Date | string
}

function toDeliveryAuthorization(
  row: DeliveryAuthorizationRow
): DeliveryAuthorizationRecord {
  return {
    id: String(row.id),
    deliveryRequestId: String(row.delivery_request_id),
    taskId: String(row.task_id),
    actorLabel: row.actor_label,
    requestId: row.request_id,
    policyVersion: row.policy_version,
    riskAcknowledged: Boolean(row.risk_acknowledged),
    reason: row.reason,
    authorizedActions: parseJson(row.authorized_actions),
    evidenceSha256: row.evidence_sha256,
    sourceSnapshotId: row.source_snapshot_id,
    sourceHeadCommit: row.source_head_commit,
    sourceBranch: row.source_branch,
    expiresAt: new Date(row.expires_at),
    ...(row.consumed_at ? { consumedAt: new Date(row.consumed_at) } : {}),
    ...(row.revoked_at ? { revokedAt: new Date(row.revoked_at) } : {}),
    createdAt: new Date(row.created_at)
  }
}

export async function authorizeDeliveryRequest(input: {
  deliveryRequest: DeliveryRequestRecord
  current: PreparedDelivery
  actorLabel: string
  requestId: string
  reason: string
  riskAcknowledged: boolean
  expiresAt: Date
  now?: Date
}): Promise<DeliveryAuthorizationRecord> {
  assertPreparedDeliveryIntegrity(input.current)
  const now = input.now ?? new Date()
  if (input.riskAcknowledged !== true) {
    throw new DeliveryPreconditionError(
      'riskAcknowledged=true is required for external writes',
      400
    )
  }
  if (!input.current.publishability.ready) {
    throw new DeliveryPreconditionError(
      `delivery is not publishable: ${input.current.publishability.blockers.join('; ')}`
    )
  }
  if (
    input.deliveryRequest.evidenceSha256 !== input.current.evidenceSha256 ||
    input.deliveryRequest.sourceSnapshotId !==
      input.current.evidence.binding.source.snapshotId ||
    input.deliveryRequest.sourceHeadCommit !==
      input.current.evidence.binding.source.headCommit ||
    input.deliveryRequest.sourceBranch !==
      input.current.evidence.binding.source.branch
  ) {
    throw new DeliveryPreconditionError(
      'delivery request drifted from current task evidence; prepare a new request'
    )
  }
  const expiresAtMs = input.expiresAt.getTime()
  if (
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs < now.getTime() + 60_000 ||
    expiresAtMs > now.getTime() + 24 * 60 * 60 * 1000
  ) {
    throw new DeliveryPreconditionError(
      'expiresAt must be between 1 minute and 24 hours in the future',
      400
    )
  }
  const reason = requireBoundedText(input.reason, 'reason', 1000)
  const actorLabel = requireBoundedText(input.actorLabel, 'actorLabel', 255)
  const requestId = requireBoundedText(input.requestId, 'requestId', 128)
  const authorizationId = await withTransaction(async (client) => {
    await assertLockedDeliveryEvidence(
      client,
      input.deliveryRequest.taskId,
      input.current
    )
    const locked = await client.queryOne<DeliveryRequestRow>(
      'SELECT * FROM task_delivery_requests WHERE id = ? FOR UPDATE',
      [input.deliveryRequest.id]
    )
    if (!locked)
      throw new DeliveryPreconditionError('delivery request not found', 404)
    if (!['prepared', 'authorized'].includes(locked.state)) {
      throw new DeliveryPreconditionError(
        `delivery request is already ${locked.state}`
      )
    }
    const lockedRequest = toDeliveryRequest(locked)
    if (!deliveryRequestMatchesPrepared(lockedRequest, input.current)) {
      throw new DeliveryPreconditionError(
        'delivery request evidence changed before authorization'
      )
    }
    await client.execute(
      `UPDATE task_delivery_authorizations
       SET revoked_at = UTC_TIMESTAMP(3)
       WHERE delivery_request_id = ? AND consumed_at IS NULL AND revoked_at IS NULL`,
      [input.deliveryRequest.id]
    )
    const result = await client.execute(
      `INSERT INTO task_delivery_authorizations
       (delivery_request_id, task_id, actor_type, actor_label, request_id, policy_version,
        risk_acknowledged, reason, authorized_actions, evidence_sha256, source_snapshot_id,
        source_head_commit, source_branch, expires_at)
       VALUES (?, ?, 'human', ?, ?, ?, TRUE, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.deliveryRequest.id,
        input.deliveryRequest.taskId,
        actorLabel,
        requestId,
        DELIVERY_POLICY_VERSION,
        reason,
        canonicalJson(DELIVERY_ACTIONS),
        input.current.evidenceSha256,
        input.current.evidence.binding.source.snapshotId,
        input.current.evidence.binding.source.headCommit,
        input.current.evidence.binding.source.branch,
        input.expiresAt
      ]
    )
    const id = String(result.insertId)
    await client.execute(
      "UPDATE task_delivery_requests SET state = 'authorized', last_error = NULL WHERE id = ?",
      [input.deliveryRequest.id]
    )
    await appendTaskAuditEventWithClient(client, {
      taskId: input.deliveryRequest.taskId,
      runId: input.deliveryRequest.runId,
      eventType: 'delivery.external_write_authorized',
      actorType: 'human',
      requestId,
      payload: {
        deliveryRequestId: input.deliveryRequest.id,
        deliveryAuthorizationId: id,
        actorLabel,
        reasonSha256: sha256(reason),
        policyVersion: DELIVERY_POLICY_VERSION,
        riskAcknowledged: true,
        authorizedActions: DELIVERY_ACTIONS,
        mode: 'draft',
        evidenceSha256: input.current.evidenceSha256,
        sourceSnapshotId: input.current.evidence.binding.source.snapshotId,
        sourceHeadCommit: input.current.evidence.binding.source.headCommit,
        sourceBranch: input.current.evidence.binding.source.branch,
        expiresAt: input.expiresAt,
        externalWritePerformed: false
      }
    })
    return id
  })
  const row = await queryOne<DeliveryAuthorizationRow>(
    'SELECT * FROM task_delivery_authorizations WHERE id = ?',
    [authorizationId]
  )
  if (!row)
    throw new Error(
      `delivery authorization ${authorizationId} disappeared after insertion`
    )
  return toDeliveryAuthorization(row)
}

export async function listDeliveryAuthorizations(
  deliveryRequestId: string
): Promise<DeliveryAuthorizationRecord[]> {
  const rows = await query<DeliveryAuthorizationRow>(
    'SELECT * FROM task_delivery_authorizations WHERE delivery_request_id = ? ORDER BY id DESC',
    [deliveryRequestId]
  )
  return rows.map(toDeliveryAuthorization)
}

/**
 * Fail-closed kill switch for the external delivery boundary.
 *
 * The optional candidate is deliberately typed as `unknown` and is never inspected or invoked.
 * Keeping this pure rejection boundary makes accidental adapter wiring fail deterministically while
 * `operations.publish=false`. A future external adapter must replace it only together with the
 * database-backed claim/outbox protocol documented in `docs/SCM-DRAFT-DELIVERY.md`.
 */
export function rejectExternalDraftDelivery(
  _candidateAdapter?: unknown
): never {
  throw new DeliveryPreconditionError(
    EXTERNAL_DRAFT_DELIVERY_DISABLED_MESSAGE,
    501
  )
}
