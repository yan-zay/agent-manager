import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ExecutionProcessPanel from './ExecutionProcessPanel.vue'
import type { ChatMessage, CodeReview, ExecutionVersion, TaskMonitoring } from '../types/task.js'

const apiMocks = vi.hoisted(() => ({
  getTaskRuns: vi.fn(),
  getTaskMonitoring: vi.fn()
}))

vi.mock('../composables/useTaskApi.js', () => ({
  useTaskApi: () => apiMocks
}))

function requireValue<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Missing test fixture: ${label}`)
  return value
}

const emptyMonitoring: TaskMonitoring = {
  summary: {
    planIterations: 19,
    executionIterations: 9,
    totalIterations: 28,
    totalInvocations: 0,
    completedInvocations: 0,
    failedInvocations: 0,
    inputChars: 0,
    outputChars: 0,
    inputBytes: 0,
    outputBytes: 0,
    inputTokens: 0,
    outputTokens: 0,
    duration: 0
  },
  roles: [],
  rounds: [],
  invocations: []
}

function createExecutionVersions(): ExecutionVersion[] {
  return Array.from({ length: 9 }, (_, index) => {
    const version = index + 1
    return {
      version,
      runId: String(100 + version),
      diff: 'diff --git a/src/TimeController.java b/src/TimeController.java',
      tests: version === 9 ? '190 tests passed' : 'verification complete',
      changedFiles: 'M src/TimeController.java\nM README.md',
      baseCommit: '1ed7f5b1234567890',
      headCommit: '9abcdeffedcba9876',
      workspaceMode: 'strict_branch' as const,
      verificationResults:
        version === 9
          ? [
              {
                name: 'mvn test',
                command: 'mvn test',
                passed: true,
                output: 'BUILD SUCCESS',
                duration: 12_300,
                required: true,
                classification: 'passed',
                profileSha256: 'f'.repeat(64),
                profileVersion: '2026-08-13T00:00:00.000Z',
                baseCommit: '1ed7f5b1234567890',
                workspaceSnapshotId: `sha256:${'a'.repeat(64)}`
              },
              {
                name: 'API smoke',
                passed: true,
                output: 'HTTP 200',
                duration: 620,
                required: true
              }
            ]
          : undefined,
      report: '已实现时区转换 API，并补充服务层与 Controller 测试。',
      author: 'A',
      timestamp: new Date('2026-07-15T09:00:00Z')
    }
  })
}

function createCodeReviews(): CodeReview[] {
  return Array.from({ length: 17 }, (_, index) => {
    const version = (index % 9) + 1
    return {
      id: 'review-' + index,
      runId: String(100 + version),
      agent: index % 2 === 0 ? 'B' : 'C',
      version,
      issues: [],
      suggestions: [],
      overallAssessment: '审查通过',
      timestamp: new Date('2026-07-15T09:05:00Z')
    }
  })
}

function createMessages(): ChatMessage[] {
  return Array.from({ length: 352 }, (_, index) => ({
    id: 'message-' + index,
    role: index % 3 === 0 ? 'system' : index % 3 === 1 ? 'A' : 'B',
    type: index % 3 === 0 ? 'action' : index % 3 === 1 ? 'review' : 'decision',
    content: '第 ' + (index + 1) + ' 条持久化过程消息',
    timestamp: new Date('2026-07-15T09:10:00Z')
  }))
}

function mountPanel(overrides: Record<string, unknown> = {}) {
  return mount(ExecutionProcessPanel, {
    props: {
      taskId: '13',
      taskStatus: 'completed',
      currentIteration: 19,
      currentAgent: null,
      executionVersions: createExecutionVersions(),
      codeReviews: createCodeReviews(),
      messages: createMessages(),
      pathPolicy: { allow: [], deny: [] },
      verificationWaiver: null,
      ...overrides
    },
    global: {
      stubs: {
        'el-button': {
          template: '<button :aria-label="$attrs[\'aria-label\']"><slot /></button>'
        },
        'el-tag': { template: '<span class="el-tag"><slot /></span>' },
        'el-alert': {
          template: '<div class="el-alert">{{ title }}</div>',
          props: ['title']
        },
        'el-empty': {
          template: '<div class="el-empty">{{ description }}</div>',
          props: ['description']
        }
      }
    }
  })
}

describe('ExecutionProcessPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.getTaskRuns.mockResolvedValue([
      {
        id: '25',
        taskId: '13',
        runType: 'execute',
        status: 'completed',
        agentRole: 'A',
        result: { iterations: 9, converged: true },
        startedAt: '2026-07-15T08:00:00Z',
        completedAt: '2026-07-15T09:00:00Z'
      }
    ])
    apiMocks.getTaskMonitoring.mockResolvedValue(emptyMonitoring)
  })

  it('renders persisted execution evidence for a legacy task without invocation spans', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(apiMocks.getTaskRuns).toHaveBeenCalledWith('13')
    expect(apiMocks.getTaskMonitoring).toHaveBeenCalledWith('13')
    expect(wrapper.text()).toContain('代码审查 17 次')
    expect(wrapper.text()).toContain('9 个版本')
    expect(wrapper.findAll('.execution-version')).toHaveLength(9)
    expect(wrapper.findAll('.verification-item')).toHaveLength(2)
    expect(wrapper.text()).toContain('验证 2/2')
    expect(wrapper.text()).toContain('profile ffffffffffff')
    expect(wrapper.text()).toContain('通过')
    expect(wrapper.text()).toContain('此任务没有逐调用监控记录')
  })

  it('keeps a bounded but useful process-message fallback for 352-message tasks', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.findAll('.process-message')).toHaveLength(30)
    expect(wrapper.text()).toContain('最近 30 条')
    expect(wrapper.text()).toContain('第 352 条持久化过程消息')
  })

  it('shows an expired, exact-profile verification waiver as fail-closed', async () => {
    const wrapper = mountPanel({
      verificationWaiver: {
        id: 'waiver-1',
        reason: '该文档任务没有自动验证命令，采用人工逐页验收。',
        approvedBy: 'human',
        actor: { type: 'human', label: 'local-user' },
        approvedAt: '2026-08-12T00:00:00.000Z',
        expiresAt: '2026-08-12T01:00:00.000Z',
        scope: { kind: 'verification-coverage', profileSha256: 'f'.repeat(64) },
        auditRequestId: 'request-1'
      }
    })
    await flushPromises()
    expect(wrapper.text()).toContain('验证豁免已过期，门禁将自动阻断')
  })

  it('shows the active real invocation ahead of persisted history', async () => {
    apiMocks.getTaskMonitoring.mockResolvedValue({
      ...emptyMonitoring,
      summary: { ...emptyMonitoring.summary, totalInvocations: 1 },
      invocations: [
        {
          id: 'span-1',
          runId: '26',
          agentRole: 'A',
          sourceRoles: [],
          phase: 'execution',
          iteration: 10,
          provider: 'claude-code',
          readOnly: false,
          status: 'running',
          inputChars: 1200,
          outputChars: 0,
          inputTokens: 400,
          outputTokens: 0,
          duration: 0,
          startedAt: '2026-07-26T07:00:00Z'
        }
      ]
    })

    const wrapper = mountPanel({ taskStatus: 'executing', currentAgent: 'A' })
    await flushPromises()

    expect(wrapper.find('.live-indicator').exists()).toBe(true)
    expect(wrapper.text()).toContain('A 实现与修复')
    expect(wrapper.text()).toContain('第 10 轮')
  })

  it('renders persisted reviewer efficiency invariants without claiming unmeasured savings', async () => {
    apiMocks.getTaskMonitoring.mockResolvedValue({
      ...emptyMonitoring,
      reviewEfficiency: {
        reviewerOnlyRetry: {
          attempts: 3,
          failedAttempts: 1,
          avoidedAInvocations: 3,
          aInvocationsDuringRetry: 0,
          invariantSatisfied: true
        },
        verificationReuse: {
          observations: 4,
          duplicateExecutionsOnSameSnapshot: 0,
          invariantSatisfied: true
        },
        issueDecisions: {
          uniqueIssues: 2,
          decisionEligibleObservations: 4,
          humanDecisions: 2,
          duplicateDecisionsAvoided: 2,
          avoidanceRate: 0.5
        },
        adoptedIssueEvidence: {
          adopted: 2,
          withResolutionEvidence: 2,
          coverageRate: 1,
          invariantSatisfied: true
        }
      }
    })

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('审查效率证据')
    expect(wrapper.text()).toContain('A 空跑 0 次')
    expect(wrapper.text()).toContain('重复 0 次')
    expect(wrapper.text()).toContain('50%')
    expect(wrapper.text()).toContain('2 / 2 已有后续快照验证或审查证据')
  })

  it('attributes reviews to one version when a run contains multiple execution versions', async () => {
    const executionVersions: ExecutionVersion[] = [
      {
        version: 10,
        runId: 'same-run',
        diff: 'first diff',
        tests: 'first tests',
        workspaceMode: 'strict_branch',
        report: 'first report',
        author: 'A',
        timestamp: new Date('2026-07-15T09:00:00Z')
      },
      {
        version: 11,
        runId: 'same-run',
        diff: 'second diff',
        tests: 'second tests',
        workspaceMode: 'strict_branch',
        report: 'second report',
        author: 'A',
        timestamp: new Date('2026-07-15T09:10:00Z')
      }
    ]
    const codeReviews: CodeReview[] = [
      {
        id: 'first-review',
        runId: 'same-run',
        agent: 'B',
        version: 1,
        issues: [],
        suggestions: [],
        overallAssessment: 'first version review',
        timestamp: new Date('2026-07-15T09:05:00Z')
      },
      {
        id: 'second-review',
        runId: 'same-run',
        agent: 'C',
        version: 2,
        issues: [],
        suggestions: [],
        overallAssessment: 'second version review',
        timestamp: new Date('2026-07-15T09:15:00Z')
      }
    ]

    const wrapper = mountPanel({ executionVersions, codeReviews, messages: [] })
    await flushPromises()

    const versionRows = wrapper.findAll('.execution-version')
    expect(versionRows).toHaveLength(2)
    expect(versionRows[0].text()).toContain('second version review')
    expect(versionRows[0].text()).not.toContain('first version review')
    expect(versionRows[1].text()).toContain('first version review')
    expect(versionRows[1].text()).not.toContain('second version review')
    expect(versionRows[0].text()).toContain('审查 1 次')
    expect(versionRows[1].text()).toContain('审查 1 次')
  })

  it('keeps only the review invocation active and ignores decided historical issues', async () => {
    const executionVersions = createExecutionVersions()
    const latest = requireValue(executionVersions.at(-1), 'latest execution version')
    const codeReviews: CodeReview[] = [
      {
        id: 'resolved-review',
        runId: latest.runId,
        agent: 'B',
        version: latest.version,
        issues: [
          {
            severity: 'major',
            description: 'adopted issue',
            decision: 'adopted'
          },
          {
            severity: 'minor',
            description: 'rejected issue',
            decision: 'rejected'
          }
        ],
        suggestions: [],
        overallAssessment: 'issues decided',
        timestamp: new Date('2026-07-15T09:05:00Z')
      }
    ]
    apiMocks.getTaskMonitoring.mockResolvedValue({
      ...emptyMonitoring,
      summary: { ...emptyMonitoring.summary, totalInvocations: 1 },
      invocations: [
        {
          id: 'review-span',
          runId: latest.runId,
          agentRole: 'B',
          sourceRoles: ['A'],
          phase: 'code_review',
          iteration: latest.version,
          provider: 'codex',
          readOnly: true,
          status: 'running',
          inputChars: 1200,
          outputChars: 0,
          inputTokens: 400,
          outputTokens: 0,
          duration: 0,
          startedAt: '2026-07-26T07:00:00Z'
        }
      ]
    })

    const wrapper = mountPanel({
      taskStatus: 'executing',
      currentAgent: 'B',
      executionVersions,
      codeReviews
    })
    await flushPromises()

    const stages = wrapper.findAll('.stage-item')
    const implementationStage = requireValue(
      stages.find(stage => stage.text().includes('A 实现')),
      'implementation stage'
    )
    const reviewStage = requireValue(
      stages.find(stage => stage.text().includes('B / C 审查')),
      'review stage'
    )
    expect(implementationStage.classes()).toContain('stage-completed')
    expect(reviewStage.classes()).toContain('stage-active')
    expect(wrapper.findAll('.stage-active')).toHaveLength(1)

    wrapper.unmount()
    apiMocks.getTaskMonitoring.mockResolvedValue(emptyMonitoring)
    const resolvedWrapper = mountPanel({
      taskStatus: 'completed',
      currentAgent: null,
      executionVersions,
      codeReviews
    })
    await flushPromises()

    const resolvedReviewStage = requireValue(
      resolvedWrapper
        .findAll('.stage-item')
        .find(stage => stage.text().includes('B / C 审查')),
      'resolved review stage'
    )
    expect(resolvedReviewStage.classes()).toContain('stage-completed')
    expect(resolvedReviewStage.classes()).not.toContain('stage-attention')
  })
})
