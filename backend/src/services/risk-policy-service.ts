import { createHash } from 'crypto'
import { query, queryOne, withTransaction, type DbClient } from '../db.js'
import type { TaskPathPolicy } from '../types/session.js'
import { resolveVerificationProfileWithClient } from './verification-baseline-service.js'
import { getRuntimeResourceLimits } from './resource-governor.js'

export interface RiskPolicyDefinition {
  repositoryAllow: string[]
  repositoryDeny: string[]
  protectedPaths: string[]
  maxDirectChangedFiles: number
  maxDirectChangedBytes: number
  minVerificationCommands: number
  disallowVerificationWaiver: boolean
  requireScopedPaths: boolean
  maxEstimatedCostUsd: number
  maxWallClockMs: number
  maxArtifactBytes: number
}

export interface StoredRiskPolicy {
  id: string
  version: number
  policy: RiskPolicyDefinition
  policySha256: string
  createdBy: string
  createdAt: Date
}

export interface TaskRiskContext {
  expectedPaths: string[]
  expectedChangedFiles: number
  expectedChangedBytes: number
}

export interface RiskPolicyInput {
  repositoryPath?: string
  pathPolicy: TaskPathPolicy
  riskContext: TaskRiskContext
  verificationCommandCount: number
  hasVerificationWaiver: boolean
  budget: {
    estimatedCostUsd: number
    wallClockMs: number
    artifactBytes: number
  }
  requestedDirectExecution: boolean
}

export interface RiskPolicyDecision {
  policyVersion: number
  policySha256: string
  inputSha256: string
  riskLevel: 'low' | 'medium' | 'high'
  requestedDirectExecution: boolean
  directExecutionAllowed: boolean
  reasons: string[]
  inputs: RiskPolicyInput
}

export class DirectExecutionPolicyDeniedError extends Error {
  readonly statusCode = 409

  constructor(
    public readonly policyVersion: number,
    public readonly reasons: string[]
  ) {
    super(`风险策略 v${policyVersion} 要求人工批准：${reasons.join('；')}`)
    this.name = 'DirectExecutionPolicyDeniedError'
  }
}

export interface TaskTemplatePayload {
  name?: string
  description?: string
  requirement: string
  projectName?: string
  projectPath?: string
  branch?: string
  pathPolicy?: TaskPathPolicy
  riskContext?: TaskRiskContext
  ultracode?: boolean
  workflow?: boolean
  workspaceMode?: 'strict_branch' | 'worktree'
}

export interface TaskTemplateRecord {
  id: string
  name: string
  description?: string
  template: TaskTemplatePayload
  version: number
  enabled: boolean
  builtIn: boolean
  createdBy: string
  createdAt: Date
  updatedAt: Date
}

interface PolicyRow {
  id: string | number
  version: string | number
  policy_json: string | RiskPolicyDefinition
  policy_sha256: string
  created_by: string
  created_at: Date | string
}

interface TemplateRow {
  id: string | number
  name: string
  description: string | null
  template_json: string | TaskTemplatePayload
  version: string | number
  enabled: boolean | number
  built_in: boolean | number
  created_by: string
  created_at: Date | string
  updated_at: Date | string
}

export const DEFAULT_RISK_POLICY: RiskPolicyDefinition = {
  repositoryAllow: [],
  repositoryDeny: [],
  protectedPaths: [
    '.git/**',
    '.github/**',
    '.env*',
    '**/.env*',
    '**/*secret*',
    'backend/schema/**',
    'migrations/**',
    'infra/**',
    'infrastructure/**',
    'terraform/**'
  ],
  maxDirectChangedFiles: 50,
  maxDirectChangedBytes: 2 * 1024 * 1024,
  minVerificationCommands: 1,
  disallowVerificationWaiver: true,
  requireScopedPaths: true,
  // Match the default task hard-budget envelope. Operators can lower these limits by saving a
  // new policy version; a fresh installation must not make the explicitly confirmed direct mode
  // impossible solely because its policy defaults contradict its runtime defaults.
  maxEstimatedCostUsd: 100,
  maxWallClockMs: 4 * 60 * 60 * 1000,
  maxArtifactBytes: 256 * 1024 * 1024
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => [key, canonicalize(child)])
  )
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}

