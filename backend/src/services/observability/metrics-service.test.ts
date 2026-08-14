import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  calculateFaultTraceability,
  mapInvocationMetricRows,
  parseMetricsWindowMinutes
} from './metrics-service.js'

describe('observability metrics', () => {
  it('calculates dimension success rate and cost deterministically', () => {
    const [row] = mapInvocationMetricRows([
      {
        dimension_value: 'codex',
        total: '20',
        successful: '19',
        failed: '1',
        estimated_cost_usd: '1.25',
        input_tokens: '100',
        output_tokens: '50',
        average_duration_ms: '12.6'
      }
    ])
    assert.deepEqual(row, {
      value: 'codex',
      total: 20,
      successful: 19,
      failed: 1,
      successRate: 95,
      estimatedCostUsd: 1.25,
      inputTokens: 100,
      outputTokens: 50,
      averageDurationMs: 13
    })
  })

  it('proves at least 95 percent of faults can carry task correlation', () => {
    assert.deepEqual(calculateFaultTraceability(100, 95), {
      total: 100,
      withTaskId: 95,
      percentage: 95
    })
    assert.equal(calculateFaultTraceability(0, 0).percentage, 100)
  })

  it('bounds query windows', () => {
    assert.equal(parseMetricsWindowMinutes('5'), 5)
    assert.throws(() => parseMetricsWindowMinutes('0'), /between 1 and 43200/)
  })
})
