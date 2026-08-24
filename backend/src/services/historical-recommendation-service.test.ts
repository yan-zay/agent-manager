import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  calculateHistoricalRecommendations,
  HISTORICAL_RECOMMENDATION_MIN_SAMPLES,
  normalizeHistoricalRecommendationRequest,
  normalizeHistoricalSampleRows,
  type HistoricalTaskSample
} from './historical-recommendation-service.js'
import {
  buildVerificationProfileSnapshot,
  type VerificationProfileSnapshot
} from './verification-baseline-service.js'
import { sha256Json, type RiskPolicyInput } from './risk-policy-service.js'

const MIB = 1024 * 1024

const profile = buildVerificationProfileSnapshot('stored', 'CI', 'v1', [
  {
    name: 'test',
    command: 'npm test',
    required: true,
    timeout: 120_000
  }
])

const limits = {
  tokens: 2_000_000,
  estimatedCostUsd: 100,
  wallClockMs: 4 * 60 * 60 * 1000,
  artifactBytes: 256 * MIB,
  outputBytes: 64 * MIB,
  processRssBytes: 2 * 1024 * MIB
}

function sample(
  index: number,
  overrides: Partial<HistoricalTaskSample> = {},
  sampleProfile: VerificationProfileSnapshot = profile
): HistoricalTaskSample {
  return {
    createdAt: new Date(
      `2026-08-${String((index % 20) + 1).padStart(2, '0')}T00:00:00.000Z`
    ),
    taskStatus: 'completed',
    riskLevel: 'low',
    expectedChangedFiles: 5 + index,
    expectedChangedBytes: 10_000 + index * 1_000,
    tokensUsed: 10_000 + index * 1_000,
    estimatedCostUsdUsed: 1 + index / 10,
    artifactBytesUsed: (5 + index) * MIB,
    outputBytesUsed: (1 + index) * MIB,
    peakProcessRssBytes: (100 + index) * MIB,
    executeRuns: 1,
    completedExecuteRuns: 1,
    failedExecuteRuns: 0,
    cancelledExecuteRuns: 0,
    wallClockMs: (10 + index) * 60_000,
    invocationCount: 3,
    failedInvocations: 0,
    budgetBlocks: 0,
    baselineProfileSha256: sampleProfile.profileSha256,
    baselineEvidenceSha256: 'e'.repeat(64),
    ...overrides
  }
}

