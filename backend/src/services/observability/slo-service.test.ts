import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_SLO_CONFIG,
  evaluateSloSignals,
  validateSloConfig,
  type SloSignal
} from './slo-service.js'

const now = new Date('2026-08-13T12:00:00.000Z')
const ago = (milliseconds: number) => new Date(now.getTime() - milliseconds)

describe('SLO evaluation', () => {
  it('triggers every critical signal within the bounded five-minute window', () => {
    const signals: SloSignal[] = [
      ...[4, 3, 2].map((minutes) => ({
        type: 'invocation' as const,
        occurredAt: ago(minutes * 60_000),
        taskId: '42',
        runId: '8',
        invocationId: String(minutes),
        requestId: 'request-42',
        provider: 'codex',
        phase: 'execute',
        success: false
      })),
      {
        type: 'queue_wait',
        occurredAt: ago(10_000),
        taskId: '42',
        value: 60_000
      },
      { type: 'recovery_failure', occurredAt: ago(20_000), taskId: '43' },
      {
        type: 'budget_block',
        occurredAt: ago(30_000),
        taskId: '44',
        dimension: 'estimated_cost_usd'
      },
      { type: 'containment_failure', occurredAt: ago(40_000), taskId: '45' }
    ]
    const alerts = evaluateSloSignals(signals, { ...DEFAULT_SLO_CONFIG }, now)
    assert.deepEqual(
      new Set(alerts.map((alert) => alert.alertType)),
      new Set([
        'consecutive_invocation_failures',
        'queue_wait_exceeded',
        'recovery_failures',
        'budget_blocked',
        'process_containment_failure'
      ])
    )
    assert.ok(
      alerts.every(
        (alert) => now.getTime() - alert.lastTriggeredAt.getTime() <= 300_000
      )
    )
    assert.ok(alerts.every((alert) => alert.taskId))
  })

  it('resets consecutive failures after a success and ignores stale failures', () => {
    const alerts = evaluateSloSignals(
      [
        {
          type: 'invocation',
          occurredAt: ago(7 * 60_000),
          taskId: '1',
          success: false
        },
        {
          type: 'invocation',
          occurredAt: ago(4 * 60_000),
          taskId: '1',
          success: false
        },
        {
          type: 'invocation',
          occurredAt: ago(3 * 60_000),
          taskId: '1',
          success: true
        },
        {
          type: 'invocation',
          occurredAt: ago(2 * 60_000),
          taskId: '1',
          success: false
        },
        {
          type: 'invocation',
          occurredAt: ago(1 * 60_000),
          taskId: '1',
          success: false
        }
      ],
      { ...DEFAULT_SLO_CONFIG },
      now
    )
    assert.equal(
      alerts.some(
        (alert) => alert.alertType === 'consecutive_invocation_failures'
      ),
      false
    )
  })

  it('rejects configurations that could detect critical alerts after five minutes', () => {
    assert.throws(
      () => validateSloConfig({ ...DEFAULT_SLO_CONFIG, windowMinutes: 6 }),
      /between 1 and 5/
    )
    assert.throws(
      () =>
        validateSloConfig({
          ...DEFAULT_SLO_CONFIG,
          evaluationIntervalMs: 60_001
        }),
      /between 1000 and 60000/
    )
  })
})