export function sha256Json(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')
}

function parseJson<T>(value: string | T): T {
  return typeof value === 'string' ? (JSON.parse(value) as T) : value
}

function normalizePath(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/{2,}/g, '/')
}

function globRegex(pattern: string): RegExp {
  let source = '^'
  const normalized = normalizePath(pattern)
  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index]
    if (character === '*' && normalized[index + 1] === '*') {
      source += '.*'
      index += 1
    } else if (character === '*') source += '[^/]*'
    else if (character === '?') source += '[^/]'
    else source += character.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')
  }
  return new RegExp(`${source}$`, process.platform === 'win32' ? 'i' : '')
}

function matches(pattern: string, value: string): boolean {
  return globRegex(pattern).test(normalizePath(value))
}

function fixedPrefix(pattern: string): string {
  return normalizePath(pattern).split(/[*?]/, 1)[0].replace(/\/$/, '')
}

function patternsMayIntersect(
  expected: string,
  protectedPattern: string
): boolean {
  const expectedNormalized = normalizePath(expected)
  const protectedNormalized = normalizePath(protectedPattern)
  if (!/[*?]/.test(expectedNormalized))
    return matches(protectedNormalized, expectedNormalized)
  const expectedPrefix = fixedPrefix(expectedNormalized)
  const protectedPrefix = fixedPrefix(protectedNormalized)
  if (!expectedPrefix || !protectedPrefix || expectedNormalized === '**')
    return true
  return (
    protectedPrefix === expectedPrefix ||
    protectedPrefix.startsWith(`${expectedPrefix}/`) ||
    expectedPrefix.startsWith(`${protectedPrefix}/`)
  )
}

function patternIsWithinAllowedScope(
  expected: string,
  allowed: string
): boolean {
  const expectedNormalized = normalizePath(expected)
  const allowedNormalized = normalizePath(allowed)
  if (expectedNormalized === allowedNormalized) return true
  if (!/[*?]/.test(expectedNormalized))
    return matches(allowedNormalized, expectedNormalized)
  const allowedPrefix = fixedPrefix(allowedNormalized)
  const expectedPrefix = fixedPrefix(expectedNormalized)
  return Boolean(
    allowedPrefix &&
    expectedPrefix.startsWith(`${allowedPrefix}/`) &&
    allowedNormalized.endsWith('/**')
  )
}

export function getRiskPolicyValidationError(policy: unknown): string | null {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    return 'policy must be an object'
  }
  const candidate = policy as Record<string, unknown>
  const arrays: Array<[string, string[]]> = [
    ['repositoryAllow', candidate.repositoryAllow as string[]],
    ['repositoryDeny', candidate.repositoryDeny as string[]],
    ['protectedPaths', candidate.protectedPaths as string[]]
  ]
  for (const [name, values] of arrays) {
    if (
      !Array.isArray(values) ||
      values.length > 200 ||
      values.some(
        (value) =>
          typeof value !== 'string' ||
          !value.trim() ||
          value.length > 500 ||
          value.includes('\0')
      )
    ) {
      return `${name} must contain 0-200 non-empty patterns of at most 500 characters`
    }
  }
  for (const name of ['disallowVerificationWaiver', 'requireScopedPaths']) {
    if (typeof candidate[name] !== 'boolean') return `${name} must be boolean`
  }
  for (const name of [
    'maxDirectChangedFiles',
    'maxDirectChangedBytes',
    'minVerificationCommands',
    'maxEstimatedCostUsd',
    'maxWallClockMs',
    'maxArtifactBytes'
  ]) {
    const value = candidate[name]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return `${name} must be a non-negative finite number`
    }
  }
  for (const name of [
    'maxDirectChangedFiles',
    'maxDirectChangedBytes',
    'minVerificationCommands',
    'maxWallClockMs',
    'maxArtifactBytes'
  ]) {
    if (!Number.isSafeInteger(candidate[name]))
      return `${name} must be a safe integer`
  }
  return null
}

