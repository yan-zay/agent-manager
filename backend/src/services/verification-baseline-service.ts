import type {
  VerificationBaselineEvidence,
  VerificationClassification,
  VerificationResult
} from '../types/session.js'
import { query, execute, withTransaction, type DbClient } from '../db.js'
import { canonicalizeProjectPath } from '../utils/paths.js'
import { canonicalJson, sha256 } from './task-audit-service.js'
import {
  detectAutoVerificationCommands,
  normalizeVerificationCommands,
  type VerificationCommand
} from './verification-profile-service.js'

export const AUTO_VERIFICATION_PROFILE_VERSION = 'auto-detect-v1'

export interface VerificationProfileSnapshot {
  source: 'stored' | 'auto-detected'
  name: string
  version: string
  profileSha256: string
  commands: VerificationCommand[]
}

export interface VerificationBaselineRecord {
  taskId: string
  runId: string
  projectPath: string
  baseCommit: string
  workspaceSnapshotId: string
  profile: VerificationProfileSnapshot
  results: VerificationResult[]
  evidenceSha256: string
  createdAt?: Date
}

export interface VerificationProfileTaskBinding {
  projectPath?: string | null
  workspaceMode?: 'strict_branch' | 'worktree' | null
  sourceProjectPath?: string | null
}

/** A managed worktree is an execution cwd, not a separate repository policy identity. */
export function getVerificationProfileProjectPath(
  task: VerificationProfileTaskBinding
): string | undefined {
  const rawPath =
    task.workspaceMode === 'worktree'
      ? task.sourceProjectPath
      : task.projectPath
  return rawPath ? canonicalizeProjectPath(rawPath) : undefined
}

interface VerificationProfileRow {
  name: string
  commands: string | VerificationCommand[]
  updated_at: Date | string
}

interface VerificationProfileReconciliationRow extends VerificationProfileRow {
  id: string | number
  project_path: string
}

interface VerificationBaselineRow {
  task_id: string | number
  run_id: string | number
  project_path: string
  base_commit: string
  workspace_snapshot_id: string
  profile: string | VerificationProfileSnapshot
  results: string | VerificationResult[]
  evidence_sha256: string
  created_at: Date | string
}

function parseJson<T>(value: string | T): T {
  return typeof value === 'string' ? (JSON.parse(value) as T) : value
}

export function buildVerificationProfileSnapshot(
  source: VerificationProfileSnapshot['source'],
  name: string,
  version: string,
  commands: readonly VerificationCommand[]
): VerificationProfileSnapshot {
  const normalized = normalizeVerificationCommands(commands)
  const profileSha256 = sha256(
    canonicalJson({ source, name, version, commands: normalized })
  )
  return { source, name, version, profileSha256, commands: normalized }
}

function profileSnapshotFromRows(
  rows: readonly VerificationProfileRow[],
  detectionProjectPath: string
): VerificationProfileSnapshot {
  if (!rows[0]) {
    return buildVerificationProfileSnapshot(
      'auto-detected',
      'Auto detected',
      AUTO_VERIFICATION_PROFILE_VERSION,
      detectAutoVerificationCommands(detectionProjectPath)
    )
  }
  const commands = parseJson<unknown>(rows[0].commands)
  return buildVerificationProfileSnapshot(
    'stored',
    rows[0].name,
    new Date(rows[0].updated_at).toISOString(),
    commands as VerificationCommand[]
  )
}

export async function resolveVerificationProfile(
  profileProjectPath: string,
  detectionProjectPath: string = profileProjectPath
): Promise<VerificationProfileSnapshot> {
  const canonicalProjectPath = canonicalizeProjectPath(profileProjectPath)
  const canonicalDetectionPath = canonicalizeProjectPath(detectionProjectPath)
  const rows = await query<VerificationProfileRow>(
    'SELECT name, commands, updated_at FROM verification_profiles WHERE project_path = ?',
    [canonicalProjectPath]
  )
  return profileSnapshotFromRows(rows, canonicalDetectionPath)
}

