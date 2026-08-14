import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { taskBudgetInternals } from './task-resource-budget-service.js'

function snapshot(usage: Partial<{
  tokens: number
  estimatedCostUsd: number
  wallClockMs: number
  artifactBytes: number
  outputBytes: number
  peakProcessRssBytes: number
}> = {}) {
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
    costBasis: 'estimated_from_provider_reported_tokens' as const,
    startedAt: new Date(),
  }
}

describe('task hard budget boundaries', () => {
  it('allows an attempt to finish exactly at a boundary but blocks the next preflight', () => {
    const exact = snapshot({ tokens: 100 })
    assert.equal(taskBudgetInternals.exceeded(exact, true), undefined)
    assert.equal(taskBudgetInternals.exceeded(exact, false)?.dimension, 'tokens')
  })

  it('detects every independently enforced dimension after an overshoot', () => {
    const cases = [
      ['tokens', { tokens: 101 }],
      ['estimated_cost_usd', { estimatedCostUsd: 1.01 }],
      ['wall_clock', { wallClockMs: 1_001 }],
      ['artifact_bytes', { artifactBytes: 1_001 }],
      ['output_bytes', { outputBytes: 501 }],
      ['process_rss', { peakProcessRssBytes: 2_001 }],
    ] as const
    for (const [dimension, usage] of cases) {
      assert.equal(taskBudgetInternals.exceeded(snapshot(usage), true)?.dimension, dimension)
    }
  })

  it('retains an already persisted block even if current counters are below limits', () => {
    const blocked = {
      ...snapshot(),
      blocked: { dimension: 'tokens' as const, reason: 'persisted block' },
    }
    assert.equal(taskBudgetInternals.exceeded(blocked, false)?.reason, 'persisted block')
  })
})