export function evaluateRiskPolicy(
  stored: Pick<StoredRiskPolicy, 'version' | 'policy' | 'policySha256'>,
  input: RiskPolicyInput
): RiskPolicyDecision {
  const high: string[] = []
  const medium: string[] = []
  const policy = stored.policy
  const repository = input.repositoryPath
    ? normalizePath(input.repositoryPath)
    : ''

  if (!repository) high.push('未绑定可验证的 Git 仓库')
  if (
    repository &&
    policy.repositoryDeny.some((pattern) => matches(pattern, repository))
  ) {
    high.push('仓库命中禁止直接执行规则')
  }
  if (
    repository &&
    policy.repositoryAllow.length > 0 &&
    !policy.repositoryAllow.some((pattern) => matches(pattern, repository))
  ) {
    high.push('仓库不在直接执行允许列表')
  }
  if (policy.requireScopedPaths && input.pathPolicy.allow.length === 0) {
    high.push('未配置非空 allow 路径，实际写入范围不受约束')
  }
  if (
    policy.requireScopedPaths &&
    input.riskContext.expectedPaths.length === 0
  ) {
    high.push('未声明预期变更路径，无法评估直接执行作用域')
  }
  const expectedOutsideAllow = input.riskContext.expectedPaths.filter(
    (expected) =>
      input.pathPolicy.allow.length > 0 &&
      !input.pathPolicy.allow.some((allowed) =>
        patternIsWithinAllowedScope(expected, allowed)
      )
  )
  if (expectedOutsideAllow.length > 0) {
    high.push(
      `预期变更路径不在强制 allow 作用域内：${expectedOutsideAllow.join(', ')}`
    )
  }
  const activeProtectedPaths = policy.protectedPaths.filter(
    (protectedPattern) =>
      !input.pathPolicy.deny.some(
        (denied) => normalizePath(denied) === normalizePath(protectedPattern)
      )
  )
  const enforcedScopes = [
    ...new Set([...input.pathPolicy.allow, ...input.riskContext.expectedPaths])
  ]
  const protectedMatches = enforcedScopes.filter((scope) =>
    activeProtectedPaths.some((protectedPattern) =>
      patternsMayIntersect(scope, protectedPattern)
    )
  )
  if (protectedMatches.length > 0) {
    high.push(`预期变更路径覆盖受保护区域：${protectedMatches.join(', ')}`)
  }
  const deniedExpected = input.riskContext.expectedPaths.filter((expected) =>
    input.pathPolicy.deny.some((deny) =>
      patternIsWithinAllowedScope(expected, deny)
    )
  )
  if (deniedExpected.length > 0)
    high.push(`预期变更与 deny 路径冲突：${deniedExpected.join(', ')}`)
  if (input.riskContext.expectedChangedFiles > policy.maxDirectChangedFiles) {
    high.push(
      `预计变更 ${input.riskContext.expectedChangedFiles} 个文件，超过直接执行上限 ${policy.maxDirectChangedFiles}`
    )
  } else if (
    input.riskContext.expectedChangedFiles >
    policy.maxDirectChangedFiles * 0.7
  ) {
    medium.push('预计变更文件数接近直接执行上限')
  }
  if (input.riskContext.expectedChangedBytes > policy.maxDirectChangedBytes) {
    high.push('预计变更字节数超过直接执行上限')
  }
  if (input.verificationCommandCount < policy.minVerificationCommands) {
    high.push('Verification Profile 覆盖不足')
  }
  if (policy.disallowVerificationWaiver && input.hasVerificationWaiver) {
    high.push('验证豁免任务不得直接执行')
  }
  if (input.budget.estimatedCostUsd > policy.maxEstimatedCostUsd)
    high.push('预估费用预算超过直接执行上限')
  if (input.budget.wallClockMs > policy.maxWallClockMs)
    high.push('运行时长预算超过直接执行上限')
  if (input.budget.artifactBytes > policy.maxArtifactBytes)
    high.push('artifact 预算超过直接执行上限')

  const riskLevel: RiskPolicyDecision['riskLevel'] = high.length
    ? 'high'
    : medium.length
      ? 'medium'
      : 'low'
  const reasons = high.length
    ? high
    : medium.length
      ? medium
      : ['未命中高风险策略，直接执行仍需用户逐任务确认']
  return {
    policyVersion: stored.version,
    policySha256: stored.policySha256,
    inputSha256: sha256Json(input),
    riskLevel,
    requestedDirectExecution: input.requestedDirectExecution,
    directExecutionAllowed: high.length === 0,
    reasons,
    inputs: input
  }
}