/**
 * Resolve the current profile using the caller's transaction and lock its exact project key.
 * `FOR UPDATE` also protects the unique-index gap when no stored profile exists, so a concurrent
 * insert cannot cross an acceptance checkpoint based on auto-detection.
 */
export async function resolveVerificationProfileWithClient(
  client: DbClient,
  profileProjectPath: string,
  detectionProjectPath: string = profileProjectPath
): Promise<VerificationProfileSnapshot> {
  const canonicalProjectPath = canonicalizeProjectPath(profileProjectPath)
  const canonicalDetectionPath = canonicalizeProjectPath(detectionProjectPath)
  const rows = await client.query<VerificationProfileRow>(
    `SELECT name, commands, updated_at FROM verification_profiles
     WHERE project_path = ? FOR UPDATE`,
    [canonicalProjectPath]
  )
  return profileSnapshotFromRows(rows, canonicalDetectionPath)
}

export async function saveVerificationProfile(
  projectPath: string,
  name: string,
  commands: unknown
): Promise<{
  projectPath: string
  name: string
  commands: VerificationCommand[]
}> {
  const canonicalProjectPath = canonicalizeProjectPath(projectPath)
  const normalizedCommands = normalizeVerificationCommands(commands)
  await withTransaction(async (client) => {
    const targetKeySha256 = sha256(canonicalProjectPath)
    // Serialize with pack activation even if no active row exists. The active-target index makes
    // this a bounded next-key lock; the subsequent resource write and supersession are atomic.
    await client.query(
      `SELECT id FROM governance_pack_activations
        WHERE target_kind = 'repository' AND target_key_sha256 = ?
          AND target_key = ? AND active = 1 FOR UPDATE`,
      [targetKeySha256, canonicalProjectPath]
    )
    await client.execute(
      `INSERT INTO verification_profiles (project_path, name, commands)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), commands = VALUES(commands),
         updated_at = UTC_TIMESTAMP(3)`,
      [canonicalProjectPath, name, JSON.stringify(normalizedCommands)]
    )
    await client.execute(
      `UPDATE governance_pack_activations
          SET active = 0, superseded_at = UTC_TIMESTAMP(3)
        WHERE target_kind = 'repository' AND target_key_sha256 = ?
          AND target_key = ? AND active = 1`,
      [targetKeySha256, canonicalProjectPath]
    )
  })
  return {
    projectPath: canonicalProjectPath,
    name,
    commands: normalizedCommands
  }
}

/**
 * One-time/lazy startup reconciliation for rows created before profile keys were canonicalized.
 * Semantically identical aliases are merged deterministically by newest update (then greatest
 * BIGINT id). Updating the winner timestamp deliberately invalidates evidence bound to an old
 * alias; acceptance must re-run verification against the surviving canonical profile.
 */
export async function reconcileVerificationProfilePaths(): Promise<number> {
  return withTransaction(async (client) => {
    const rows = await client.query<VerificationProfileReconciliationRow>(
      `SELECT id, project_path, name, commands, updated_at
       FROM verification_profiles ORDER BY id ASC FOR UPDATE`
    )
    const groups = new Map<string, VerificationProfileReconciliationRow[]>()
    for (const row of rows) {
      const key = canonicalizeProjectPath(row.project_path)
      const group = groups.get(key) || []
      group.push(row)
      groups.set(key, group)
    }

    let changed = 0
    for (const [canonicalProjectPath, group] of groups) {
      const ordered = [...group].sort((left, right) => {
        const timeDelta =
          new Date(right.updated_at).getTime() -
          new Date(left.updated_at).getTime()
        if (timeDelta !== 0) return timeDelta
        const leftId = BigInt(String(left.id))
        const rightId = BigInt(String(right.id))
        return leftId < rightId ? 1 : leftId > rightId ? -1 : 0
      })
      const winner = ordered[0]
      const normalizedCommands = normalizeVerificationCommands(
        parseJson<unknown>(winner.commands)
      )
      const needsCanonicalUpdate = winner.project_path !== canonicalProjectPath
      if (ordered.length === 1 && !needsCanonicalUpdate) continue

      for (const duplicate of ordered.slice(1)) {
        await client.execute('DELETE FROM verification_profiles WHERE id = ?', [
          String(duplicate.id)
        ])
        changed++
      }
      await client.execute(
        `UPDATE verification_profiles
         SET project_path = ?, commands = ?, updated_at = UTC_TIMESTAMP(3)
         WHERE id = ?`,
        [
          canonicalProjectPath,
          JSON.stringify(normalizedCommands),
          String(winner.id)
        ]
      )
      if (needsCanonicalUpdate) changed++
    }
    return changed
  })
}

