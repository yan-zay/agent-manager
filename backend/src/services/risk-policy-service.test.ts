import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_RISK_POLICY,
  DirectExecutionPolicyDeniedError,
  enforceDirectExecutionPolicyWithClient,
  evaluateRiskPolicy,
  sanitizeTaskTemplate,
  sha256Json
} from './risk-policy-service.js'
import type { DbClient } from '../db.js'

const stored = {
  version: 4,
  policy: DEFAULT_RISK_POLICY,
  policySha256: sha256Json(DEFAULT_RISK_POLICY)
}

function safeInput() {
  return {
    repositoryPath: 'D:/work/product',
    pathPolicy: {
      allow: ['src/**', 'test/**'],
      deny: ['**/.env*', '**/*secret*']
    },
    riskContext: {
      expectedPaths: ['src/api/**', 'test/api/**'],
      expectedChangedFiles: 8,
      expectedChangedBytes: 120_000
    },
    verificationCommandCount: 2,
    hasVerificationWaiver: false,
    budget: {
      estimatedCostUsd: 10,
      wallClockMs: 3_600_000,
      artifactBytes: 50_000_000
    },
    requestedDirectExecution: true
  }
}

describe('risk policy', () => {
  it('allows scoped, verified, budgeted direct execution with a versioned explanation', () => {
    const decision = evaluateRiskPolicy(stored, safeInput())
    assert.equal(decision.policyVersion, 4)
    assert.equal(decision.riskLevel, 'low')
    assert.equal(decision.directExecutionAllowed, true)
    assert.equal(decision.requestedDirectExecution, true)
    assert.match(decision.reasons[0], /未命中高风险策略/)
    assert.equal(decision.inputSha256.length, 64)
  })

  for (const [label, overrides] of [
    ['protected path', { riskContext: { ...safeInput().riskContext, expectedPaths: ['.github/workflows/**'] } }],
    ['large change', { riskContext: { ...safeInput().riskContext, expectedChangedFiles: 51 } }],
    ['missing verification', { verificationCommandCount: 0 }],
    ['verification waiver', { hasVerificationWaiver: true }],
    [
      'excess budget',
      {
        budget: {
          ...safeInput().budget,
          estimatedCostUsd: DEFAULT_RISK_POLICY.maxEstimatedCostUsd + 1
        }
      }
    ]
  ] as Array<[string, Partial<ReturnType<typeof safeInput>>]>) {
    it(`forces high-risk ${label} back to human approval`, () => {
      const decision = evaluateRiskPolicy(stored, { ...safeInput(), ...overrides })
      assert.equal(decision.riskLevel, 'high')
      assert.equal(decision.directExecutionAllowed, false)
      assert.ok(decision.reasons.length > 0)
    })
  }

  it('requires a non-empty enforced allow scope and keeps expected paths within it', () => {
    const emptyAllow = evaluateRiskPolicy(stored, {
      ...safeInput(),
      pathPolicy: { allow: [], deny: ['**/.env*', '**/*secret*'] }
    })
    assert.equal(emptyAllow.directExecutionAllowed, false)
    assert.ok(emptyAllow.reasons.some(reason => reason.includes('非空 allow')))

    const escapedExpectedPath = evaluateRiskPolicy(stored, {
      ...safeInput(),
      pathPolicy: {
        allow: ['src/**'],
        deny: ['**/.env*', '**/*secret*']
      },
      riskContext: { ...safeInput().riskContext, expectedPaths: ['docs/**'] }
    })
    assert.equal(escapedExpectedPath.directExecutionAllowed, false)
    assert.ok(escapedExpectedPath.reasons.some(reason => reason.includes('allow 作用域')))
  })

  it('requires exact deny exclusions when a broad allow intersects wildcard protected paths', () => {
    const wildcardPolicy = {
      ...DEFAULT_RISK_POLICY,
      protectedPaths: ['**/.env*', '**/*secret*']
    }
    const wildcardStored = {
      version: 5,
      policy: wildcardPolicy,
      policySha256: sha256Json(wildcardPolicy)
    }
    const withoutExclusions = evaluateRiskPolicy(wildcardStored, {
      ...safeInput(),
      pathPolicy: { allow: ['src/**'], deny: [] }
    })
    assert.equal(withoutExclusions.directExecutionAllowed, false)
    assert.ok(withoutExclusions.reasons.some(reason => reason.includes('受保护区域')))

    const exactExclusions = evaluateRiskPolicy(wildcardStored, safeInput())
    assert.equal(exactExclusions.directExecutionAllowed, true)
  })

  it('strips every field that could implicitly enable direct execution or inherit a waiver', () => {
    const template = sanitizeTaskTemplate({
      requirement: 'fix tests',
      autoExecute: true,
      directExecutionRiskAccepted: true,
      verificationWaiver: { reason: 'never inherit' },
      pathPolicy: { allow: ['test/**'], deny: [] }
    }) as unknown as Record<string, unknown>
    assert.equal(template.requirement, 'fix tests')
    assert.equal(template.autoExecute, undefined)
    assert.equal(template.directExecutionRiskAccepted, undefined)
    assert.equal(template.verificationWaiver, undefined)
  })

  it('allows a legacy unattended task only through an exact-plan persisted grant', async () => {
    const exactPlanSha256 = 'a'.repeat(64)
    const client: DbClient = {
      async query<T = unknown>() { return [] as T[] },
      async queryOne<T = unknown>(_sql: string, params?: unknown[]) {
        if (params?.[0] === 'legacy-task' && params?.[1] === exactPlanSha256) {
          return { id: '41' } as T
        }
        return null
      },
      async execute() { throw new Error('legacy compatibility must not create new evidence') }
    }

    assert.equal(
      await enforceDirectExecutionPolicyWithClient(
        client,
        'legacy-task',
        'request:legacy',
        exactPlanSha256
      ),
      undefined
    )
    await assert.rejects(
      enforceDirectExecutionPolicyWithClient(
        client,
        'legacy-task',
        'request:wrong-plan',
        'b'.repeat(64)
      ),
      (error: unknown) =>
        error instanceof DirectExecutionPolicyDeniedError &&
        error.policyVersion === 0 &&
        /缺少可复算/.test(error.message)
    )
  })

  it('re-evaluates persisted inputs against the current policy before every new write run', async () => {
    const currentPolicy = {
      ...DEFAULT_RISK_POLICY,
      maxDirectChangedFiles: 1
    }
    const input = safeInput()
    const inserted: Array<{ sql: string; params?: unknown[] }> = []
    let profileCommands: unknown = [
      { name: 'tests', command: 'npm test', required: true, timeout: 120000 }
    ]
    const client: DbClient = {
      async query<T = unknown>(sql: string) {
        if (sql.includes('FROM verification_profiles')) {
          return [
            {
              name: 'Default',
              commands: JSON.stringify(profileCommands),
              updated_at: new Date('2026-08-13T00:00:00.000Z')
            }
          ] as T[]
        }
        return [] as T[]
      },
      async queryOne<T = unknown>(sql: string) {
        if (sql.includes('FROM risk_policy_versions')) {
          return {
            id: '9',
            version: 9,
            policy_json: JSON.stringify(currentPolicy),
            policy_sha256: sha256Json(currentPolicy),
            created_by: 'local-user',
            created_at: new Date('2026-08-13T00:00:00.000Z')
          } as T
        }
        if (sql.includes('FROM task_policy_decisions')) {
          return {
            inputs: JSON.stringify(input),
            input_sha256: sha256Json(input)
          } as T
        }
        if (sql.includes('FROM tasks WHERE id')) {
          return {
            project_path: 'D:/work/product',
            source_project_path: null,
            path_policy: JSON.stringify(input.pathPolicy),
            verification_waiver: null
          } as T
        }
        if (sql.includes('FROM task_resource_budgets')) {
          return {
            max_estimated_cost_usd: input.budget.estimatedCostUsd,
            max_wall_clock_ms: input.budget.wallClockMs,
            max_artifact_bytes: input.budget.artifactBytes
          } as T
        }
        return null
      },
      async execute(sql, params) {
        inserted.push({ sql, params })
        return { affectedRows: 1, insertId: '99' }
      }
    }

    profileCommands = [
      { name: 'unsafe', command: 'npm test && echo bypassed', required: true, timeout: 120000 }
    ]
    await assert.rejects(
      enforceDirectExecutionPolicyWithClient(
        client,
        'new-task',
        'request:invalid-profile',
        'c'.repeat(64)
      ),
      (error: unknown) =>
        error instanceof DirectExecutionPolicyDeniedError &&
        error.policyVersion === 0 &&
        error.reasons.some(reason => reason.includes('Verification Profile 已损坏'))
    )
    assert.equal(inserted.length, 0)
    profileCommands = [
      { name: 'tests', command: 'npm test', required: true, timeout: 120000 }
    ]

    await assert.rejects(
      enforceDirectExecutionPolicyWithClient(
        client,
        'new-task',
        'request:write-admission',
        'c'.repeat(64)
      ),
      (error: unknown) =>
        error instanceof DirectExecutionPolicyDeniedError &&
        error.policyVersion === 9 &&
        error.reasons.some(reason => reason.includes('超过直接执行上限'))
    )
    assert.equal(inserted.length, 1)
    assert.match(inserted[0].sql, /INSERT INTO task_policy_decisions/)
    assert.equal(inserted[0].params?.[1], 'pre_execution')
    assert.equal(inserted[0].params?.[2], 9)
    assert.equal(inserted[0].params?.[6], 1)
    assert.equal(inserted[0].params?.[7], 0)
  })
})