export function normalizeTaskRiskContext(value: unknown): TaskRiskContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('riskContext must be an object')
  }
  const record = value as Record<string, unknown>
  if (
    !Array.isArray(record.expectedPaths) ||
    record.expectedPaths.length > 100
  ) {
    throw new Error(
      'riskContext.expectedPaths must contain at most 100 repository-relative patterns'
    )
  }
  const expectedPaths = record.expectedPaths.map((path) => {
    if (typeof path !== 'string' || !path.trim() || path.length > 500) {
      throw new Error('riskContext.expectedPaths contains an invalid pattern')
    }
    const normalized = normalizePath(path)
    if (
      normalized.startsWith('/') ||
      /^[a-zA-Z]:\//.test(normalized) ||
      normalized.split('/').includes('..') ||
      normalized.includes('\0')
    ) {
      throw new Error(
        'riskContext.expectedPaths must be repository-relative and cannot contain ..'
      )
    }
    return normalized
  })
  const expectedChangedFiles = Number(record.expectedChangedFiles)
  const expectedChangedBytes = Number(record.expectedChangedBytes)
  if (
    !Number.isInteger(expectedChangedFiles) ||
    expectedChangedFiles < 0 ||
    expectedChangedFiles > 1_000_000
  ) {
    throw new Error(
      'riskContext.expectedChangedFiles must be an integer between 0 and 1000000'
    )
  }
  if (
    !Number.isSafeInteger(expectedChangedBytes) ||
    expectedChangedBytes < 0 ||
    expectedChangedBytes > 10 * 1024 ** 4
  ) {
    throw new Error(
      'riskContext.expectedChangedBytes is outside the supported range'
    )
  }
  return {
    expectedPaths: [...new Set(expectedPaths)],
    expectedChangedFiles,
    expectedChangedBytes
  }
}

function toPolicy(row: PolicyRow): StoredRiskPolicy {
  const policy = parseJson(row.policy_json)
  const invalid = getRiskPolicyValidationError(policy)
  if (invalid) throw new Error(`Persisted risk policy is invalid: ${invalid}`)
  if (sha256Json(policy) !== row.policy_sha256) {
    throw new Error('Persisted risk policy hash does not match its contents')
  }
  return {
    id: String(row.id),
    version: Number(row.version),
    policy: policy as RiskPolicyDefinition,
    policySha256: row.policy_sha256,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at)
  }
}

export async function getActiveRiskPolicy(): Promise<StoredRiskPolicy> {
  const existing = await queryOne<PolicyRow>(
    'SELECT * FROM risk_policy_versions WHERE active = 1 ORDER BY version DESC LIMIT 1'
  )
  if (existing) return toPolicy(existing)
  return withTransaction(async (client) => {
    const locked = await client.queryOne<PolicyRow>(
      'SELECT * FROM risk_policy_versions WHERE active = 1 ORDER BY version DESC LIMIT 1 FOR UPDATE'
    )
    if (locked) return toPolicy(locked)
    const max = await client.queryOne<{ next_version: string | number }>(
      'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM risk_policy_versions FOR UPDATE'
    )
    const version = Number(max?.next_version || 1)
    const hash = sha256Json(DEFAULT_RISK_POLICY)
    const result = await client.execute(
      `INSERT INTO risk_policy_versions
       (version, policy_json, policy_sha256, active, created_by) VALUES (?, ?, ?, 1, 'system')`,
      [version, canonicalJson(DEFAULT_RISK_POLICY), hash]
    )
    return {
      id: String(result.insertId),
      version,
      policy: DEFAULT_RISK_POLICY,
      policySha256: hash,
      createdBy: 'system',
      createdAt: new Date()
    }
  })
}