export function computeVerificationCommandSha256(
  profile: Pick<VerificationProfileSnapshot, 'profileSha256'>,
  command: Pick<
    VerificationCommand,
    'name' | 'command' | 'required' | 'timeout'
  >,
  index: number
): string {
  return sha256(
    canonicalJson({
      profileSha256: profile.profileSha256,
      index,
      name: command.name,
      command: command.command,
      required: command.required,
      timeout: command.timeout
    })
  )
}

function resultCore(result: VerificationResult): Record<string, unknown> {
  return {
    name: result.name,
    command: result.command ?? null,
    passed: result.passed,
    required: result.required,
    outputSha256: result.outputSha256 ?? sha256(result.output),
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

export function computeVerificationResultSha256(
  result: VerificationResult
): string {
  return sha256(canonicalJson(resultCore(result)))
}

export function bindBaselineVerificationResults(
  results: readonly VerificationResult[],
  profile: VerificationProfileSnapshot,
  baseCommit: string,
  workspaceSnapshotId: string
): VerificationResult[] {
  return results.map((result, index) => {
    const command = profile.commands[index]
    const bound: VerificationResult = {
      ...result,
      outputSha256: sha256(result.output),
      profileSha256: profile.profileSha256,
      profileVersion: profile.version,
      commandSha256: command
        ? computeVerificationCommandSha256(profile, command, index)
        : sha256(
            canonicalJson({
              profileSha256: profile.profileSha256,
              index,
              command: result.command
            })
          ),
      baseCommit,
      workspaceSnapshotId
    }
    bound.resultSha256 = computeVerificationResultSha256(bound)
    return bound
  })
}

function baselineEvidence(
  result: VerificationResult | undefined
): VerificationBaselineEvidence | undefined {
  if (
    !result ||
    !result.profileSha256 ||
    !result.profileVersion ||
    !result.commandSha256 ||
    !result.baseCommit ||
    !result.workspaceSnapshotId ||
    !result.resultSha256
  ) {
    return undefined
  }
  return {
    profileSha256: result.profileSha256,
    profileVersion: result.profileVersion,
    commandSha256: result.commandSha256,
    baseCommit: result.baseCommit,
    workspaceSnapshotId: result.workspaceSnapshotId,
    passed: result.passed,
    failureKind: result.failureKind,
    outputSha256: result.outputSha256 ?? sha256(result.output),
    resultSha256: result.resultSha256
  }
}

function classifyFailure(
  current: VerificationResult,
  baseline: VerificationBaselineEvidence | undefined,
  exactContext: boolean
): VerificationClassification {
  if (current.waived) return 'waived'
  if (current.passed) return 'passed'
  // Verification commands are non-interactive by contract. A no-progress timeout is the
  // observable evidence that a command is waiting for input (or otherwise making no progress);
  // an explicit AbortSignal instead means the control plane cancelled the process.
  if (current.failureKind === 'no_progress_timeout')
    return 'interactive_blocked'
  if (
    current.failureKind &&
    [
      'total_timeout',
      'aborted',
      'output_limit',
      'resource_blocked',
      'invalid_command',
      'profile_error',
      'coverage_missing',
      'workspace_mutation'
    ].includes(current.failureKind)
  ) {
    return 'environment_blocked'
  }
  return exactContext &&
    baseline &&
    !baseline.passed &&
    baseline.failureKind === current.failureKind &&
    baseline.outputSha256 === current.outputSha256
    ? 'historical_failure'
    : 'new_failure'
}

function hasExactBaselineBinding(
  current: VerificationResult,
  baseline: VerificationBaselineEvidence | undefined
): boolean {
  return Boolean(
    baseline &&
    baseline.profileSha256 === current.profileSha256 &&
    baseline.profileVersion === current.profileVersion &&
    baseline.commandSha256 === current.commandSha256 &&
    baseline.baseCommit === current.baseCommit &&
    /^sha256:[a-f0-9]{64}$/.test(baseline.workspaceSnapshotId) &&
    /^[a-f0-9]{64}$/.test(baseline.outputSha256) &&
    /^[a-f0-9]{64}$/.test(baseline.resultSha256)
  )
}

function comparisonCore(result: VerificationResult): Record<string, unknown> {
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

export function compareVerificationResults(
  results: readonly VerificationResult[],
  profile: VerificationProfileSnapshot,
  baseline: VerificationBaselineRecord | undefined,
  context: {
    baseCommit: string
    workspaceSnapshotId: string
    executionVersion: number
  }
): VerificationResult[] {
  const sourceResults = results.filter(
    (result) => result.name !== 'verification baseline binding'
  )
  const exactBaseline = Boolean(
    baseline &&
    baseline.baseCommit === context.baseCommit &&
    baseline.profile.profileSha256 === profile.profileSha256 &&
    baseline.profile.version === profile.version &&
    baseline.evidenceSha256 === computeVerificationBaselineSha256(baseline)
  )
  const baselineByCommand = new Map(
    (exactBaseline ? baseline?.results : [])?.map((result) => [
      result.commandSha256,
      result
    ]) ?? []
  )
  const compared = sourceResults.map((result, index) => {
    const command = profile.commands[index]
    const commandSha256 = command
      ? computeVerificationCommandSha256(profile, command, index)
      : sha256(
          canonicalJson({
            profileSha256: profile.profileSha256,
            index,
            command: result.command
          })
        )
    const baseline = baselineEvidence(baselineByCommand.get(commandSha256))
    const bound: VerificationResult = {
      ...result,
      profileSha256: profile.profileSha256,
      profileVersion: profile.version,
      commandSha256,
      baseCommit: context.baseCommit,
      workspaceSnapshotId: context.workspaceSnapshotId,
      executionVersion: context.executionVersion,
      outputSha256: sha256(result.output),
      baseline
    }
    bound.resultSha256 = computeVerificationResultSha256(bound)
    bound.classification = classifyFailure(
      bound,
      baseline,
      exactBaseline && hasExactBaselineBinding(bound, baseline)
    )
    bound.comparisonSha256 = sha256(canonicalJson(comparisonCore(bound)))
    return bound
  })
  if (baseline && !exactBaseline) {
    const drift: VerificationResult = {
      name: 'verification baseline binding',
      command: 'validate profile/version/base/baseline hash binding',
      passed: false,
      output: `Verification baseline context changed or its evidence hash is invalid (baseline profile=${baseline.profile.profileSha256}@${baseline.profile.version}, current profile=${profile.profileSha256}@${profile.version}, baseline base=${baseline.baseCommit}, current base=${context.baseCommit}).`,
      duration: 0,
      required: true,
      failureKind: 'profile_error',
      profileSha256: profile.profileSha256,
      profileVersion: profile.version,
      commandSha256: sha256(
        canonicalJson({
          profileSha256: profile.profileSha256,
          command: 'validate profile/version/base/baseline hash binding'
        })
      ),
      baseCommit: context.baseCommit,
      workspaceSnapshotId: context.workspaceSnapshotId,
      executionVersion: context.executionVersion
    }
    drift.outputSha256 = sha256(drift.output)
    drift.resultSha256 = computeVerificationResultSha256(drift)
    drift.classification = 'environment_blocked'
    drift.comparisonSha256 = sha256(canonicalJson(comparisonCore(drift)))
    compared.push(drift)
  }
  return compared
}

export function verifyVerificationComparison(
  result: VerificationResult
): boolean {
  if (!result.classification || !result.comparisonSha256) return false
  if (
    !/^[a-f0-9]{64}$/.test(result.profileSha256 || '') ||
    !result.profileVersion ||
    !/^[a-f0-9]{64}$/.test(result.commandSha256 || '') ||
    !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(result.baseCommit || '') ||
    !/^sha256:[a-f0-9]{64}$/.test(result.workspaceSnapshotId || '') ||
    !Number.isSafeInteger(result.executionVersion) ||
    Number(result.executionVersion) < 1
  )
    return false
  if (result.outputSha256 !== sha256(result.output)) return false
  if (result.resultSha256 !== computeVerificationResultSha256(result))
    return false
  const expectedClassification = classifyFailure(
    result,
    result.baseline,
    hasExactBaselineBinding(result, result.baseline)
  )
  return (
    result.classification === expectedClassification &&
    result.comparisonSha256 === sha256(canonicalJson(comparisonCore(result)))
  )
}

export function computeVerificationBaselineSha256(
  baseline: Omit<VerificationBaselineRecord, 'evidenceSha256' | 'createdAt'>
): string {
  return sha256(
    canonicalJson({
      taskId: baseline.taskId,
      runId: baseline.runId,
      projectPath: baseline.projectPath,
      baseCommit: baseline.baseCommit,
      workspaceSnapshotId: baseline.workspaceSnapshotId,
      profile: baseline.profile,
      results: baseline.results
    })
  )
}

export async function saveVerificationBaseline(
  input: Omit<VerificationBaselineRecord, 'evidenceSha256' | 'createdAt'>
): Promise<VerificationBaselineRecord> {
  const evidenceSha256 = computeVerificationBaselineSha256(input)
  await execute(
    `INSERT INTO verification_baselines
       (task_id, run_id, project_path, base_commit, workspace_snapshot_id, profile_sha256,
        profile_version, profile, results, evidence_sha256)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE id = id`,
    [
      input.taskId,
      input.runId,
      input.projectPath,
      input.baseCommit,
      input.workspaceSnapshotId,
      input.profile.profileSha256,
      input.profile.version,
      canonicalJson(input.profile),
      canonicalJson(input.results),
      evidenceSha256
    ]
  )
  return { ...input, evidenceSha256 }
}

export async function loadVerificationBaseline(
  taskId: string,
  baseCommit: string
): Promise<VerificationBaselineRecord | undefined> {
  const rows = await query<VerificationBaselineRow>(
    `SELECT task_id, run_id, project_path, base_commit, workspace_snapshot_id, profile, results,
            evidence_sha256, created_at
     FROM verification_baselines WHERE task_id = ? AND base_commit = ? ORDER BY id ASC LIMIT 1`,
    [taskId, baseCommit]
  )
  const row = rows[0]
  if (!row) return undefined
  return {
    taskId: String(row.task_id),
    runId: String(row.run_id),
    projectPath: row.project_path,
    baseCommit: row.base_commit,
    workspaceSnapshotId: row.workspace_snapshot_id,
    profile: parseJson(row.profile),
    results: parseJson(row.results),
    evidenceSha256: row.evidence_sha256,
    createdAt: new Date(row.created_at)
  }
}

export async function listTaskVerificationBaselines(
  taskId: string
): Promise<VerificationBaselineRecord[]> {
  const rows = await query<VerificationBaselineRow>(
    `SELECT task_id, run_id, project_path, base_commit, workspace_snapshot_id, profile, results,
            evidence_sha256, created_at
     FROM verification_baselines WHERE task_id = ? ORDER BY id ASC`,
    [taskId]
  )
  return rows.map((row) => ({
    taskId: String(row.task_id),
    runId: String(row.run_id),
    projectPath: row.project_path,
    baseCommit: row.base_commit,
    workspaceSnapshotId: row.workspace_snapshot_id,
    profile: parseJson(row.profile),
    results: parseJson(row.results),
    evidenceSha256: row.evidence_sha256,
    createdAt: new Date(row.created_at)
  }))
}
