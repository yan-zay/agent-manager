import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { query } from '../db.js'
import { HttpError } from '../utils/http.js'
import { canonicalizeProjectPath, isValidProjectPath } from '../utils/paths.js'
import {
  canonicalJson,
  normalizeTaskRiskContext,
  sha256Json,
  type RiskPolicyInput,
  type TaskRiskContext
} from './risk-policy-service.js'
import { getDefaultTaskResourceBudget } from './task-resource-budget-service.js'
import {
  resolveVerificationProfile,
  type VerificationProfileSnapshot
} from './verification-baseline-service.js'
import { writeStructuredLog } from './observability/structured-logger.js'

export const HISTORICAL_RECOMMENDATION_MIN_SAMPLES = 10
export const HISTORICAL_RECOMMENDATION_MAX_SAMPLES = 500
export const DEFAULT_RECOMMENDATION_WINDOW_DAYS = 180

const MIN_WINDOW_DAYS = 30
const MAX_WINDOW_DAYS = 730
const MIB = 1024 * 1024
const TRUSTED_TERMINAL_TASK_STATUSES = new Set([
  'awaiting_acceptance',
  'completed',
  'failed',
  'cancelled'
])

type RiskLevel = 'low' | 'medium' | 'high'
type Availability = 'available' | 'unavailable'

export interface HistoricalRecommendationRequest {
  projectPath: string
  windowDays: number
  riskContext?: TaskRiskContext
}

interface HistoricalSampleRow {
  task_id: string | number
  task_status: string
  created_at: Date | string
  risk_level: string
  policy_inputs: string | RiskPolicyInput
  input_sha256: string
  tokens_used: string | number
  estimated_cost_usd_used: string | number
  artifact_bytes_used: string | number
  output_bytes_used: string | number
  peak_process_rss_bytes: string | number
  execute_runs: string | number
  completed_execute_runs: string | number
  failed_execute_runs: string | number
  cancelled_execute_runs: string | number
  wall_clock_ms: string | number
  invocation_count: string | number
  failed_invocations: string | number
  budget_blocks: string | number
  baseline_profile_sha256: string | null
  baseline_evidence_sha256: string | null
}

export interface HistoricalTaskSample {
  createdAt: Date
  taskStatus: string
  riskLevel: RiskLevel
  expectedChangedFiles: number
  expectedChangedBytes: number
  tokensUsed: number
  estimatedCostUsdUsed: number
  artifactBytesUsed: number
  outputBytesUsed: number
  peakProcessRssBytes: number
  executeRuns: number
  completedExecuteRuns: number
  failedExecuteRuns: number
  cancelledExecuteRuns: number
  wallClockMs: number
  invocationCount: number
  failedInvocations: number
  budgetBlocks: number
  baselineProfileSha256?: string
  baselineEvidenceSha256?: string
}

interface Confidence {
  level: 'low' | 'medium' | 'high'
  score: number
  basis: 'eligible_local_sample_count'
}

interface UnavailableRecommendation {
  status: 'unavailable'
  sampleSize: number
  minimumRequired: number
  reasonCode: string
  reason: string
}

interface AvailableRecommendation<T> {
  status: 'available'
  sampleSize: number
  minimumRequired: number
  confidence: Confidence
  recommendation: T
  reasons: Array<{ code: string; message: string }>
}

type Recommendation<T> = UnavailableRecommendation | AvailableRecommendation<T>

interface RiskRecommendationValue {
  level: RiskLevel
  policyOverride: false
  directExecutionEligible: null
  features: {
    adverseOutcomes: number
    adverseRate: number
    historicalRiskDistribution: Record<RiskLevel, number>
    expectedChangedFilesP50: number
    expectedChangedFilesP90: number
    expectedChangedBytesP50: number
    expectedChangedBytesP90: number
    targetExpectedChangedFiles: number | null
    targetExpectedChangedBytes: number | null
  }
}

type BudgetDimension =
  | 'tokens'
  | 'estimatedCostUsd'
  | 'wallClockMs'
  | 'artifactBytes'
  | 'outputBytes'
  | 'processRssBytes'

interface BudgetDimensionRecommendation {
  status: Availability
  observations: number
  quantile: 'p90'
  observedP90: number
  safetyFactor: 1.25
  recommendedLimit: number | null
  hardLimit: number
  cappedByHardLimit: boolean
  reasonCode?: 'NO_POSITIVE_OBSERVATIONS'
}