export async function saveRiskPolicy(
  policy: RiskPolicyDefinition,
  actor: string
): Promise<StoredRiskPolicy> {
  const invalid = getRiskPolicyValidationError(policy)
  if (invalid) throw new Error(invalid)
  return withTransaction(async (client) => {
    const activationTargetSha256 = createHash('sha256')
      .update('risk-policy', 'utf8')
      .digest('hex')
    // Use the same target lock order as pack activation. This prevents an authorized direct save
    // from crossing a pack commit and leaving both the resource and activation claiming victory.
    await client.query(
      `SELECT id FROM governance_pack_activations
        WHERE target_kind = 'global' AND target_key_sha256 = ?
          AND target_key = 'risk-policy' AND active = 1 FOR UPDATE`,
      [activationTargetSha256]
    )
    const max = await client.queryOne<{ next_version: string | number }>(
      'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM risk_policy_versions FOR UPDATE'
    )
    const version = Number(max?.next_version || 1)
    const hash = sha256Json(policy)
    await client.execute(
      'UPDATE risk_policy_versions SET active = 0 WHERE active = 1'
    )
    const result = await client.execute(
      `INSERT INTO risk_policy_versions
       (version, policy_json, policy_sha256, active, created_by) VALUES (?, ?, ?, 1, ?)`,
      [version, canonicalJson(policy), hash, actor]
    )
    // A direct local policy save supersedes, but never deletes, the pack activation audit. Keep
    // this in the same transaction so `active` cannot claim a pack still owns a changed gate.
    await client.execute(
      `UPDATE governance_pack_activations
          SET active = 0, superseded_at = UTC_TIMESTAMP(3)
        WHERE target_kind = 'global' AND target_key_sha256 = ?
          AND target_key = 'risk-policy' AND active = 1`,
      [activationTargetSha256]
    )
    return {
      id: String(result.insertId),
      version,
      policy,
      policySha256: hash,
      createdBy: actor,
      createdAt: new Date()
    }
  })
}

