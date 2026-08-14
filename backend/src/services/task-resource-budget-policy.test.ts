import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  createTaskBudgetAdmission,
  evaluateTaskBudgetPostflight,
  evaluateTaskBudgetPreflight,
  evaluateTaskBudgetUsage,
  normalizeBudgetNumber,
  snapshotTaskResourceBudget,
  type TaskBudgetSourceRow,
  type TaskResourceBudgetSnapshot,
} from './task-resource-budget-policy.js'

function snapshot(
  usage: Partial<TaskResourceBudgetSnapshot['usage']> = {}
): TaskResourceBudgetSnapshot {
  return {
    limits: {
      tokens: 100,
      estimatedCostUsd: 1,
      wallClockMs: 1_000,
      artifactBytes: 1_000,
      outputBytes: 500,
      processRssBytes: 2_000,
    },
    usage: {
      tokens: 0,
      estimatedCostUsd: 0,
      wallClockMs: 0,
      artifactBytes: 0,
      outputBytes: 0,
      peakProcessRssBytes: 0,
      ...usage,
    },
    costBasis: 'estimated_from_provider_reported_tokens',
    startedAt: new Date('2026-08-13T00:00:00.000Z'),
  }
}

function sourceRow(overrides: Partial<TaskBudgetSourceRow> = {}): TaskBudgetSourceRow {
  return {
    max_tokens: '100',
    max_estimated_cost_usd: '1.5',
    max_wall_clock_ms: 1_000,
    max_artifact_bytes: 2_000,
    max_output_bytes: 500,
    max_process_rss_bytes: 3_000,
    tokens_used: '7',
    estimated_cost_usd_used: '0.25',
    artifact_bytes_used: 20,
    output_bytes_used: 30,
    peak_process_rss_bytes: 40,
    blocked_dimension: null,
    blocked_reason: null,
    started_at: '2026-08-13T00:00:00.000Z',
    blocked_at: null,
    ...overrides,
  }
}