interface BudgetRecommendationValue {
  successfulSamples: number
  dimensions: Record<BudgetDimension, BudgetDimensionRecommendation>
}

interface VerificationRecommendationValue {
  action:
    'retain_current' | 'strengthen_or_diagnose' | 'define_required_profile'
  currentProfile: {
    source: VerificationProfileSnapshot['source']
    profileSha256: string
    version: string
    totalCommandCount: number
    requiredCommandCount: number
    commandFingerprints: string[]
  }
  matchingProfileSamples: number
  matchingProfileAdverseRate: number
}

export interface HistoricalRecommendationReport {
  schemaVersion: 1
  algorithmVersion: 'historical-advisory-v1'
  generatedAt: string
  mode: 'advisory_only'
  applied: false
  projectKeySha256: string
  inputSha256: string
  evidence: {
    source: 'local_control_plane'
    windowDays: number
    from: string
    to: string
    candidateSamples: number
    trustedSamples: number
    excludedSamples: number
    minimumRequired: number
    maximumSamples: number
  }
  risk: Recommendation<RiskRecommendationValue>
  budget: Recommendation<BudgetRecommendationValue>
  verification: Recommendation<VerificationRecommendationValue>
  guardrails: {
    mutatesPolicy: false
    mutatesBudget: false
    mutatesVerificationProfile: false
    mayRemoveRequiredVerification: false
    enablesDirectExecution: false
    leavesLocalMachine: false
  }
  limitations: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function normalizeHistoricalRecommendationRequest(
  value: unknown
): HistoricalRecommendationRequest {
  if (!isRecord(value))
    throw new HttpError(400, 'Request body must be an object')
  const rawProjectPath =
    typeof value.projectPath === 'string' ? value.projectPath.trim() : ''
  if (!rawProjectPath || !isValidProjectPath(rawProjectPath)) {
    throw new HttpError(
      400,
      'projectPath must be inside an allowed project root'
    )
  }
  if (!existsSync(rawProjectPath) || !statSync(rawProjectPath).isDirectory()) {
    throw new HttpError(400, 'projectPath must be an existing directory')
  }

  const windowDays =
    value.windowDays === undefined
      ? DEFAULT_RECOMMENDATION_WINDOW_DAYS
      : Number(value.windowDays)
  if (
    !Number.isInteger(windowDays) ||
    windowDays < MIN_WINDOW_DAYS ||
    windowDays > MAX_WINDOW_DAYS
  ) {
    throw new HttpError(
      400,
      `windowDays must be an integer between ${MIN_WINDOW_DAYS} and ${MAX_WINDOW_DAYS}`
    )
  }

  let riskContext: TaskRiskContext | undefined
  if (value.riskContext !== undefined) {
    try {
      riskContext = normalizeTaskRiskContext(value.riskContext)
    } catch (error) {
      throw new HttpError(
        400,
        error instanceof Error ? error.message : 'riskContext is invalid'
      )
    }
  }
  return {
    projectPath: canonicalizeProjectPath(rawProjectPath),
    windowDays,
    ...(riskContext ? { riskContext } : {})
  }
}

function finiteNonNegative(value: string | number): number | undefined {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

function finiteNonNegativeDecimal(value: string | number): number | undefined {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function parsePolicyInputs(
  value: string | RiskPolicyInput
): RiskPolicyInput | undefined {
  try {
    const parsed =
      typeof value === 'string' ? (JSON.parse(value) as unknown) : value
    return isRecord(parsed) ? (parsed as unknown as RiskPolicyInput) : undefined
  } catch {
    return undefined
  }
}

/**
 * Converts persisted rows into bounded numeric facts. Corrupt policy hashes and unsafe BIGINT
 * conversions are rejected instead of silently influencing a recommendation.
 */
export function normalizeHistoricalSampleRows(rows: HistoricalSampleRow[]): {
  samples: HistoricalTaskSample[]
  excluded: number
} {
  const samples: HistoricalTaskSample[] = []
  let excluded = 0
  for (const row of rows) {
    const inputs = parsePolicyInputs(row.policy_inputs)
    const riskContext = inputs?.riskContext
    const riskLevel = row.risk_level
    const createdAt = new Date(row.created_at)
    const integers = [
      row.tokens_used,
      row.artifact_bytes_used,
      row.output_bytes_used,
      row.peak_process_rss_bytes,
      row.execute_runs,
      row.completed_execute_runs,
      row.failed_execute_runs,
      row.cancelled_execute_runs,
      row.wall_clock_ms,
      row.invocation_count,
      row.failed_invocations,
      row.budget_blocks
    ].map(finiteNonNegative)
    const cost = finiteNonNegativeDecimal(row.estimated_cost_usd_used)
    const expectedChangedFiles = finiteNonNegative(
      riskContext?.expectedChangedFiles ?? -1
    )
    const expectedChangedBytes = finiteNonNegative(
      riskContext?.expectedChangedBytes ?? -1
    )
    const executeRuns = integers[4]
    const terminalRunCount =
      (integers[5] ?? 0) + (integers[6] ?? 0) + (integers[7] ?? 0)
    if (
      !inputs ||
      sha256Json(inputs) !== row.input_sha256 ||
      !TRUSTED_TERMINAL_TASK_STATUSES.has(row.task_status) ||
      !['low', 'medium', 'high'].includes(riskLevel) ||
      Number.isNaN(createdAt.getTime()) ||
      integers.some((metric) => metric === undefined) ||
      cost === undefined ||
      expectedChangedFiles === undefined ||
      expectedChangedBytes === undefined ||
      executeRuns === 0 ||
      terminalRunCount !== executeRuns
    ) {
      excluded += 1
      continue
    }
    const baselineProfileSha256 = row.baseline_profile_sha256 || undefined
    const baselineEvidenceSha256 = row.baseline_evidence_sha256 || undefined
    const hasBaselineMetadata =
      baselineProfileSha256 === undefined ||
      (/^[a-f0-9]{64}$/.test(baselineProfileSha256) &&
        Boolean(
          baselineEvidenceSha256 &&
          /^[a-f0-9]{64}$/.test(baselineEvidenceSha256)
        ))
    if (!hasBaselineMetadata) {
      excluded += 1
      continue
    }

    samples.push({
      createdAt,
      taskStatus: row.task_status,
      riskLevel: riskLevel as RiskLevel,
      expectedChangedFiles,
      expectedChangedBytes,
      tokensUsed: integers[0] as number,
      estimatedCostUsdUsed: cost,
      artifactBytesUsed: integers[1] as number,
      outputBytesUsed: integers[2] as number,
      peakProcessRssBytes: integers[3] as number,
      executeRuns: integers[4] as number,
      completedExecuteRuns: integers[5] as number,
      failedExecuteRuns: integers[6] as number,
      cancelledExecuteRuns: integers[7] as number,
      wallClockMs: integers[8] as number,
      invocationCount: integers[9] as number,
      failedInvocations: integers[10] as number,
      budgetBlocks: integers[11] as number,
      ...(baselineProfileSha256
        ? { baselineProfileSha256, baselineEvidenceSha256 }
        : {})
    })
  }
  return { samples, excluded }
}

function quantile(values: number[], probability: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.max(0, Math.ceil(probability * sorted.length) - 1)
  return sorted[index]
}

function roundedRate(numerator: number, denominator: number): number {
  if (denominator === 0) return 0
  return Math.round((numerator / denominator) * 10_000) / 10_000
}

function confidence(sampleSize: number): Confidence {
  const score = Math.min(0.95, 0.45 + Math.min(sampleSize, 50) / 100)
  return {
    level: score >= 0.8 ? 'high' : score >= 0.65 ? 'medium' : 'low',
    score: Math.round(score * 100) / 100,
    basis: 'eligible_local_sample_count'
  }
}

function unavailable(
  sampleSize: number,
  reasonCode: string,
  reason: string
): UnavailableRecommendation {
  return {
    status: 'unavailable',
    sampleSize,
    minimumRequired: HISTORICAL_RECOMMENDATION_MIN_SAMPLES,
    reasonCode,
    reason
  }
}

function isAdverse(sample: HistoricalTaskSample): boolean {
  return (
    sample.taskStatus === 'failed' ||
    sample.taskStatus === 'cancelled' ||
    sample.failedExecuteRuns > 0 ||
    sample.cancelledExecuteRuns > 0 ||
    sample.failedInvocations > 0 ||
    sample.budgetBlocks > 0
  )
}

function recommendRisk(
  samples: HistoricalTaskSample[],
  riskContext?: TaskRiskContext
): Recommendation<RiskRecommendationValue> {
  if (samples.length < HISTORICAL_RECOMMENDATION_MIN_SAMPLES) {
    return unavailable(
      samples.length,
      'INSUFFICIENT_TRUSTED_SAMPLES',
      '同一仓库中具备完整本机策略与终态运行证据的样本不足'
    )
  }
  const adverseOutcomes = samples.filter(isAdverse).length
  const adverseRate = roundedRate(adverseOutcomes, samples.length)
  const filesP50 = quantile(
    samples.map((sample) => sample.expectedChangedFiles),
    0.5
  )
  const filesP90 = quantile(
    samples.map((sample) => sample.expectedChangedFiles),
    0.9
  )
  const bytesP50 = quantile(
    samples.map((sample) => sample.expectedChangedBytes),
    0.5
  )
  const bytesP90 = quantile(
    samples.map((sample) => sample.expectedChangedBytes),
    0.9
  )
  let level: RiskLevel =
    adverseRate >= 0.2 ? 'high' : adverseRate >= 0.05 ? 'medium' : 'low'
  const reasons: Array<{ code: string; message: string }> = [
    {
      code: 'HISTORICAL_ADVERSE_RATE',
      message: `本机终态样本的不利结果率为 ${(adverseRate * 100).toFixed(2)}%`
    }
  ]
  if (
    riskContext &&
    ((filesP90 > 0 && riskContext.expectedChangedFiles > filesP90) ||
      (bytesP90 > 0 && riskContext.expectedChangedBytes > bytesP90))
  ) {
    level = 'high'
    reasons.push({
      code: 'TARGET_ABOVE_HISTORICAL_P90',
      message: '当前任务预计规模超过同仓库历史样本的 P90，历史外推可靠性较低'
    })
  } else if (
    riskContext &&
    level === 'low' &&
    ((filesP50 > 0 && riskContext.expectedChangedFiles > filesP50) ||
      (bytesP50 > 0 && riskContext.expectedChangedBytes > bytesP50))
  ) {
    level = 'medium'
    reasons.push({
      code: 'TARGET_ABOVE_HISTORICAL_MEDIAN',
      message: '当前任务预计规模超过同仓库历史中位数'
    })
  }
  const distribution: Record<RiskLevel, number> = { low: 0, medium: 0, high: 0 }
  for (const sample of samples) distribution[sample.riskLevel] += 1
  return {
    status: 'available',
    sampleSize: samples.length,
    minimumRequired: HISTORICAL_RECOMMENDATION_MIN_SAMPLES,
    confidence: confidence(samples.length),
    recommendation: {
      level,
      policyOverride: false,
      directExecutionEligible: null,
      features: {
        adverseOutcomes,
        adverseRate,
        historicalRiskDistribution: distribution,
        expectedChangedFilesP50: filesP50,
        expectedChangedFilesP90: filesP90,
        expectedChangedBytesP50: bytesP50,
        expectedChangedBytesP90: bytesP90,
        targetExpectedChangedFiles: riskContext?.expectedChangedFiles ?? null,
        targetExpectedChangedBytes: riskContext?.expectedChangedBytes ?? null
      }
    },
    reasons
  }
}

function roundUp(value: number, granularity: number): number {
  return Math.ceil(value / granularity) * granularity
}

function budgetDimension(
  values: number[],
  hardLimit: number,
  granularity: number
): BudgetDimensionRecommendation {
  const observedP90 = quantile(values, 0.9)
  if (observedP90 <= 0) {
    return {
      status: 'unavailable',
      observations: values.length,
      quantile: 'p90',
      observedP90,
      safetyFactor: 1.25,
      recommendedLimit: null,
      hardLimit,
      cappedByHardLimit: false,
      reasonCode: 'NO_POSITIVE_OBSERVATIONS'
    }
  }
  const withHeadroom = roundUp(observedP90 * 1.25, granularity)
  return {
    status: 'available',
    observations: values.length,
    quantile: 'p90',
    observedP90,
    safetyFactor: 1.25,
    recommendedLimit: Math.min(hardLimit, withHeadroom),
    hardLimit,
    cappedByHardLimit: withHeadroom > hardLimit
  }
}

function recommendBudget(
  samples: HistoricalTaskSample[],
  limits: ReturnType<typeof getDefaultTaskResourceBudget>
): Recommendation<BudgetRecommendationValue> {
  const successful = samples.filter(
    (sample) =>
      ['completed', 'awaiting_acceptance'].includes(sample.taskStatus) &&
      sample.completedExecuteRuns > 0 &&
      sample.failedExecuteRuns === 0 &&
      sample.cancelledExecuteRuns === 0 &&
      sample.budgetBlocks === 0
  )
  if (successful.length < HISTORICAL_RECOMMENDATION_MIN_SAMPLES) {
    return unavailable(
      successful.length,
      'INSUFFICIENT_SUCCESSFUL_SAMPLES',
      '可用于预算分位数估算的成功终态样本不足'
    )
  }
  const dimensions: Record<BudgetDimension, BudgetDimensionRecommendation> = {
    tokens: budgetDimension(
      successful.map((sample) => sample.tokensUsed),
      limits.tokens,
      1_000
    ),
    estimatedCostUsd: budgetDimension(
      successful.map((sample) => sample.estimatedCostUsdUsed),
      limits.estimatedCostUsd,
      0.01
    ),
    wallClockMs: budgetDimension(
      successful.map((sample) => sample.wallClockMs),
      limits.wallClockMs,
      60_000
    ),
    artifactBytes: budgetDimension(
      successful.map((sample) => sample.artifactBytesUsed),
      limits.artifactBytes,
      MIB
    ),
    outputBytes: budgetDimension(
      successful.map((sample) => sample.outputBytesUsed),
      limits.outputBytes,
      MIB
    ),
    processRssBytes: budgetDimension(
      successful.map((sample) => sample.peakProcessRssBytes),
      limits.processRssBytes,
      MIB
    )
  }
  const capped = Object.values(dimensions).filter(
    (dimension) => dimension.cappedByHardLimit
  ).length
  return {
    status: 'available',
    sampleSize: successful.length,
    minimumRequired: HISTORICAL_RECOMMENDATION_MIN_SAMPLES,
    confidence: confidence(successful.length),
    recommendation: { successfulSamples: successful.length, dimensions },
    reasons: [
      {
        code: 'P90_WITH_SAFETY_HEADROOM',
        message: '建议值采用成功样本 P90 加 25% 余量，并受当前硬上限约束'
      },
      ...(capped > 0
        ? [
            {
              code: 'HARD_LIMIT_CAP_APPLIED',
              message: `${capped} 个维度的建议值被当前硬上限截断，应先诊断历史高消耗原因`
            }
          ]
        : [])
    ]
  }
}

function commandFingerprint(
  profile: VerificationProfileSnapshot,
  index: number
): string {
  const command = profile.commands[index]
  return createHash('sha256')
    .update(
      canonicalJson({
        profileSha256: profile.profileSha256,
        index,
        command: command.command,
        required: command.required,
        timeout: command.timeout
      }),
      'utf8'
    )
    .digest('hex')
}

function recommendVerification(
  samples: HistoricalTaskSample[],
  profile: VerificationProfileSnapshot
): Recommendation<VerificationRecommendationValue> {
  const baselineSamples = samples.filter(
    (sample) => sample.baselineProfileSha256 && sample.baselineEvidenceSha256
  )
  if (baselineSamples.length < HISTORICAL_RECOMMENDATION_MIN_SAMPLES) {
    return unavailable(
      baselineSamples.length,
      'INSUFFICIENT_VERIFICATION_BASELINES',
      '具备本机 Verification baseline 元数据的样本不足'
    )
  }
  const matching = baselineSamples.filter(
    (sample) => sample.baselineProfileSha256 === profile.profileSha256
  )
  if (matching.length < HISTORICAL_RECOMMENDATION_MIN_SAMPLES) {
    return unavailable(
      matching.length,
      'INSUFFICIENT_CURRENT_PROFILE_SAMPLES',
      '当前 Verification Profile 的同版本历史样本不足，需先积累新证据'
    )
  }
  const requiredCommandCount = profile.commands.filter(
    (command) => command.required !== false
  ).length
  const matchingAdverseRate = roundedRate(
    matching.filter(isAdverse).length,
    matching.length
  )
  const action: VerificationRecommendationValue['action'] =
    requiredCommandCount === 0
      ? 'define_required_profile'
      : matchingAdverseRate > 0.1
        ? 'strengthen_or_diagnose'
        : 'retain_current'
  return {
    status: 'available',
    sampleSize: matching.length,
    minimumRequired: HISTORICAL_RECOMMENDATION_MIN_SAMPLES,
    confidence: confidence(matching.length),
    recommendation: {
      action,
      currentProfile: {
        source: profile.source,
        profileSha256: profile.profileSha256,
        version: profile.version,
        totalCommandCount: profile.commands.length,
        requiredCommandCount,
        commandFingerprints: profile.commands.map((_command, index) =>
          commandFingerprint(profile, index)
        )
      },
      matchingProfileSamples: matching.length,
      matchingProfileAdverseRate: matchingAdverseRate
    },
    reasons: [
      {
        code:
          action === 'retain_current'
            ? 'CURRENT_PROFILE_SUPPORTED'
            : action === 'define_required_profile'
              ? 'NO_REQUIRED_COMMANDS'
              : 'CURRENT_PROFILE_ADVERSE_RATE',
        message:
          action === 'retain_current'
            ? '当前 Profile 在同版本历史样本中有足够支持，建议保持并继续监测'
            : action === 'define_required_profile'
              ? '当前 Profile 没有 required 命令，建议人工定义覆盖策略'
              : '当前 Profile 关联的不利结果率偏高，建议先诊断失败分类再人工增强覆盖'
      }
    ]
  }
}

async function loadHistoricalSampleRows(
  projectPath: string,
  from: Date
): Promise<HistoricalSampleRow[]> {
  return query<HistoricalSampleRow>(
    `SELECT
       t.id AS task_id,
       t.status AS task_status,
       t.created_at,
       decision.risk_level,
       decision.inputs AS policy_inputs,
       decision.input_sha256,
       budget.tokens_used,
       budget.estimated_cost_usd_used,
       budget.artifact_bytes_used,
       budget.output_bytes_used,
       budget.peak_process_rss_bytes,
       runs.execute_runs,
       runs.completed_execute_runs,
       runs.failed_execute_runs,
       runs.cancelled_execute_runs,
       runs.wall_clock_ms,
       COALESCE(invocations.invocation_count, 0) AS invocation_count,
       COALESCE(invocations.failed_invocations, 0) AS failed_invocations,
       COALESCE(blocks.budget_blocks, 0) AS budget_blocks,
       baseline.profile_sha256 AS baseline_profile_sha256,
       baseline.evidence_sha256 AS baseline_evidence_sha256
     FROM tasks t
     INNER JOIN task_resource_budgets budget ON budget.task_id = t.id
     INNER JOIN task_policy_decisions decision ON decision.id = (
       SELECT MAX(candidate.id) FROM task_policy_decisions candidate WHERE candidate.task_id = t.id
     )
     INNER JOIN (
       SELECT task_id,
              COUNT(*) AS execute_runs,
              COALESCE(SUM(status = 'completed'), 0) AS completed_execute_runs,
              COALESCE(SUM(status = 'failed'), 0) AS failed_execute_runs,
              COALESCE(SUM(status = 'cancelled'), 0) AS cancelled_execute_runs,
              COALESCE(SUM(TIMESTAMPDIFF(MICROSECOND, started_at,
                COALESCE(completed_at, started_at))) / 1000, 0) AS wall_clock_ms
         FROM task_runs
        WHERE run_type = 'execute' AND status <> 'running' AND status <> 'paused'
        GROUP BY task_id
     ) runs ON runs.task_id = t.id
     LEFT JOIN (
       SELECT task_id,
              COUNT(*) AS invocation_count,
              COALESCE(SUM(status IN ('failed', 'rejected', 'cancelled')), 0) AS failed_invocations
         FROM agent_invocations WHERE status <> 'running' GROUP BY task_id
     ) invocations ON invocations.task_id = t.id
     LEFT JOIN (
       SELECT task_id, COUNT(*) AS budget_blocks
         FROM task_resource_budget_events GROUP BY task_id
     ) blocks ON blocks.task_id = t.id
     LEFT JOIN verification_baselines baseline ON baseline.id = (
       SELECT MAX(candidate.id) FROM verification_baselines candidate WHERE candidate.task_id = t.id
     )
     WHERE COALESCE(NULLIF(t.source_project_path, ''), t.project_path) = ?
       AND t.created_at >= ?
       AND t.status IN ('awaiting_acceptance', 'completed', 'failed', 'cancelled')
       AND NOT EXISTS (
         SELECT 1 FROM task_runs active_run
          WHERE active_run.task_id = t.id AND active_run.status IN ('running', 'paused')
       )
       AND NOT EXISTS (
         SELECT 1 FROM agent_invocations active_invocation
          WHERE active_invocation.task_id = t.id AND active_invocation.status = 'running'
       )
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT ${HISTORICAL_RECOMMENDATION_MAX_SAMPLES}`,
    [projectPath, from]
  )
}

export function calculateHistoricalRecommendations(
  samples: HistoricalTaskSample[],
  profile: VerificationProfileSnapshot,
  limits: ReturnType<typeof getDefaultTaskResourceBudget>,
  riskContext?: TaskRiskContext
): Pick<HistoricalRecommendationReport, 'risk' | 'budget' | 'verification'> {
  return {
    risk: recommendRisk(samples, riskContext),
    budget: recommendBudget(samples, limits),
    verification: recommendVerification(samples, profile)
  }
}

export async function getHistoricalRecommendations(
  request: HistoricalRecommendationRequest,
  now = new Date()
): Promise<HistoricalRecommendationReport> {
  const projectPath = canonicalizeProjectPath(request.projectPath)
  const projectKeySha256 = createHash('sha256')
    .update(projectPath, 'utf8')
    .digest('hex')
  const from = new Date(
    now.getTime() - request.windowDays * 24 * 60 * 60 * 1000
  )
  const [rows, profile] = await Promise.all([
    loadHistoricalSampleRows(projectPath, from),
    resolveVerificationProfile(projectPath)
  ])
  const normalized = normalizeHistoricalSampleRows(rows)
  const recommendations = calculateHistoricalRecommendations(
    normalized.samples,
    profile,
    getDefaultTaskResourceBudget(),
    request.riskContext
  )
  const report: HistoricalRecommendationReport = {
    schemaVersion: 1,
    algorithmVersion: 'historical-advisory-v1',
    generatedAt: now.toISOString(),
    mode: 'advisory_only',
    applied: false,
    projectKeySha256,
    inputSha256: sha256Json({
      projectKeySha256,
      windowDays: request.windowDays,
      riskContext: request.riskContext ?? null
    }),
    evidence: {
      source: 'local_control_plane',
      windowDays: request.windowDays,
      from: from.toISOString(),
      to: now.toISOString(),
      candidateSamples: rows.length,
      trustedSamples: normalized.samples.length,
      excludedSamples: normalized.excluded,
      minimumRequired: HISTORICAL_RECOMMENDATION_MIN_SAMPLES,
      maximumSamples: HISTORICAL_RECOMMENDATION_MAX_SAMPLES
    },
    ...recommendations,
    guardrails: {
      mutatesPolicy: false,
      mutatesBudget: false,
      mutatesVerificationProfile: false,
      mayRemoveRequiredVerification: false,
      enablesDirectExecution: false,
      leavesLocalMachine: false
    },
    limitations: [
      '统计只反映本机同仓库历史，不能替代当前版本化风险策略或人工判断。',
      '离线样本可能存在选择偏差；置信度仅由合格样本量分档，不是经生产校准的概率。',
      'Verification 建议只返回 Profile 与命令指纹，不返回命令文本、项目路径或验证输出。',
      '任何建议均不会自动修改预算、Verification Profile、无人值守开关或执行授权。'
    ]
  }
  writeStructuredLog({
    eventType: 'recommendation.historical_evaluated',
    outcome: 'advisory',
    attributes: {
      projectKeySha256,
      trustedSamples: normalized.samples.length,
      excludedSamples: normalized.excluded,
      riskStatus: report.risk.status,
      budgetStatus: report.budget.status,
      verificationStatus: report.verification.status
    }
  })
  return report
}