export async function recordTaskPolicyDecisionWithClient(
  client: DbClient,
  taskId: string,
  stage: 'creation' | 'pre_execution' | 'post_execution',
  decision: RiskPolicyDecision,
  requestId: string,
  templateId?: string,
  creationDurationMs?: number
): Promise<string> {
  const result = await client.execute(
    `INSERT INTO task_policy_decisions
     (task_id, stage, policy_version, policy_sha256, input_sha256, risk_level,
      requested_direct_execution, direct_execution_allowed, reasons, inputs, request_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      taskId,
      stage,
      decision.policyVersion,
      decision.policySha256,
      decision.inputSha256,
      decision.riskLevel,
      decision.requestedDirectExecution ? 1 : 0,
      decision.directExecutionAllowed ? 1 : 0,
      JSON.stringify(decision.reasons),
      canonicalJson(decision.inputs),
      requestId
    ]
  )
  if (stage === 'creation') {
    await client.execute(
      `INSERT INTO task_creation_metrics (task_id, template_id, creation_duration_ms)
       VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE template_id = VALUES(template_id),
       creation_duration_ms = VALUES(creation_duration_ms)`,
      [taskId, templateId || null, creationDurationMs ?? null]
    )
  }
  return String(result.insertId)
}

/** Re-evaluate the persisted creation inputs against the currently active policy at write admission. */
export async function enforceDirectExecutionPolicyWithClient(
  client: DbClient,
  taskId: string,
  requestId: string,
  expectedPlanSha256?: string
): Promise<RiskPolicyDecision | undefined> {
  const [policyRow, inputRow, taskRow] = await Promise.all([
    client.queryOne<PolicyRow>(
      'SELECT * FROM risk_policy_versions WHERE active = 1 ORDER BY version DESC LIMIT 1 FOR UPDATE'
    ),
    client.queryOne<{ inputs: string | RiskPolicyInput; input_sha256: string }>(
      `SELECT inputs, input_sha256 FROM task_policy_decisions
       WHERE task_id = ? AND stage IN ('creation', 'pre_execution')
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [taskId]
    ),
    client.queryOne<{
      project_path: string | null
      source_project_path: string | null
      path_policy: string | TaskPathPolicy | null
      verification_waiver: unknown
    }>(
      `SELECT project_path, source_project_path, path_policy, verification_waiver
       FROM tasks WHERE id = ? FOR UPDATE`,
      [taskId]
    )
  ])
  if (!policyRow || !inputRow || !taskRow) {
    // Upgrade compatibility is intentionally narrow: an already-authorized legacy task may
    // continue only when its persisted grant is bound to the exact current plan. This does not
    // create a new grant and cannot turn an old consent or imported history into write authority.
    if (expectedPlanSha256) {
      const legacyGrant = await client.queryOne<{ id: string | number }>(
        `SELECT id FROM task_authorizations
         WHERE task_id = ? AND authorization_type = 'direct_execution_plan_grant'
           AND plan_sha256 = ? AND risk_acknowledged = 1
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [taskId, expectedPlanSha256]
      )
      if (legacyGrant) return undefined
    }
    throw new DirectExecutionPolicyDeniedError(0, [
      '任务缺少可复算的版本化风险策略证据'
    ])
  }
  const input = parseJson<RiskPolicyInput>(inputRow.inputs)
  if (sha256Json(input) !== inputRow.input_sha256) {
    throw new DirectExecutionPolicyDeniedError(0, [
      '任务风险策略输入证据已损坏，无法复算'
    ])
  }
  let pathPolicy: TaskPathPolicy
  try {
    pathPolicy = taskRow.path_policy
      ? parseJson<TaskPathPolicy>(taskRow.path_policy)
      : { allow: [], deny: [] }
    if (
      !Array.isArray(pathPolicy.allow) ||
      !Array.isArray(pathPolicy.deny) ||
      [...pathPolicy.allow, ...pathPolicy.deny].some(
        (value) => typeof value !== 'string'
      )
    ) {
      throw new Error('invalid path policy')
    }
  } catch {
    throw new DirectExecutionPolicyDeniedError(0, [
      '任务当前路径策略已损坏，无法复算'
    ])
  }
  const repositoryPath =
    taskRow.source_project_path || taskRow.project_path || undefined
  let verificationCommandCount = 0
  if (repositoryPath) {
    try {
      const profile = await resolveVerificationProfileWithClient(
        client,
        repositoryPath,
        taskRow.project_path || repositoryPath
      )
      verificationCommandCount = profile.commands.filter(
        (command) => command.required !== false
      ).length
    } catch {
      throw new DirectExecutionPolicyDeniedError(0, [
        '任务当前 Verification Profile 已损坏，无法复算'
      ])
    }
  }
  const budgetRow = await client.queryOne<{
    max_estimated_cost_usd: string | number
    max_wall_clock_ms: string | number
    max_artifact_bytes: string | number
  }>(
    `SELECT max_estimated_cost_usd, max_wall_clock_ms, max_artifact_bytes
     FROM task_resource_budgets WHERE task_id = ? FOR SHARE`,
    [taskId]
  )
  const runtimeLimits = getRuntimeResourceLimits()
  const decision = evaluateRiskPolicy(toPolicy(policyRow), {
    ...input,
    repositoryPath,
    pathPolicy,
    verificationCommandCount,
    hasVerificationWaiver: taskRow.verification_waiver !== null,
    budget: budgetRow
      ? {
          estimatedCostUsd: Number(budgetRow.max_estimated_cost_usd),
          wallClockMs: Number(budgetRow.max_wall_clock_ms),
          artifactBytes: Number(budgetRow.max_artifact_bytes)
        }
      : {
          estimatedCostUsd: runtimeLimits.taskMaxEstimatedCostUsd,
          wallClockMs: runtimeLimits.taskMaxWallClockMs,
          artifactBytes: runtimeLimits.taskMaxArtifactBytes
        },
    requestedDirectExecution: true
  })
  await recordTaskPolicyDecisionWithClient(
    client,
    taskId,
    'pre_execution',
    decision,
    requestId
  )
  if (!decision.directExecutionAllowed) {
    throw new DirectExecutionPolicyDeniedError(
      decision.policyVersion,
      decision.reasons
    )
  }
  return decision
}

export async function listTaskPolicyDecisions(
  taskId: string
): Promise<Array<Record<string, unknown>>> {
  const rows = await query<Record<string, unknown> & { id: string | number }>(
    'SELECT * FROM task_policy_decisions WHERE task_id = ? ORDER BY id ASC',
    [taskId]
  )
  return rows.map((row) => ({ ...row, id: String(row.id) }))
}

/**
 * Re-evaluate a direct-execution task against observed workspace size before reviewer calls.
 * Path enforcement stays in the workspace gate; this closes the gap between user estimates and
 * the actual number/bytes of captured changes.
 */
export async function evaluateObservedDirectExecutionRisk(input: {
  taskId: string
  requestId: string
  changedPaths: readonly string[]
  changedBytes: number
  verificationCommandCount: number
  hasVerificationWaiver: boolean
}): Promise<RiskPolicyDecision | null> {
  if (
    !Number.isSafeInteger(input.changedBytes) ||
    input.changedBytes < 0 ||
    !Number.isSafeInteger(input.verificationCommandCount) ||
    input.verificationCommandCount < 0 ||
    !input.changedPaths.every((path) => typeof path === 'string')
  ) {
    throw new Error('Observed workspace risk evidence is invalid')
  }
  return withTransaction(async (client) => {
    const task = await client.queryOne<{
      auto_execute: string | number | boolean
    }>('SELECT auto_execute FROM tasks WHERE id = ? FOR UPDATE', [input.taskId])
    if (!task) throw new Error(`Task ${input.taskId} not found`)
    if (!Number(task.auto_execute)) return null
    const [policyRow, latest] = await Promise.all([
      client.queryOne<PolicyRow>(
        'SELECT * FROM risk_policy_versions WHERE active = 1 ORDER BY version DESC LIMIT 1 FOR UPDATE'
      ),
      client.queryOne<{
        inputs: string | RiskPolicyInput
        input_sha256: string
      }>(
        `SELECT inputs, input_sha256 FROM task_policy_decisions
         WHERE task_id = ? AND stage IN ('creation', 'pre_execution')
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [input.taskId]
      )
    ])
    if (!policyRow || !latest) {
      throw new DirectExecutionPolicyDeniedError(0, [
        '任务缺少可复算的版本化风险策略证据'
      ])
    }
    const persisted = parseJson<RiskPolicyInput>(latest.inputs)
    if (sha256Json(persisted) !== latest.input_sha256) {
      throw new DirectExecutionPolicyDeniedError(0, [
        '任务风险策略输入证据已损坏，无法复算'
      ])
    }
    const decision = evaluateRiskPolicy(toPolicy(policyRow), {
      ...persisted,
      riskContext: {
        expectedPaths: [...new Set(input.changedPaths.map(normalizePath))],
        expectedChangedFiles: new Set(input.changedPaths.map(normalizePath))
          .size,
        expectedChangedBytes: input.changedBytes
      },
      verificationCommandCount: input.verificationCommandCount,
      hasVerificationWaiver: input.hasVerificationWaiver,
      requestedDirectExecution: true
    })
    await recordTaskPolicyDecisionWithClient(
      client,
      input.taskId,
      'post_execution',
      decision,
      input.requestId
    )
    return decision
  })
}