describe('task hard-budget pure policy', () => {
  it('normalizes database numeric values without admitting NaN or Infinity', () => {
    assert.equal(normalizeBudgetNumber('12.5'), 12.5)
    assert.equal(normalizeBudgetNumber(0), 0)
    assert.equal(normalizeBudgetNumber(undefined), 0)
    assert.equal(normalizeBudgetNumber('not-a-number'), 0)
    assert.equal(normalizeBudgetNumber(Number.POSITIVE_INFINITY), 0)
  })

  it('creates a typed snapshot from persisted counters and measured artifact bytes', () => {
    const converted = snapshotTaskResourceBudget(sourceRow(), 50, Date.parse('2026-08-13T00:00:00.250Z'))
    assert.deepEqual(converted.limits, {
      tokens: 100,
      estimatedCostUsd: 1.5,
      wallClockMs: 1_000,
      artifactBytes: 2_000,
      outputBytes: 500,
      processRssBytes: 3_000,
    })
    assert.deepEqual(converted.usage, {
      tokens: 7,
      estimatedCostUsd: 0.25,
      wallClockMs: 250,
      artifactBytes: 50,
      outputBytes: 30,
      peakProcessRssBytes: 40,
    })
    assert.equal(converted.blocked, undefined)
  })

  it('preserves an optional persisted block timestamp and clamps clock/artifact usage', () => {
    const beforeStart = Date.parse('2026-08-12T23:59:59.000Z')
    const withTimestamp = snapshotTaskResourceBudget(
      sourceRow({
        artifact_bytes_used: 80,
        blocked_dimension: 'tokens',
        blocked_reason: 'already blocked',
        blocked_at: '2026-08-13T00:00:02.000Z',
      }),
      50,
      beforeStart
    )
    assert.equal(withTimestamp.usage.wallClockMs, 0)
    assert.equal(withTimestamp.usage.artifactBytes, 80)
    assert.equal(withTimestamp.blocked?.at?.toISOString(), '2026-08-13T00:00:02.000Z')

    const withoutTimestamp = snapshotTaskResourceBudget(
      sourceRow({
        blocked_dimension: 'output_bytes',
        blocked_reason: 'blocked without timestamp',
      }),
      0
    )
    assert.equal(withoutTimestamp.blocked?.at, undefined)

    const incompleteBlock = snapshotTaskResourceBudget(
      sourceRow({ blocked_dimension: 'tokens', blocked_reason: null }),
      0
    )
    assert.equal(incompleteBlock.blocked, undefined)
  })

  it('permits postflight equality but rejects every dimension at the next preflight', () => {
    const exactCases = [
      ['tokens', { tokens: 100 }],
      ['estimated_cost_usd', { estimatedCostUsd: 1 }],
      ['wall_clock', { wallClockMs: 1_000 }],
      ['artifact_bytes', { artifactBytes: 1_000 }],
      ['output_bytes', { outputBytes: 500 }],
      ['process_rss', { peakProcessRssBytes: 2_000 }],
    ] as const
    for (const [dimension, usage] of exactCases) {
      const exact = snapshot(usage)
      assert.equal(evaluateTaskBudgetUsage(exact, 'postflight'), undefined)
      assert.equal(evaluateTaskBudgetUsage(exact, 'preflight')?.dimension, dimension)
    }
  })

  it('detects every independently overshot dimension after an invocation', () => {
    const overshootCases = [
      ['tokens', { tokens: 101 }],
      ['estimated_cost_usd', { estimatedCostUsd: 1.01 }],
      ['wall_clock', { wallClockMs: 1_001 }],
      ['artifact_bytes', { artifactBytes: 1_001 }],
      ['output_bytes', { outputBytes: 501 }],
      ['process_rss', { peakProcessRssBytes: 2_001 }],
    ] as const
    for (const [dimension, usage] of overshootCases) {
      assert.equal(evaluateTaskBudgetUsage(snapshot(usage), 'postflight')?.dimension, dimension)
    }
    assert.equal(evaluateTaskBudgetUsage(snapshot(), 'preflight'), undefined)
  })

  it('gives a persisted block priority over newly computed counters', () => {
    const blocked: TaskResourceBudgetSnapshot = {
      ...snapshot({ tokens: 101 }),
      blocked: { dimension: 'output_bytes', reason: 'persisted block' },
    }
    assert.deepEqual(evaluateTaskBudgetUsage(blocked, 'postflight'), blocked.blocked)
  })

  it('fails preflight closed when model pricing is unavailable after checking hard limits', () => {
    assert.equal(evaluateTaskBudgetPreflight(snapshot(), true, 'priced-model'), undefined)
    assert.match(
      evaluateTaskBudgetPreflight(snapshot(), false, 'unknown-model')?.reason || '',
      /unknown-model/
    )
    assert.match(evaluateTaskBudgetPreflight(snapshot(), false)?.reason || '', /unspecified/)
    assert.equal(
      evaluateTaskBudgetPreflight(snapshot({ tokens: 100 }), false, 'unknown-model')?.dimension,
      'tokens'
    )
  })

  it('fails postflight closed for missing usage, missing pricing, or an overshoot in priority order', () => {
    assert.equal(
      evaluateTaskBudgetPostflight(snapshot({ tokens: 101 }), {
        usageAvailable: false,
        pricingAvailable: false,
      })?.dimension,
      'token_usage_unavailable'
    )
    assert.equal(
      evaluateTaskBudgetPostflight(snapshot({ tokens: 101 }), {
        usageAvailable: true,
        pricingAvailable: false,
        model: 'unpriced',
      })?.dimension,
      'pricing_unavailable'
    )
    assert.equal(
      evaluateTaskBudgetPostflight(snapshot({ outputBytes: 501 }), {
        usageAvailable: true,
        pricingAvailable: true,
      })?.dimension,
      'output_bytes'
    )
    assert.equal(
      evaluateTaskBudgetPostflight(snapshot(), {
        usageAvailable: true,
        pricingAvailable: true,
      }),
      undefined
    )
  })

  it('calculates non-negative remaining budgets and keeps at least one millisecond', () => {
    assert.deepEqual(createTaskBudgetAdmission(snapshot({
      wallClockMs: 400,
      artifactBytes: 250,
      outputBytes: 100,
    })), {
      snapshot: snapshot({ wallClockMs: 400, artifactBytes: 250, outputBytes: 100 }),
      remainingWallClockMs: 600,
      remainingOutputBytes: 400,
      remainingArtifactBytes: 750,
      maxProcessRssBytes: 2_000,
    })
    const exhausted = createTaskBudgetAdmission(
      snapshot({ wallClockMs: 2_000, artifactBytes: 2_000, outputBytes: 1_000 })
    )
    assert.equal(exhausted.remainingWallClockMs, 1)
    assert.equal(exhausted.remainingOutputBytes, 0)
    assert.equal(exhausted.remainingArtifactBytes, 0)
  })
})
