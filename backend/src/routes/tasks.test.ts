import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTaskChatPrompt,
  canStartExecutionFromStatus,
  canStartTaskExecution,
  EXECUTION_START_STATUSES,
  getReviewResumeState,
  getTaskDependencyIdsValidationError,
  getTaskPathPolicyValidationError,
  isValidTaskListOrder,
  isValidRetryMode,
  isValidStatus,
  isValidTaskId,
  normalizeImportedTaskData,
  VALID_RETRY_MODES,
  VALID_STATUSES,
  validateCreateTaskBody,
} from './tasks.js'
import { getSafeErrorMessage } from '../utils/http.js'
import type { TaskSession } from '../types/session.js'

describe('Tasks route production validation', () => {
  describe('isValidTaskId', () => {
    it('accepts positive BIGINT-compatible decimal IDs', () => {
      assert.equal(isValidTaskId('1'), true)
      assert.equal(isValidTaskId('9223372036854775807'), true)
    })

    it('rejects malformed and non-positive IDs', () => {
      for (const id of [
        '',
        '0',
        '00',
        '01',
        '-1',
        '1.5',
        '12abc',
        '9223372036854775808',
        '1'.repeat(100),
      ]) {
        assert.equal(isValidTaskId(id), false, id)
      }
    })
  })

  describe('isValidStatus', () => {
    it('accepts every production task state', () => {
      for (const status of VALID_STATUSES) assert.equal(isValidStatus(status), true)
      assert.deepEqual(VALID_STATUSES, [
        'planning',
        'plan_ready',
        'approved',
        'executing',
        'reviewing',
        'awaiting_acceptance',
        'completed',
        'failed',
        'cancelled',
      ])
    })

    it('rejects non-task states', () => {
      for (const status of ['', 'pending', 'running', 'PLANNING']) {
        assert.equal(isValidStatus(status), false)
      }
    })
  })

  describe('isValidRetryMode', () => {
    it('accepts only supported retry strategies', () => {
      assert.deepEqual(VALID_RETRY_MODES, ['current', 'rollback', 'clean'])
      for (const mode of VALID_RETRY_MODES) assert.equal(isValidRetryMode(mode), true)
      for (const mode of ['', 'reset', 'CURRENT', 1, null]) {
        assert.equal(isValidRetryMode(mode), false)
      }
    })
  })

  describe('execution start states', () => {
    it('allows human rework from awaiting acceptance without opening cancelled/completed tasks', () => {
      assert.deepEqual(EXECUTION_START_STATUSES, [
        'approved',
        'reviewing',
        'awaiting_acceptance',
        'failed',
      ])
      for (const status of EXECUTION_START_STATUSES) {
        assert.equal(canStartExecutionFromStatus(status), true)
      }
      for (const status of [
        'planning',
        'plan_ready',
        'executing',
        'completed',
        'cancelled',
      ] as const) {
        assert.equal(canStartExecutionFromStatus(status), false)
      }
    })

    it('allows only unattended tasks to recover directly from plan_ready', () => {
      assert.equal(canStartTaskExecution({ status: 'plan_ready', autoExecute: true }), true)
      assert.equal(canStartTaskExecution({ status: 'plan_ready', autoExecute: false }), false)
      assert.equal(canStartTaskExecution({ status: 'approved', autoExecute: false }), true)
      assert.equal(canStartTaskExecution({ status: 'completed', autoExecute: true }), false)
    })
  })

  describe('composite task API validation', () => {
    it('allows explicit empty/valid dependency replacements and supported queue orders', () => {
      assert.equal(getTaskDependencyIdsValidationError([], '9'), null)
      assert.equal(getTaskDependencyIdsValidationError(['1', '2'], '9'), null)
      assert.equal(getTaskDependencyIdsValidationError(['9223372036854775807'], '9'), null)
      assert.equal(isValidTaskListOrder('updated'), true)
      assert.equal(isValidTaskListOrder('dependency-readiness'), true)
      assert.equal(isValidTaskListOrder('priority'), false)
    })

    it('rejects self edges, duplicates, numeric JSON IDs, malformed IDs, and oversized graphs', () => {
      assert.match(getTaskDependencyIdsValidationError(['9'], '9') || '', /itself/)
      assert.match(getTaskDependencyIdsValidationError(['1', '1'], '9') || '', /duplicates/)
      assert.match(getTaskDependencyIdsValidationError([1], '9') || '', /string IDs/)
      assert.match(getTaskDependencyIdsValidationError(['0'], '9') || '', /string IDs/)
      assert.match(getTaskDependencyIdsValidationError(['01'], '9') || '', /string IDs/)
      assert.match(
        getTaskDependencyIdsValidationError(
          Array.from({ length: 101 }, (_, index) => String(index + 1)),
          '999'
        ) || '',
        /at most 100/
      )
    })
  })

  describe('create task body validation', () => {
    it('accepts typed task input and rejects coercion-prone values', () => {
      assert.equal(
        validateCreateTaskBody({
          name: 'task',
          requirement: 'requirement',
          autoExecute: false,
          dependencyTaskIds: ['1', '2']
        }),
        null
      )
      assert.match(validateCreateTaskBody(null) || '', /object/)
      assert.match(validateCreateTaskBody({ name: ' ', requirement: 'x' }) || '', /name/)
      assert.match(
        validateCreateTaskBody({ name: 'task', requirement: 'x', autoExecute: 'false' }) || '',
        /autoExecute must be boolean/
      )
      assert.match(
        validateCreateTaskBody({ name: 'task', requirement: 'x', autoExecute: true }) || '',
        /projectPath/
      )
      assert.match(
        validateCreateTaskBody({
          name: 'task',
          requirement: 'x',
          projectPath: 'D:/projects/demo',
          autoExecute: true
        }) || '',
        /directExecutionRiskAccepted=true/
      )
      assert.equal(
        validateCreateTaskBody({
          name: 'task',
          requirement: 'x',
          projectPath: 'D:/projects/demo',
          autoExecute: true,
          directExecutionRiskAccepted: true,
          riskContext: {
            expectedPaths: ['src/**'],
            expectedChangedFiles: 5,
            expectedChangedBytes: 5000
          }
        }),
        null
      )
      assert.equal(
        validateCreateTaskBody({
          name: 'task',
          requirement: 'x',
          projectPath: 'D:/repo',
          pathPolicy: { allow: ['src/**'], deny: ['src/secrets/**'] },
          verificationWaiver: {
            reason: '该项目没有可执行验证命令，采用人工验收。',
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
          }
        }),
        null
      )
      assert.match(
        validateCreateTaskBody({
          name: 'task',
          requirement: 'x',
          verificationWaiver: { reason: 'too short' }
        }) || '',
        /between 10 and 1000/
      )
      assert.match(
        validateCreateTaskBody({
          name: 'task',
          requirement: 'x',
          projectPath: 'D:/repo',
          verificationWaiver: {
            reason: '该项目没有可执行验证命令，采用人工验收。',
            expiresAt: new Date(Date.now() - 1000).toISOString()
          }
        }) || '',
        /future ISO timestamp within 30 days/
      )
      assert.match(
        validateCreateTaskBody({
          name: 'task',
          requirement: 'x',
          projectPath: 'D:/repo',
          verificationWaiver: {
            reason: '该项目没有可执行验证命令，采用人工验收。',
            expiresAt: new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString()
          }
        }) || '',
        /future ISO timestamp within 30 days/
      )
    })

    it('rejects absolute and parent-traversing path policy patterns', () => {
      assert.equal(
        getTaskPathPolicyValidationError({ allow: ['src/**'], deny: ['generated/**'] }),
        null
      )
      assert.match(
        getTaskPathPolicyValidationError({ allow: ['../outside/**'], deny: [] }) || '',
        /repository-relative/
      )
      assert.match(
        getTaskPathPolicyValidationError({ allow: ['C:/outside/**'], deny: [] }) || '',
        /repository-relative/
      )
    })

    it('requires no risk acknowledgement for ordinary tasks and strips imported authorization', () => {
      assert.equal(validateCreateTaskBody({ name: 'task', requirement: 'x' }), null)
      assert.deepEqual(
        normalizeImportedTaskData({
          name: 'imported',
          requirement: 'historical task',
          autoExecute: true,
          directExecutionRiskAccepted: true,
          dependencyTaskIds: ['42'],
          verificationWaiver: {
            reason: 'historical waiver cannot authorize this import',
            expiresAt: '2099-08-13T00:00:00.000Z'
          }
        }),
        {
          name: 'imported',
          requirement: 'historical task',
          autoExecute: false
        }
      )
    })
  })
})