function sanitizeString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

export function sanitizeTaskTemplate(value: unknown): TaskTemplatePayload {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('template must be an object')
  const input = value as Record<string, unknown>
  const requirement = sanitizeString(input.requirement, 100_000)
  if (!requirement) throw new Error('template.requirement is required')
  const pathPolicy = input.pathPolicy as TaskPathPolicy | undefined
  const riskContext = input.riskContext as TaskRiskContext | undefined
  const workspaceMode =
    input.workspaceMode === 'worktree' ? 'worktree' : 'strict_branch'
  const safe: TaskTemplatePayload = {
    requirement,
    workspaceMode,
    ...(sanitizeString(input.name, 200)
      ? { name: sanitizeString(input.name, 200) }
      : {}),
    ...(sanitizeString(input.description, 20_000)
      ? { description: sanitizeString(input.description, 20_000) }
      : {}),
    ...(sanitizeString(input.projectName, 200)
      ? { projectName: sanitizeString(input.projectName, 200) }
      : {}),
    ...(sanitizeString(input.projectPath, 2000)
      ? { projectPath: sanitizeString(input.projectPath, 2000) }
      : {}),
    ...(sanitizeString(input.branch, 255)
      ? { branch: sanitizeString(input.branch, 255) }
      : {}),
    ultracode: input.ultracode === true,
    workflow: input.workflow === true
  }
  if (pathPolicy) {
    safe.pathPolicy = {
      allow: Array.isArray(pathPolicy.allow)
        ? pathPolicy.allow
            .filter((item) => typeof item === 'string')
            .slice(0, 50)
        : [],
      deny: Array.isArray(pathPolicy.deny)
        ? pathPolicy.deny
            .filter((item) => typeof item === 'string')
            .slice(0, 50)
        : []
    }
  }
  if (riskContext) {
    safe.riskContext = {
      expectedPaths: Array.isArray(riskContext.expectedPaths)
        ? riskContext.expectedPaths
            .filter((item) => typeof item === 'string')
            .slice(0, 100)
        : [],
      expectedChangedFiles: Math.max(
        0,
        Math.floor(Number(riskContext.expectedChangedFiles) || 0)
      ),
      expectedChangedBytes: Math.max(
        0,
        Math.floor(Number(riskContext.expectedChangedBytes) || 0)
      )
    }
  }
  // autoExecute, directExecutionRiskAccepted and verificationWaiver are intentionally never copied.
  return safe
}