describe('historical recommendation request validation', () => {
  it('canonicalizes an allowed local path and rejects unsafe windows and risk contexts', () => {
    const directory = mkdtempSync(
      join(process.cwd(), '.tmp-ai-factory-recommendations-')
    )
    const previous = process.env.AI_FACTORY_PROJECT_ROOTS
    process.env.AI_FACTORY_PROJECT_ROOTS = directory
    try {
      const parsed = normalizeHistoricalRecommendationRequest({
        projectPath: directory,
        windowDays: 90,
        riskContext: {
          expectedPaths: ['src/**'],
          expectedChangedFiles: 3,
          expectedChangedBytes: 4096
        }
      })
      assert.equal(parsed.windowDays, 90)
      assert.equal(parsed.riskContext?.expectedChangedFiles, 3)
      assert.throws(
        () =>
          normalizeHistoricalRecommendationRequest({
            projectPath: directory,
            windowDays: 7
          }),
        /windowDays/
      )
      assert.throws(
        () =>
          normalizeHistoricalRecommendationRequest({
            projectPath: directory,
            riskContext: {
              expectedPaths: ['../outside'],
              expectedChangedFiles: 1,
              expectedChangedBytes: 1
            }
          }),
        /repository-relative/
      )
    } finally {
      if (previous === undefined) delete process.env.AI_FACTORY_PROJECT_ROOTS
      else process.env.AI_FACTORY_PROJECT_ROOTS = previous
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('historical recommendation evidence normalization', () => {
  it('excludes non-terminal, inconsistent, corrupt, unsafe, and malformed samples', () => {
    const inputs: RiskPolicyInput = {
      repositoryPath: '/local/repository',
      pathPolicy: { allow: ['src/**'], deny: [] },
      riskContext: {
        expectedPaths: ['src/**'],
        expectedChangedFiles: 4,
        expectedChangedBytes: 8192
      },
      verificationCommandCount: 1,
      hasVerificationWaiver: false,
      budget: {
        estimatedCostUsd: 10,
        wallClockMs: 60_000,
        artifactBytes: MIB
      },
      requestedDirectExecution: false
    }
    const row = {
      task_id: '1',
      task_status: 'completed',
      created_at: '2026-08-01T00:00:00.000Z',
      risk_level: 'low',
      policy_inputs: JSON.stringify(inputs),
      input_sha256: sha256Json(inputs),
      tokens_used: 10_000,
      estimated_cost_usd_used: '1.25',
      artifact_bytes_used: MIB,
      output_bytes_used: MIB,
      peak_process_rss_bytes: 128 * MIB,
      execute_runs: 1,
      completed_execute_runs: 1,
      failed_execute_runs: 0,
      cancelled_execute_runs: 0,
      wall_clock_ms: 60_000,
      invocation_count: 3,
      failed_invocations: 0,
      budget_blocks: 0,
      baseline_profile_sha256: profile.profileSha256,
      baseline_evidence_sha256: 'e'.repeat(64)
    }
    const normalized = normalizeHistoricalSampleRows([
      row,
      { ...row, task_id: '2', input_sha256: '0'.repeat(64) },
      {
        ...row,
        task_id: '3',
        baseline_profile_sha256: 'not-a-hash'
      },
      { ...row, task_id: '4', tokens_used: '9007199254740992' },
      { ...row, task_id: '5', task_status: 'executing' },
      { ...row, task_id: '6', execute_runs: 2 }
    ])
    assert.equal(normalized.samples.length, 1)
    assert.equal(normalized.excluded, 5)
    assert.equal(normalized.samples[0].expectedChangedFiles, 4)
  })
})

describe('historical recommendations', () => {
  it('fails closed as unavailable below the fixed evidence threshold', () => {
    const samples = Array.from(
      { length: HISTORICAL_RECOMMENDATION_MIN_SAMPLES - 1 },
      (_value, index) => sample(index)
    )
    const result = calculateHistoricalRecommendations(samples, profile, limits)
    assert.equal(result.risk.status, 'unavailable')
    assert.equal(result.budget.status, 'unavailable')
    assert.equal(result.verification.status, 'unavailable')
  })

  it('returns deterministic, explainable recommendations without command or path content', () => {
    const samples = Array.from({ length: 12 }, (_value, index) => sample(index))
    const context = {
      expectedPaths: ['sensitive/internal/**'],
      expectedChangedFiles: 100,
      expectedChangedBytes: 10_000_000
    }
    const first = calculateHistoricalRecommendations(
      samples,
      profile,
      limits,
      context
    )
    const second = calculateHistoricalRecommendations(
      samples,
      profile,
      limits,
      context
    )
    assert.deepEqual(first, second)
    assert.equal(first.risk.status, 'available')
    assert.equal(
      first.risk.status === 'available' && first.risk.recommendation.level,
      'high'
    )
    assert.equal(first.budget.status, 'available')
    assert.equal(first.verification.status, 'available')
    assert.equal(
      first.verification.status === 'available' &&
        first.verification.recommendation.action,
      'retain_current'
    )
    const serialized = JSON.stringify(first)
    assert.equal(serialized.includes('npm test'), false)
    assert.equal(serialized.includes('sensitive/internal'), false)
    assert.match(serialized, /commandFingerprints/)
  })

  it('separates successful budget samples and flags verification profiles with adverse evidence', () => {
    const samples = Array.from({ length: 14 }, (_value, index) =>
      sample(
        index,
        index < 2
          ? {
              taskStatus: 'failed',
              completedExecuteRuns: 0,
              failedExecuteRuns: 1,
              failedInvocations: 1
            }
          : {}
      )
    )
    const result = calculateHistoricalRecommendations(samples, profile, limits)
    assert.equal(result.budget.status, 'available')
    assert.equal(
      result.budget.status === 'available' &&
        result.budget.recommendation.successfulSamples,
      12
    )
    assert.equal(result.verification.status, 'available')
    assert.equal(
      result.verification.status === 'available' &&
        result.verification.recommendation.action,
      'strengthen_or_diagnose'
    )
    assert.equal(result.risk.status, 'available')
    assert.equal(
      result.risk.status === 'available' && result.risk.recommendation.level,
      'medium'
    )
  })

  it('marks an unpriced cost dimension unavailable and caps suggestions at hard limits', () => {
    const smallLimits = {
      ...limits,
      tokens: 15_000,
      estimatedCostUsd: 1,
      wallClockMs: 12 * 60_000
    }
    const samples = Array.from({ length: 10 }, (_value, index) =>
      sample(index, { estimatedCostUsdUsed: 0 })
    )
    const result = calculateHistoricalRecommendations(
      samples,
      profile,
      smallLimits
    )
    assert.equal(result.budget.status, 'available')
    if (result.budget.status !== 'available') return
    assert.equal(
      result.budget.recommendation.dimensions.estimatedCostUsd.status,
      'unavailable'
    )
    assert.equal(
      result.budget.recommendation.dimensions.tokens.recommendedLimit,
      15_000
    )
    assert.equal(
      result.budget.recommendation.dimensions.tokens.cappedByHardLimit,
      true
    )
  })
})