describe('Tasks route self-contained chat context', () => {
  it('includes task state, plan, history, and the current user message', () => {
    const task = {
      requirement: '实现控制面',
      status: 'reviewing',
      finalPlan: { content: '最终方案内容' },
      messages: [
        {
          role: 'B',
          type: 'review',
          content: '审查上下文',
        },
      ],
    } as unknown as TaskSession
    const prompt = buildTaskChatPrompt(task, '现在应该怎么处理？')
    assert.match(prompt, /实现控制面/)
    assert.match(prompt, /reviewing/)
    assert.match(prompt, /最终方案内容/)
    assert.match(prompt, /审查上下文/)
    assert.match(prompt, /现在应该怎么处理/)
    assert.match(prompt, /不要修改任何文件/)
  })
})

describe('Tasks route production error masking', () => {
  it('masks internal details in production', () => {
    const original = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      assert.equal(getSafeErrorMessage(new Error('secret'), 'request failed'), 'request failed')
    } finally {
      process.env.NODE_ENV = original
    }
  })

  it('keeps actionable details in development', () => {
    const original = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'
    try {
      assert.equal(getSafeErrorMessage(new Error('details'), 'request failed'), 'details')
    } finally {
      process.env.NODE_ENV = original
    }
  })
})

describe('Tasks route review resume gate', () => {
  const issue = (
    decision?: 'adopted' | 'rejected' | 'deferred',
    source?: 'review' | 'verification'
  ) => ({
    id: `${source || 'review'}-${decision || 'pending'}`,
    source: source || ('review' as const),
    severity: 'major' as const,
    description: 'test issue',
    decision,
  })

  it('only considers issues from the latest paused execute run', () => {
    const result = getReviewResumeState(
      {
        codeReviews: [
          {
            id: 'old',
            runId: '10',
            agent: 'B',
            version: 1,
            issues: [issue()],
            suggestions: [],
            overallAssessment: '',
            timestamp: new Date(),
          },
          {
            id: 'current',
            runId: '11',
            agent: 'C',
            version: 1,
            issues: [issue('adopted')],
            suggestions: [],
            overallAssessment: '',
            timestamp: new Date(),
          },
        ],
      },
      [
        { id: '11', runType: 'execute', status: 'paused' },
        { id: '10', runType: 'execute', status: 'paused' },
      ]
    )

    assert.equal(result.pausedRun?.id, '11')
    assert.equal(result.currentIssues.length, 1)
    assert.equal(result.unresolved.length, 0)
  })

  it('blocks deferred and pending reviewer issues but ignores verification issues', () => {
    const result = getReviewResumeState(
      {
        codeReviews: [
          {
            id: 'current',
            runId: '12',
            agent: 'B',
            version: 1,
            issues: [
              issue('deferred'),
              issue(undefined),
              issue('adopted'),
              issue('adopted', 'verification'),
            ],
            suggestions: [],
            overallAssessment: '',
            timestamp: new Date(),
          },
        ],
      },
      [{ id: '12', runType: 'execute', status: 'paused' }]
    )

    assert.equal(result.currentIssues.length, 3)
    assert.equal(result.unresolved.length, 2)
    assert.deepEqual(
      result.unresolved.map(item => item.decision),
      ['deferred', undefined]
    )
  })

  it('ignores reviewer evidence invalidated by a changed snapshot or guidance', () => {
    const result = getReviewResumeState(
      {
        codeReviews: [
          {
            id: 'stale',
            runId: '13',
            workspaceSnapshotId: 'sha256:old',
            invalidatedAt: new Date(),
            invalidatedReason: 'workspace snapshot changed',
            agent: 'C',
            version: 1,
            issues: [issue()],
            suggestions: [],
            overallAssessment: '',
            timestamp: new Date(),
          },
        ],
      },
      [{ id: '13', runType: 'execute', status: 'paused' }]
    )

    assert.equal(result.currentIssues.length, 0)
    assert.equal(result.unresolved.length, 0)
  })
})