function toTemplate(row: TemplateRow): TaskTemplateRecord {
  return {
    id: String(row.id),
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    template: parseJson(row.template_json),
    version: Number(row.version),
    enabled: Boolean(row.enabled),
    builtIn: Boolean(row.built_in),
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at)
  }
}

export async function listTaskTemplates(
  includeDisabled = false
): Promise<TaskTemplateRecord[]> {
  const rows = await query<TemplateRow>(
    `SELECT * FROM task_templates ${includeDisabled ? '' : 'WHERE enabled = 1'} ORDER BY built_in DESC, name ASC`
  )
  return rows.map(toTemplate)
}

export async function getTaskTemplate(
  id: string
): Promise<TaskTemplateRecord | null> {
  const row = await queryOne<TemplateRow>(
    'SELECT * FROM task_templates WHERE id = ?',
    [id]
  )
  return row ? toTemplate(row) : null
}

export async function createTaskTemplate(input: {
  name: string
  description?: string
  template: unknown
  actor: string
}): Promise<TaskTemplateRecord> {
  const name = sanitizeString(input.name, 160)
  if (!name) throw new Error('template name is required')
  const template = sanitizeTaskTemplate(input.template)
  const result = await withTransaction(async (client) => {
    const created = await client.execute(
      `INSERT INTO task_templates (name, description, template_json, created_by)
       VALUES (?, ?, ?, ?)`,
      [
        name,
        sanitizeString(input.description, 10_000) || null,
        canonicalJson(template),
        input.actor
      ]
    )
    return created.insertId
  })
  const record = await getTaskTemplate(String(result))
  if (!record) throw new Error('created template could not be loaded')
  return record
}

export async function getTaskTemplateMetrics(): Promise<{
  templatedAverageMs: number | null
  manualAverageMs: number | null
  reductionRate: number | null
  templatedSamples: number
  manualSamples: number
}> {
  const row = await queryOne<{
    templated_average_ms: string | number | null
    manual_average_ms: string | number | null
    templated_samples: string | number
    manual_samples: string | number
  }>(
    `SELECT
       AVG(CASE WHEN template_id IS NOT NULL THEN creation_duration_ms END) AS templated_average_ms,
       AVG(CASE WHEN template_id IS NULL THEN creation_duration_ms END) AS manual_average_ms,
       SUM(CASE WHEN template_id IS NOT NULL AND creation_duration_ms IS NOT NULL THEN 1 ELSE 0 END) AS templated_samples,
       SUM(CASE WHEN template_id IS NULL AND creation_duration_ms IS NOT NULL THEN 1 ELSE 0 END) AS manual_samples
     FROM task_creation_metrics`
  )
  const templatedAverageMs =
    row?.templated_average_ms == null ? null : Number(row.templated_average_ms)
  const manualAverageMs =
    row?.manual_average_ms == null ? null : Number(row.manual_average_ms)
  return {
    templatedAverageMs,
    manualAverageMs,
    reductionRate:
      templatedAverageMs !== null &&
      manualAverageMs !== null &&
      manualAverageMs > 0
        ? Math.max(0, 1 - templatedAverageMs / manualAverageMs)
        : null,
    templatedSamples: Number(row?.templated_samples || 0),
    manualSamples: Number(row?.manual_samples || 0)
  }
}
