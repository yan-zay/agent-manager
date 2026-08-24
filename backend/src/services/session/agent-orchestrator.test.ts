import { describe, it, mock } from 'node:test'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AgentOrchestrator,
  getPlanCompletenessError,
  hydrateClaudePlanOutput,
  shouldStartDevelopmentAfterPlan
} from './agent-orchestrator.js'
import {
  mergeTaskAgentConfigs,
  type SessionManager
} from './session-manager.js'
import type { AgentAdapter } from '../../types/agent.js'
import type {
  CodeIssue,
  TaskAgentConfig,
  TaskSession,
  VerificationResult
} from '../../types/session.js'
import { parseArgvCommand } from '../../utils/command-parser.js'

// 创建可测试的子类，暴露私有方法
class TestableOrchestrator extends AgentOrchestrator {
  public testParseCodeReview(agent: 'B' | 'C', content: string) {
    return this['parseCodeReview'](agent, content)
  }

  public testShouldConverge(content: string) {
    return this['shouldConverge'](content)
  }

  public testCheckConvergence(decision: { converged: boolean }) {
    return this['checkConvergence'](decision)
  }

  public testIsStopped(taskId: string) {
    return this['isTaskStopped'](taskId)
  }

  public testMarkStopped(taskId: string) {
    this['stopTasks'].add(taskId)
  }

  public testFinishIfStopped(
    taskId: string,
    event: 'plan:stopped' | 'execution:stopped'
  ) {
    return this['finishIfStopped'](taskId, event)
  }

  public testPrepareCancellation(taskId: string) {
    this['prepareTaskCancellation'](taskId)
  }

  public testSignal(taskId: string) {
    return this['getTaskSignal'](taskId)
  }

  public testClaim(
    taskId: string,
    type: 'plan' | 'execute',
    projectPath?: string
  ) {
    this['claimActiveRun'](taskId, type, projectPath)
  }

  public testRelease(taskId: string) {
    this['releaseActiveRun'](taskId)
  }

  public testExtractEvidence(
    content: string,
    workingDirectory: string,
    baseCommit: string
  ) {
    return this['extractEvidence'](content, workingDirectory, baseCommit, '1')
  }

  public testExecuteVerification(
    projectPath: string,
    command: string,
    envAllowlist: readonly string[] = []
  ) {
    return this['executeVerificationCommand'](
      projectPath,
      'verification-test',
      command,
      command,
      true,
      60000,
      envAllowlist
    )
  }

  public testExecuteVerificationForTask(
    projectPath: string,
    taskId: string,
    command: string,
    timeout: number
  ) {
    return this['executeVerificationCommand'](
      projectPath,
      taskId,
      command,
      command,
      true,
      timeout
    )
  }

  public testPauseForHumanReview(
    taskId: string,
    runId: string,
    iteration: number,
    issueCount: number
  ) {
    return this['pauseForHumanReview'](taskId, runId, iteration, issueCount)
  }

  public testCanCodeReviewConverge(
    results: Array<{
      role: 'B' | 'C'
      status: 'success' | 'failed' | 'skipped'
      hasIssues: boolean
      issueCount: number
    }>,
    verificationBlocked = false
  ) {
    return this['canCodeReviewConverge'](results, verificationBlocked)
  }

  public testCanPlanReviewConverge(
    reviews: Array<{
      role: 'B' | 'C'
      issues: Array<{
        severity: 'critical' | 'major' | 'minor' | 'info'
        description: string
      }>
      suggestions: string[]
      overallAssessment: string
    }>
  ) {
    return this['canPlanReviewConverge'](reviews)
  }

  public testIsInitialDevelopmentIteration(
    iteration: number,
    continuingExistingWork: boolean
  ) {
    return this['isInitialDevelopmentIteration'](
      iteration,
      continuingExistingWork
    )
  }

  public testIsContinuingExistingWork(
    retryMode: string | undefined,
    executionVersionCount: number,
    hasBaseCommit = false
  ) {
    return this['isContinuingExistingWork'](
      retryMode,
      executionVersionCount,
      hasBaseCommit
    )
  }

  public testCompactPromptEvidence(value: string, maxChars: number) {
    return this['compactPromptEvidence'](value, maxChars)
  }

  public testGetExecutionGuidance(session: Pick<TaskSession, 'messages'>) {
    return this['getExecutionGuidance'](session)
  }

  public testFormatAdoptedIssueForPrompt(issue: CodeIssue) {
    return this['formatAdoptedIssueForPrompt'](issue)
  }

  public testFormatVerificationEvidence(
    results?: Array<{
      name: string
      passed: boolean
      output: string
      duration: number
      required: boolean
      command?: string
      workspaceSnapshotId?: string
    }>
  ) {
    return this['formatVerificationEvidence'](results)
  }

  public testCreateVerificationCoverageResult(
    waiver: TaskSession['verificationWaiver'],
    reason = 'no commands'
  ) {
    return this['createVerificationCoverageResult'](waiver, reason)
  }

  public testVerifyStableWorkspace(
    initialEvidence: Awaited<
      ReturnType<TestableOrchestrator['testExtractEvidence']>
    >
  ) {
    return this['verifyStableWorkspace'](
      '',
      'D:/repo',
      'D:/repo',
      'verification-snapshot-task',
      '1',
      'base-commit',
      initialEvidence,
      null
    )
  }

  public testSetVerificationHooks(
    runVerification: () => Promise<VerificationResult[]>,
    extractEvidence: () => Promise<
      Awaited<ReturnType<TestableOrchestrator['testExtractEvidence']>>
    >
  ) {
    Object.defineProperty(this, 'runVerificationWithProfile', {
      value: async () => ({
        profile: {
          source: 'stored',
          name: 'test',
          version: 'test-v1',
          profileSha256: 'f'.repeat(64),
          commands: []
        },
        results: await runVerification()
      })
    })
    Object.defineProperty(this, 'extractEvidence', { value: extractEvidence })
  }

  public testStructuredReviewJsonSafetyRules() {
    return this['getStructuredReviewJsonSafetyRules']()
  }

  public testBuildPlanPrompt(session: TaskSession, iteration: number) {
    return this['buildPlanPrompt'](session, iteration)
  }

  public testGetPlanIterationLimit(ultracode: boolean, workflow: boolean) {
    return this['getPlanIterationLimit']({ ultracode, workflow })
  }

  public testGetExecutionIterationLimit(ultracode: boolean, workflow: boolean) {
    return this['getExecutionIterationLimit']({ ultracode, workflow })
  }

  public testRequestReviewFromAgent(
    session: TaskSession,
    agent: AgentAdapter,
    plan: string,
    planVersion: number
  ) {
    return this['requestReviewFromAgent'](
      session,
      agent,
      plan,
      planVersion,
      'test-plan-run',
      planVersion
    )
  }

  public testRequestPlanReviewFromAgentWithRetry(
    session: TaskSession,
    agent: AgentAdapter,
    plan: string,
    planVersion: number
  ) {
    return this['requestPlanReviewFromAgentWithRetry'](
      session,
      agent,
      plan,
      planVersion,
      'test-plan-run',
      planVersion
    )
  }

  public testRetryFailedCodeReviewer(
    role: 'B' | 'C',
    taskId: string,
    snapshotId: string | undefined
  ) {
    return this['retryFailedCodeReviewer'](
      role,
      taskId,
      'test-execute-run',
      2,
      snapshotId,
      undefined,
      'existing A report'
    )
  }

  public testSetCodeReviewContextCheck(
    check: (
      taskId: string,
      snapshotId: string | undefined,
      guidanceId: string | undefined
    ) => Promise<boolean>
  ) {
    Object.defineProperty(this, 'isCodeReviewContextCurrent', { value: check })
  }
}

function createStopStore() {
  const cancelledRuns: string[] = []
  const transitions: string[] = []
  const store = {
    getActiveTaskRuns: async () => [
      { id: '7', taskId: 'task-1', runType: 'execute', agentRole: 'A' },
      { id: '8', taskId: 'task-1', runType: 'execute', agentRole: 'A' }
    ],
    cancelTaskRunBoundary: async (_taskId: string, runId: string) => {
      cancelledRuns.push(runId)
      if (transitions.length === 0) transitions.push('cancelled')
      return true
    },
    transitionStatus: async (
      _taskId: string,
      _from: string[],
      status: string
    ) => {
      transitions.push(status)
      return true
    }
  } as unknown as SessionManager
  return { store, cancelledRuns, transitions }
}

function createMockAgent(overrides: Partial<AgentAdapter> = {}): AgentAdapter {
  const success = async () => ({ success: true, content: 'test', duration: 0 })
  return {
    role: 'A',
    name: 'Test Agent',
    cliPath: 'test-agent',
    isAvailable: async () => true,
    execute: success,
    generatePlan: success,
    reviewPlan: success,
    executeDevelopment: success,
    reviewCode: success,
    ...overrides
  }
}

describe('AgentOrchestrator', () => {
  describe('unattended plan handoff', () => {
    it('continues with the latest plan even when the plan loop did not converge', () => {
      assert.equal(shouldStartDevelopmentAfterPlan(true, true), true)
      assert.equal(shouldStartDevelopmentAfterPlan(true, false), true)
      assert.equal(shouldStartDevelopmentAfterPlan(false, true), false)
      assert.equal(shouldStartDevelopmentAfterPlan(false, false), false)
    })
  })

  describe('parseCodeReview', () => {
    // JSON 结构化输出测试
    it('parses JSON structured review', () => {
      const orch = new TestableOrchestrator()
      const content = `审查意见：发现安全问题。

\`\`\`json
{
  "issues": [
    {
      "severity": "critical",
      "description": "SQL 注入风险",
      "suggestion": "使用参数化查询"
    }
  ],
  "suggestions": ["使用 ORM"],
  "overallAssessment": "存在安全风险"
}
\`\`\``
      const result = orch.testParseCodeReview('B', content)
      assert.equal(result.issues.length, 1)
      assert.equal(result.issues[0].severity, 'critical')
      assert.equal(result.issues[0].description, 'SQL 注入风险')
      assert.equal(result.overallAssessment, '存在安全风险')
    })

    it('handles JSON with empty issues', () => {
      const orch = new TestableOrchestrator()
      const content = `\`\`\`json
{
  "issues": [],
  "suggestions": [],
  "overallAssessment": "没有问题"
}
\`\`\``
      const result = orch.testParseCodeReview('C', content)
      assert.equal(result.issues.length, 0)
      assert.equal(result.overallAssessment, '没有问题')
    })

    it('rejects unstructured text instead of guessing from keywords', () => {
      const orch = new TestableOrchestrator()
      assert.throws(
        () => orch.testParseCodeReview('B', '没有发现安全漏洞，代码质量良好'),
        /valid structured code review/
      )
    })

    it('rejects malformed structured review fields', () => {
      const orch = new TestableOrchestrator()
      assert.throws(() =>
        orch.testParseCodeReview(
          'C',
          JSON.stringify({
            issues: [
              { severity: 'major', line: '12', description: 'bad line type' }
            ],
            suggestions: [],
            overallAssessment: '存在问题'
          })
        )
      )
    })

    it('sets correct agent role', () => {
      const orch = new TestableOrchestrator()
      const content = JSON.stringify({
        issues: [],
        suggestions: [],
        overallAssessment: '没有发现重大问题'
      })
      const resultB = orch.testParseCodeReview('B', content)
      const resultC = orch.testParseCodeReview('C', content)

      assert.equal(resultB.agent, 'B')
      assert.equal(resultC.agent, 'C')
    })

    it('preserves every distinct reviewer issue without a fixed item cap', () => {
      const orch = new TestableOrchestrator()
      const issues = Array.from({ length: 101 }, (_, index) => ({
        severity: 'minor',
        description: `distinct issue ${index + 1}`,
        suggestion: `fix ${index + 1}`
      }))
      const suggestions = Array.from(
        { length: 101 },
        (_, index) => `suggestion ${index + 1}`
      )
      const result = orch.testParseCodeReview(
        'B',
        JSON.stringify({ issues, suggestions, overallAssessment: '完整审查' })
      )

      assert.equal(result.issues.length, 101)
      assert.equal(result.suggestions.length, 101)
    })
  })

  describe('shouldConverge', () => {
    // JSON 结构化输出测试
    it('detects convergence from JSON block with converged=true', () => {
      const orch = new TestableOrchestrator()
      const content = `决策分析：采纳所有建议。

\`\`\`json
{
  "converged": true,
  "reason": "所有问题已解决"
}
\`\`\``
      assert.ok(orch.testShouldConverge(content))
    })

    it('detects non-convergence from JSON block with converged=false', () => {
      const orch = new TestableOrchestrator()
      const content = `决策分析：需要继续优化。

\`\`\`json
{
  "converged": false,
  "reason": "还有性能问题待解决"
}
\`\`\``
      assert.ok(!orch.testShouldConverge(content))
    })

    // 关键词匹配测试（兼容模式）
    it('detects convergence with "不需要继续优化"', () => {
      const orch = new TestableOrchestrator()
      assert.ok(orch.testShouldConverge('经过分析，不需要继续优化'))
    })

    it('detects convergence with "无需继续优化"', () => {
      const orch = new TestableOrchestrator()
      assert.ok(orch.testShouldConverge('方案已经完善，无需继续优化'))
    })

    it('detects convergence with "不需要再调整"', () => {
      const orch = new TestableOrchestrator()
      assert.ok(orch.testShouldConverge('所有问题已解决，不需要再调整'))
    })

    it('detects convergence with "所有问题都已解决"', () => {
      const orch = new TestableOrchestrator()
      assert.ok(orch.testShouldConverge('经过修改，所有问题都已解决'))
    })

    it('detects convergence with "方案已经完善"', () => {
      const orch = new TestableOrchestrator()
      assert.ok(orch.testShouldConverge('经过多轮优化，方案已经完善'))
    })

    it('detects convergence with "converged"', () => {
      const orch = new TestableOrchestrator()
      assert.ok(orch.testShouldConverge('The solution has converged'))
    })

    it('detects convergence with "no further optimization needed"', () => {
      const orch = new TestableOrchestrator()
      assert.ok(orch.testShouldConverge('No further optimization needed'))
    })

    it('detects non-convergence with "需要继续优化"', () => {
      const orch = new TestableOrchestrator()
      assert.ok(!orch.testShouldConverge('需要继续优化方案'))
    })

    it('detects non-convergence with "存在性能问题"', () => {
      const orch = new TestableOrchestrator()
      assert.ok(!orch.testShouldConverge('方案存在性能问题，需要改进'))
    })

    it('returns false when no pattern found', () => {
      const orch = new TestableOrchestrator()
      assert.ok(!orch.testShouldConverge('这是方案内容'))
    })

    it('only checks last 500 characters', () => {
      const orch = new TestableOrchestrator()
      const content = '不需要继续优化' + 'x'.repeat(600) + '需要继续修改'
      assert.ok(!orch.testShouldConverge(content))
    })

    it('checks tail for convergence pattern', () => {
      const orch = new TestableOrchestrator()
      const content = 'x'.repeat(600) + '不需要继续优化'
      assert.ok(orch.testShouldConverge(content))
    })
  })

  describe('checkConvergence', () => {
    it('returns true when converged', () => {
      const orch = new TestableOrchestrator()
      assert.ok(orch.testCheckConvergence({ converged: true }))
    })

    it('returns false when not converged', () => {
      const orch = new TestableOrchestrator()
      assert.ok(!orch.testCheckConvergence({ converged: false }))
    })
  })

  describe('workflow convergence gates', () => {
    const clean = (role: 'B' | 'C') => ({
      role,
      status: 'success' as const,
      hasIssues: false,
      issueCount: 0
    })

    it('requires every enabled reviewer to succeed without issues', () => {
      const orch = new TestableOrchestrator()
      assert.equal(
        orch.testCanCodeReviewConverge([clean('B'), clean('C')]),
        true
      )
      assert.equal(
        orch.testCanCodeReviewConverge([
          clean('B'),
          { role: 'C', status: 'failed', hasIssues: false, issueCount: 0 }
        ]),
        false
      )
      assert.equal(
        orch.testCanCodeReviewConverge([
          clean('B'),
          { role: 'C', status: 'skipped', hasIssues: false, issueCount: 0 }
        ]),
        true
      )
      assert.equal(
        orch.testCanCodeReviewConverge([
          { role: 'B', status: 'skipped', hasIssues: false, issueCount: 0 },
          { role: 'C', status: 'skipped', hasIssues: false, issueCount: 0 }
        ]),
        false
      )
      assert.equal(orch.testCanCodeReviewConverge([clean('B')], true), false)
    })

    it('blocks plan convergence while a reviewer has critical or major issues', () => {
      const orch = new TestableOrchestrator()
      const review = (
        role: 'B' | 'C',
        severity?: 'critical' | 'major' | 'minor' | 'info'
      ) => ({
        role,
        issues: severity ? [{ severity, description: 'actionable issue' }] : [],
        suggestions: [],
        overallAssessment: 'reviewed'
      })

      assert.equal(
        orch.testCanPlanReviewConverge([review('B'), review('C', 'minor')]),
        true
      )
      assert.equal(
        orch.testCanPlanReviewConverge([review('B'), review('C', 'major')]),
        false
      )
      assert.equal(orch.testCanPlanReviewConverge([]), false)
    })

    it('treats a resumed first iteration as continuing repair work', () => {
      const orch = new TestableOrchestrator()
      assert.equal(orch.testIsInitialDevelopmentIteration(1, false), true)
      assert.equal(orch.testIsInitialDevelopmentIteration(1, true), false)
      assert.equal(orch.testIsInitialDevelopmentIteration(2, false), false)
    })

    it('initializes the strict task branch when current mode has no execution version', () => {
      const orch = new TestableOrchestrator()
      assert.equal(orch.testIsContinuingExistingWork('current', 0), false)
      assert.equal(orch.testIsContinuingExistingWork('current', 1), true)
      assert.equal(orch.testIsContinuingExistingWork('current', 0, true), true)
      assert.equal(orch.testIsContinuingExistingWork(undefined, 1), false)
    })

    it('keeps complete evidence without silent truncation', () => {
      const orch = new TestableOrchestrator()
      const evidence = `COMMAND_START\n${'x'.repeat(4000)}\nFAILURE_TAIL`
      const transmitted = orch.testCompactPromptEvidence(evidence, 600)
      assert.equal(transmitted, evidence)
    })

    it('propagates the human decision comment above the reviewer suggestion', () => {
      const prompt = new TestableOrchestrator().testFormatAdoptedIssueForPrompt(
        {
          severity: 'major',
          description: '日志依赖异常 message',
          suggestion: '添加 Javadoc 约束',
          decision: 'adopted',
          comment: '不要只加注释；改为固定日志文本'
        }
      )

      assert.match(prompt, /审查者原始建议：添加 Javadoc/)
      assert.match(
        prompt,
        /人工裁决（优先执行）：不要只加注释；改为固定日志文本/
      )
    })

    it('labels control-plane verification as explicit authoritative review evidence', () => {
      const evidence =
        new TestableOrchestrator().testFormatVerificationEvidence([
          {
            name: 'Focused regression tests',
            passed: true,
            output: 'Tests run: 65, Failures: 0',
            duration: 16860,
            required: true,
            command: 'mvn -Dtest=FocusedTests test',
            workspaceSnapshotId: 'sha256:abc123'
          }
        ])

      assert.equal(
        evidence,
        '- PASS | unclassified | required | Focused regression tests | 16860ms | mvn -Dtest=FocusedTests test | profile=missing | version=missing | base=missing | snapshot=sha256:abc123'
      )
      assert.equal(
        new TestableOrchestrator().testFormatVerificationEvidence(),
        'FAIL | required | 未记录控制面独立验证结果，禁止收敛。'
      )
    })

    it('requires reviewer JSON strings to escape embedded ASCII quotes', () => {
      const rules =
        new TestableOrchestrator().testStructuredReviewJsonSafetyRules()

      assert.match(rules, /不得输出未转义的 ASCII 双引号/)
      assert.match(rules, /JSON\.parse/)
      assert.match(rules, /不得包含 Markdown 代码围栏/)
    })

    it('creates a lossless guidance snapshot from every human instruction', () => {
      const guidance = new TestableOrchestrator().testGetExecutionGuidance({
        messages: [
          ...['old', 'first', 'second', 'latest'].map((content, index) => ({
            id: `g-${index}`,
            role: 'human' as const,
            type: 'action' as const,
            content,
            metadata: {
              action: 'execution-guidance',
              provenance: 'local-control' as const
            },
            timestamp: new Date(index)
          })),
          {
            id: 'review',
            role: 'B',
            type: 'review',
            content: 'not guidance',
            timestamp: new Date()
          }
        ]
      })

      assert.equal(guidance.latestId, 'g-3')
      assert.equal(guidance.content, 'old\n\nfirst\n\nsecond\n\nlatest')
    })

    it('makes every later planning prompt self-contained and version-scoped', () => {
      const orch = new TestableOrchestrator()
      const session = {
        requirement: '实现可靠的控制面',
        planVersions: [
          { version: 1, content: '旧方案', author: 'A', timestamp: new Date() },
          {
            version: 2,
            content: '当前方案',
            author: 'A',
            timestamp: new Date()
          }
        ],
        messages: [
          {
            id: 'old-review',
            role: 'C',
            type: 'review',
            content: '过期 C 审查',
            metadata: { planVersion: 1 },
            timestamp: new Date()
          },
          {
            id: 'current-review',
            role: 'B',
            type: 'review',
            content: '当前 B 审查',
            metadata: { planVersion: 2 },
            timestamp: new Date()
          },
          {
            id: 'human-feedback',
            role: 'human',
            type: 'action',
            content: '拒绝方案：补上恢复路径',
            timestamp: new Date()
          }
        ]
      } as unknown as TaskSession

      const prompt = orch.testBuildPlanPrompt(session, 2)
      assert.match(prompt, /实现可靠的控制面/)
      assert.match(prompt, /当前方案/)
      assert.match(prompt, /当前 B 审查/)
      assert.match(prompt, /拒绝方案：补上恢复路径/)
      assert.doesNotMatch(prompt, /过期 C 审查/)
      assert.match(prompt, /不要假设存在之前的 CLI 会话上下文/)
    })

    it('bounds initial repository exploration and asks for auditable analysis', () => {
      const prompt = new TestableOrchestrator().testBuildPlanPrompt(
        {
          requirement: '新增时区转换接口',
          planVersions: [],
          messages: []
        } as unknown as TaskSession,
        1
      )

      assert.match(prompt, /只读取必要文件/)
      assert.match(prompt, /不要运行构建或测试/)
      assert.match(prompt, /不输出隐式思维过程/)
      assert.match(prompt, /逐文件说明修改/)
      assert.match(prompt, /不要调用或依赖外部计划文件/)
    })

    it('safely imports a plan-mode artifact only from the configured plan root', () => {
      const directory = mkdtempSync(join(tmpdir(), 'claude-plan-output-'))
      const planRoot = join(directory, 'plans')
      const outside = join(directory, 'outside.md')
      mkdirSync(planRoot)
      const plan = join(planRoot, 'task.md')
      writeFileSync(plan, '# Complete plan\n\n' + 'Detailed step. '.repeat(20))
      writeFileSync(outside, '# Outside\n\n' + 'Do not import. '.repeat(20))

      try {
        const hydrated = hydrateClaudePlanOutput(
          `完整方案写入 \`${plan}\``,
          planRoot
        )
        assert.match(hydrated, /从 Claude plan mode 产物导入/)
        assert.match(hydrated, /Detailed step/)
        assert.throws(
          () =>
            hydrateClaudePlanOutput(`完整方案写入 \`${outside}\``, planRoot),
          /could not be safely imported/
        )
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('keeps a self-contained plan instead of misclassifying its documentation links', () => {
      const selfContained = `## 完整开发方案

涉及文件：pom.xml、src/main/java/TimeService.java。
${'逐文件实现时区转换和错误处理。'.repeat(100)}

测试与验证命令：mvn test。
方案文档更新见 \`README.md\` 和 \`doc/api/time-api.md\`。`

      assert.equal(
        hydrateClaudePlanOutput(
          selfContained,
          join(tmpdir(), 'missing-plan-root')
        ),
        selfContained
      )
      assert.equal(
        hydrateClaudePlanOutput(
          '方案文档见 `README.md`',
          join(tmpdir(), 'missing-plan-root')
        ),
        '方案文档见 `README.md`'
      )
    })

    it('rejects a revised plan that drops most previously reviewed implementation detail', () => {
      const detailed =
        '# Complete plan\n' + 'Implementation detail. '.repeat(500)
      const summaryOnly = '# Complete plan\n' + 'File list only. '.repeat(100)

      assert.match(
        getPlanCompletenessError(summaryOnly, [detailed]) || '',
        /lost implementation detail/
      )
      assert.equal(getPlanCompletenessError(detailed, [detailed]), null)
    })

    it('repairs one invalid reviewer format without discarding the completed review', async () => {
      const messages: Array<{ role: string; type: string; content: string }> =
        []
      const store = {
        addMessage: async (
          _taskId: string,
          role: string,
          type: string,
          content: string
        ) => {
          messages.push({ role, type, content })
        },
        updateTokenUsage: async () => undefined
      } as unknown as SessionManager
      const orch = new TestableOrchestrator({}, store)
      let calls = 0
      const agent = createMockAgent({
        role: 'C',
        name: 'CodeWhale',
        execute: async () => {
          calls++
          return calls === 1
            ? {
                success: true,
                content: '{"issues":[{"severity":"high"}]}',
                duration: 1
              }
            : {
                success: true,
                content:
                  '{"issues":[{"severity":"major","description":"启动失败"}],"suggestions":[],"overallAssessment":"需修复"}',
                duration: 1
              }
        }
      })
      const session = {
        id: '13',
        requirement: 'test requirement',
        projectPath: 'D:\\repo'
      } as unknown as TaskSession

      const review = await orch.testRequestReviewFromAgent(
        session,
        agent,
        '# plan',
        13
      )

      assert.equal(calls, 2)
      assert.equal(review?.issues[0].severity, 'major')
      assert.ok(
        messages.some((message) => message.content.includes('原始输出'))
      )
      assert.ok(messages.some((message) => message.type === 'review'))
    })

    it('retries a failed plan reviewer against the unchanged plan version without calling A', async () => {
      const messages: string[] = []
      const plan = '# immutable plan'
      const session = {
        id: 'plan-retry-task',
        requirement: 'test requirement',
        projectPath: 'D:\\repo',
        planVersions: [{ version: 3, content: plan }]
      } as TaskSession
      const store = {
        getTask: async () => session,
        addMessage: async (
          _taskId: string,
          _role: string,
          _type: string,
          content: string
        ) => {
          messages.push(content)
        },
        updateTokenUsage: async () => undefined
      } as unknown as SessionManager
      const orch = new TestableOrchestrator({}, store)
      let reviewerCalls = 0
      const agent = createMockAgent({
        role: 'B',
        execute: async () => {
          reviewerCalls++
          return reviewerCalls === 1
            ? {
                success: false,
                content: '',
                error: 'transport reset',
                duration: 1
              }
            : {
                success: true,
                content:
                  '{"issues":[],"suggestions":[],"overallAssessment":"通过"}',
                duration: 1
              }
        }
      })

      const review = await orch.testRequestPlanReviewFromAgentWithRetry(
        session,
        agent,
        plan,
        3
      )

      assert.equal(reviewerCalls, 2)
      assert.equal(review?.role, 'B')
      assert.ok(
        messages.some((message) =>
          message.includes('仅重试该 reviewer，不调用 A')
        )
      )
    })

    it('retries only the failed code reviewer on the same snapshot and reuses verification evidence', async () => {
      const snapshotId = 'sha256:immutable-snapshot'
      const session = {
        id: 'code-retry-task',
        requirement: 'test requirement',
        projectPath: 'D:\\repo',
        messages: [],
        executionVersions: [
          {
            version: 2,
            workspaceSnapshotId: snapshotId,
            diff: 'diff --git a/a.ts b/a.ts',
            changedFiles: 'M\ta.ts',
            report: 'existing A report',
            verificationResults: [
              {
                name: 'unit tests',
                command: 'npm test',
                passed: true,
                output: 'pass',
                duration: 10,
                required: true,
                workspaceSnapshotId: snapshotId
              }
            ]
          }
        ]
      } as unknown as TaskSession
      const persistedReviews: Array<Record<string, unknown>> = []
      const messages: string[] = []
      const store = {
        getTask: async () => session,
        addMessage: async (
          _taskId: string,
          _role: string,
          _type: string,
          content: string
        ) => {
          messages.push(content)
        },
        addCodeReview: async (
          _taskId: string,
          review: Record<string, unknown>
        ) => {
          persistedReviews.push(review)
        },
        updateTokenUsage: async () => undefined
      } as unknown as SessionManager
      const orch = new TestableOrchestrator({}, store)
      orch.testSetCodeReviewContextCheck(async () => true)
      let reviewerCalls = 0
      let invocationPhase: string | undefined
      const reviewer = createMockAgent({
        role: 'C',
        name: 'Reviewer C',
        execute: async (_prompt, options) => {
          reviewerCalls++
          invocationPhase = options?.invocation?.phase
          return {
            success: true,
            content:
              '{"issues":[],"suggestions":[],"overallAssessment":"通过"}',
            duration: 1
          }
        }
      })
      orch.registerAgent(reviewer)

      const result = await orch.testRetryFailedCodeReviewer(
        'C',
        session.id,
        snapshotId
      )

      assert.equal(result.status, 'success')
      assert.equal(reviewerCalls, 1)
      assert.equal(invocationPhase, 'code_review_retry')
      assert.equal(persistedReviews.length, 1)
      assert.equal(persistedReviews[0].workspaceSnapshotId, snapshotId)
      assert.ok(
        messages.some((message) => message.includes('不调用 A、不重跑验证'))
      )
    })

    it('invalidates reviewer-only retry before transport when the snapshot changes', async () => {
      const store = {
        addMessage: async () => undefined
      } as unknown as SessionManager
      const orch = new TestableOrchestrator({}, store)
      orch.testSetCodeReviewContextCheck(async () => false)
      let reviewerCalls = 0
      orch.registerAgent(
        createMockAgent({
          role: 'B',
          execute: async () => {
            reviewerCalls++
            return { success: true, content: '{}', duration: 1 }
          }
        })
      )

      const result = await orch.testRetryFailedCodeReviewer(
        'B',
        'stale-task',
        'sha256:old'
      )

      assert.equal(result.status, 'stale')
      assert.equal(reviewerCalls, 0)
    })
  })

  describe('durable evidence and verification commands', () => {
    it('fails closed without verification commands unless a human waiver is persisted', () => {
      const orch = new TestableOrchestrator()
      const blocked = orch.testCreateVerificationCoverageResult(null)
      assert.equal(blocked[0].passed, false)
      assert.equal(blocked[0].required, true)

      const waived = orch.testCreateVerificationCoverageResult({
        id: 'waiver-1',
        reason: '该仓库只包含不可执行的规范文档，本任务通过人工逐页验收。',
        approvedBy: 'human',
        actor: { type: 'human', label: 'local-user' },
        approvedAt: new Date(),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        scope: { kind: 'verification-coverage', profileSha256: 'f'.repeat(64) },
        auditRequestId: 'request-1'
      })
      assert.equal(waived[0].passed, true)
      assert.equal(waived[0].waived, true)
      assert.match(waived[0].output, /规范文档/)
    })

    it('re-evidences and reruns once when verification changes the workspace snapshot', async () => {
      const messages: string[] = []
      const store = {
        addMessage: async (
          _taskId: string,
          _role: string,
          _type: string,
          content: string
        ) => {
          messages.push(content)
        }
      } as unknown as SessionManager
      const orch = new TestableOrchestrator({}, store)
      const evidence = (workspaceSnapshotId: string) => ({
        diff: '',
        tests: '',
        changedFiles: '',
        changedPaths: [],
        untrackedFiles: [],
        testCommand: '',
        failureLog: '',
        workspaceSnapshotId
      })
      const snapshots = [evidence('sha256:after'), evidence('sha256:after')]
      let verificationRuns = 0
      orch.testSetVerificationHooks(
        async () => [
          {
            name: `run ${++verificationRuns}`,
            command: 'npm test',
            passed: true,
            output: 'pass',
            duration: 1,
            required: true
          }
        ],
        async () => snapshots.shift() || evidence('sha256:unexpected')
      )

      const result = await orch.testVerifyStableWorkspace(
        evidence('sha256:before')
      )

      assert.equal(verificationRuns, 2)
      assert.equal(result.evidence.workspaceSnapshotId, 'sha256:after')
      assert.equal(result.verificationResults[0].name, 'run 2')
      assert.equal(
        result.verificationResults[0].workspaceSnapshotId,
        'sha256:after'
      )
      assert.ok(
        messages.some((message) => message.includes('重新取证并重跑一次验证'))
      )
    })

    it('blocks when a second verification run mutates the workspace again', async () => {
      const store = {
        addMessage: async () => undefined
      } as unknown as SessionManager
      const orch = new TestableOrchestrator({}, store)
      const evidence = (workspaceSnapshotId: string) => ({
        diff: '',
        tests: '',
        changedFiles: '',
        changedPaths: [],
        untrackedFiles: [],
        testCommand: '',
        failureLog: '',
        workspaceSnapshotId
      })
      const snapshots = [
        evidence('sha256:after-first'),
        evidence('sha256:after-second')
      ]
      let verificationRuns = 0
      orch.testSetVerificationHooks(
        async () => {
          verificationRuns++
          return []
        },
        async () => snapshots.shift() || evidence('sha256:unexpected')
      )

      const result = await orch.testVerifyStableWorkspace(
        evidence('sha256:before')
      )

      assert.equal(verificationRuns, 2)
      assert.equal(
        result.verificationResults[0].name,
        'verification workspace mutation'
      )
      assert.equal(result.verificationResults[0].passed, false)
      assert.equal(result.verificationResults[0].required, true)
      assert.equal(
        result.verificationResults[0].workspaceSnapshotId,
        'sha256:after-second'
      )
    })

    it('parses argv without a shell and rejects shell operators', () => {
      const orch = new TestableOrchestrator()
      assert.deepEqual(parseArgvCommand('npm run "test unit"'), {
        executable: 'npm',
        args: ['run', 'test unit']
      })
      assert.throws(
        () => parseArgvCommand('npm test && echo unsafe'),
        /not allowed/
      )
      assert.throws(() => parseArgvCommand('npm "test'), /Unclosed quote/)
      assert.equal(orch.testIsStopped('verification-test'), false)
    })

    it('executes npm without shell-string interpolation on Windows and Unix', async () => {
      const result = await new TestableOrchestrator().testExecuteVerification(
        process.cwd(),
        'npm --version'
      )
      assert.equal(result.passed, true, result.output)
      assert.match(result.output, /^\d+\.\d+/)
    })

    it('never delegates manager/provider secrets and requires an explicit safe env allowlist', async () => {
      const directory = mkdtempSync(
        join(tmpdir(), 'verification-environment-policy-')
      )
      const script = join(directory, 'inspect-environment.cjs')
      writeFileSync(
        script,
        `console.log(JSON.stringify({
          safe: process.env.BUILD_MODE === 'offline',
          openai: 'OPENAI_API_KEY' in process.env,
          anthropic: 'ANTHROPIC_API_KEY' in process.env,
          control: 'AI_FACTORY_CONTROL_TOKEN' in process.env,
          mysql: 'AI_FACTORY_MYSQL_PASSWORD' in process.env,
          canary: 'AI_FACTORY_ENV_CANARY' in process.env,
          path: Boolean(process.env.PATH || process.env.Path),
          temp: Boolean(process.env.TEMP || process.env.TMP || process.env.TMPDIR)
        }))\n`
      )
      const values = {
        BUILD_MODE: 'offline',
        OPENAI_API_KEY: 'redacted-openai-value',
        ANTHROPIC_API_KEY: 'redacted-anthropic-value',
        AI_FACTORY_CONTROL_TOKEN: 'redacted-control-value',
        AI_FACTORY_MYSQL_PASSWORD: 'redacted-database-value',
        AI_FACTORY_ENV_CANARY: 'must-not-cross-process-boundary'
      }
      const previous = new Map<string, string | undefined>()
      for (const [name, value] of Object.entries(values)) {
        previous.set(name, process.env[name])
        process.env[name] = value
      }
      try {
        const command = `"${process.execPath}" "${script}"`
        const withoutAllowlist =
          await new TestableOrchestrator().testExecuteVerification(
            directory,
            command
          )
        assert.equal(withoutAllowlist.passed, true, withoutAllowlist.output)
        assert.deepEqual(JSON.parse(withoutAllowlist.output), {
          safe: false,
          openai: false,
          anthropic: false,
          control: false,
          mysql: false,
          canary: false,
          path: true,
          temp: true
        })

        const explicitlyAllowed =
          await new TestableOrchestrator().testExecuteVerification(
            directory,
            command,
            ['BUILD_MODE']
          )
        assert.equal(explicitlyAllowed.passed, true, explicitlyAllowed.output)
        assert.deepEqual(JSON.parse(explicitlyAllowed.output), {
          safe: true,
          openai: false,
          anthropic: false,
          control: false,
          mysql: false,
          canary: false,
          path: true,
          temp: true
        })
      } finally {
        for (const [name, value] of previous) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('cancels a verification process tree when the task is stopped', async () => {
      const directory = mkdtempSync(
        join(tmpdir(), 'verification-process-tree-')
      )
      const script = join(directory, 'parent.cjs')
      const marker = join(directory, 'grandchild-finished.txt')
      const childCode = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 1000)`
      writeFileSync(
        script,
        `const { spawn } = require('child_process');\nspawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { stdio: 'ignore' });\nsetTimeout(() => {}, 10000);\n`
      )

      try {
        const { store } = createStopStore()
        const orch = new TestableOrchestrator({}, store)
        const command = `"${process.execPath}" "${script}"`
        const execution = orch.testExecuteVerificationForTask(
          directory,
          'verification-tree-task',
          command,
          10000
        )
        await new Promise((resolve) => setTimeout(resolve, 300))
        await orch.stopTask('verification-tree-task')
        const result = await execution
        assert.equal(result.passed, false)
        assert.match(result.output, /stopped|cancelled/i)
        await new Promise((resolve) => setTimeout(resolve, 1300))
        assert.equal(existsSync(marker), false)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('captures committed changes since base and untracked files', async () => {
      const project = mkdtempSync(join(tmpdir(), 'agent-manager-evidence-'))
      const artifactRoot = mkdtempSync(
        join(tmpdir(), 'agent-manager-evidence-artifacts-')
      )
      const previousArtifactRoot =
        process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
      process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = artifactRoot
      try {
        execFileSync('git', ['init'], { cwd: project, stdio: 'ignore' })
        execFileSync('git', ['config', 'user.email', 'test@example.com'], {
          cwd: project
        })
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: project })
        writeFileSync(join(project, 'tracked.txt'), 'base\n')
        execFileSync('git', ['add', 'tracked.txt'], { cwd: project })
        execFileSync('git', ['commit', '-m', 'base'], {
          cwd: project,
          stdio: 'ignore'
        })
        const base = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: project,
          encoding: 'utf-8'
        }).trim()

        writeFileSync(join(project, 'tracked.txt'), 'committed change\n')
        execFileSync('git', ['add', 'tracked.txt'], { cwd: project })
        execFileSync('git', ['commit', '-m', 'task change'], {
          cwd: project,
          stdio: 'ignore'
        })
        writeFileSync(join(project, 'untracked.txt'), 'new evidence\n')

        const evidence = await new TestableOrchestrator().testExtractEvidence(
          '',
          project,
          base
        )
        assert.match(
          evidence.changedFiles,
          /M\s+tracked\.txt/,
          evidence.failureLog || 'tracked changes were not captured'
        )
        assert.match(evidence.changedFiles, /A\s+untracked\.txt/)
        assert.match(evidence.diff, /committed change/)
        assert.match(evidence.diff, /new evidence/)
        assert.deepEqual(evidence.untrackedFiles, ['untracked.txt'])
        assert.deepEqual(evidence.changedPaths, [
          'tracked.txt',
          'untracked.txt'
        ])
        assert.match(
          evidence.workspaceSnapshotId || '',
          /^sha256:[a-f0-9]{64}$/,
          evidence.failureLog || 'workspace snapshot ID was not generated'
        )

        const sameEvidence =
          await new TestableOrchestrator().testExtractEvidence(
            '',
            project,
            base
          )
        assert.equal(
          sameEvidence.workspaceSnapshotId,
          evidence.workspaceSnapshotId
        )
        writeFileSync(
          join(project, 'untracked.txt'),
          'changed after verification\n'
        )
        const changedEvidence =
          await new TestableOrchestrator().testExtractEvidence(
            '',
            project,
            base
          )
        assert.notEqual(
          changedEvidence.workspaceSnapshotId,
          evidence.workspaceSnapshotId
        )
      } finally {
        if (previousArtifactRoot === undefined) {
          delete process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
        } else {
          process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = previousArtifactRoot
        }
        rmSync(project, { recursive: true, force: true })
        rmSync(artifactRoot, { recursive: true, force: true })
      }
    })
  })

  describe('agent management', () => {
    it('registers and retrieves agents', () => {
      const orch = new AgentOrchestrator()
      const mockAgent = createMockAgent()

      orch.registerAgent(mockAgent)
      assert.equal(orch.getAgent('A'), mockAgent)
    })

    it('returns undefined for unregistered agent', () => {
      const orch = new AgentOrchestrator()
      assert.equal(orch.getAgent('X'), undefined)
    })

    it('fails forged and drifted runs before task, Git, or Agent access', async () => {
      for (const gateError of [
        'run is not owned by this SessionManager',
        'task dependencies changed or drifted after atomic run admission',
        'evidence references changed or drifted after atomic run admission'
      ]) {
        const calls: string[] = []
        const store = {
          assertAdmittedExecutionRun: async (taskId: string, runId: string) => {
            calls.push(`assert:${taskId}:${runId}`)
            throw new Error(gateError)
          },
          getTask: async () => {
            calls.push('get-task')
            return null
          }
        } as unknown as SessionManager
        const orch = new AgentOrchestrator({}, store)
        orch.reserveDevelopmentRun('13')

        await assert.rejects(
          orch.runReservedDevelopmentLoop('13', undefined, '7'),
          new RegExp(gateError.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        )
        assert.deepEqual(calls, ['assert:13:7'])
        assert.equal(orch.isTaskActive('13'), false)
      }
    })

    it('serializes global settings updates with run admission', () => {
      const orch = new AgentOrchestrator()
      const release = orch.tryAcquireGlobalConfigurationUpdate()
      assert.ok(release)
      assert.equal(orch.tryAcquireGlobalConfigurationUpdate(), undefined)
      assert.throws(
        () => orch.reserveDevelopmentRun('13'),
        /configuration is being updated/
      )

      release()
      orch.reserveDevelopmentRun('13')
      assert.equal(orch.tryAcquireGlobalConfigurationUpdate(), undefined)
      orch.releaseRunReservation('13')
      const finalRelease = orch.tryAcquireGlobalConfigurationUpdate()
      assert.ok(finalRelease)
      finalRelease()
    })

    it('blocks only the task whose Agent overrides are being saved', () => {
      const orch = new AgentOrchestrator()
      const release = orch.tryAcquireTaskConfigurationUpdate('13')
      assert.ok(release)
      assert.equal(orch.tryAcquireTaskConfigurationUpdate('13'), undefined)
      assert.equal(orch.tryAcquireGlobalConfigurationUpdate(), undefined)
      assert.throws(
        () => orch.reserveDevelopmentRun('13'),
        /configuration is being updated/
      )

      orch.reserveDevelopmentRun('14')
      orch.releaseRunReservation('14')
      release()
      orch.reserveDevelopmentRun('13')
      orch.releaseRunReservation('13')
    })

    it('removes persisted overrides and uses the global adapter when inheritance is restored', async () => {
      const merged = mergeTaskAgentConfigs(
        [
          {
            role: 'B',
            name: 'Codex',
            provider: 'codewhale',
            cliPath: 'task-codex',
            model: 'task-model',
            reasoningEffort: 'high',
            serviceTier: 'priority',
            enabled: true,
            inheritGlobal: false
          }
        ],
        [{ role: 'B', inheritGlobal: true }]
      )
      const persisted = JSON.parse(JSON.stringify(merged)) as TaskAgentConfig[]

      assert.equal('cliPath' in persisted[0], false)
      assert.equal('model' in persisted[0], false)
      assert.equal('reasoningEffort' in persisted[0], false)
      assert.equal('serviceTier' in persisted[0], false)
      assert.equal(persisted[0].inheritGlobal, true)

      const store = {
        getTask: async () => ({ agentConfig: persisted }) as TaskSession
      } as unknown as SessionManager
      const globalAgent = createMockAgent({
        role: 'B',
        name: 'Global Codex',
        provider: 'codex',
        cliPath: 'global-codex',
        model: 'gpt-5.6-sol',
        reasoningEffort: 'medium',
        serviceTier: 'default'
      })
      const orch = new AgentOrchestrator({}, store)
      orch.registerAgent(globalAgent)

      assert.equal(await orch.getAgentForTask('B', '13'), globalAgent)
    })
  })

  describe('global iteration configuration', () => {
    it('applies persisted base limits while preserving mode-specific additions', () => {
      const orch = new TestableOrchestrator({
        maxPlanIterations: 8,
        maxExecutionIterations: 6
      })

      assert.deepEqual(orch.getIterationConfig(), {
        maxPlanIterations: 8,
        maxExecutionIterations: 6
      })
      assert.equal(orch.testGetPlanIterationLimit(false, false), 8)
      assert.equal(orch.testGetPlanIterationLimit(true, false), 11)
      assert.equal(orch.testGetPlanIterationLimit(false, true), 11)
      assert.equal(orch.testGetExecutionIterationLimit(false, false), 6)
      assert.equal(orch.testGetExecutionIterationLimit(true, false), 8)
      assert.equal(orch.testGetExecutionIterationLimit(false, true), 7)
      assert.equal(orch.testGetExecutionIterationLimit(true, true), 9)

      orch.setIterationConfig({
        maxPlanIterations: 4,
        maxExecutionIterations: 2
      })
      assert.deepEqual(orch.getIterationConfig(), {
        maxPlanIterations: 4,
        maxExecutionIterations: 2
      })
    })
  })

  describe('task stop control', () => {
    it('marks task, kills its process, cancels runs, and persists cancelled status', async () => {
      const { store, cancelledRuns, transitions } = createStopStore()
      const orch = new TestableOrchestrator({}, store)
      const stopByTaskId = mock.fn(async () => {})
      orch.registerAgent(createMockAgent({ name: 'A', stopByTaskId }))

      await orch.stopTask('task-1')

      assert.equal(orch.testIsStopped('task-1'), true)
      assert.deepEqual(cancelledRuns, ['7', '8'])
      assert.deepEqual(transitions, ['cancelled'])
      assert.equal(stopByTaskId.mock.callCount(), 1)
    })

    it('contains lease loss without allowing the stale writer to mutate task/run state', async () => {
      const writes: string[] = []
      const store = new EventEmitter() as EventEmitter & SessionManager
      Object.assign(store, {
        addMessage: async () => {
          writes.push('message')
        },
        failExecutingTaskRun: async () => {
          writes.push('run')
          return true
        }
      })
      const orch = new TestableOrchestrator({}, store)
      const stopped: string[] = []
      orch.registerAgent(
        createMockAgent({
          role: 'A',
          stopByTaskId: async (taskId) => {
            stopped.push(taskId)
          }
        })
      )
      orch.bindLeaseLossEvents()
      orch.testPrepareCancellation('lease-task')
      const signal = orch.testSignal('lease-task')

      store.emit('run:lease-lost', {
        taskId: 'lease-task',
        runId: 'run-8',
        error: 'heartbeat fenced'
      })
      await orch.waitForLeaseLossContainment('lease-task')

      assert.equal(signal.aborted, true)
      assert.deepEqual(stopped, ['lease-task'])
      assert.deepEqual(writes, [])
      assert.equal(
        await orch.testFinishIfStopped('lease-task', 'execution:stopped'),
        true
      )
      assert.deepEqual(writes, [])
    })

    it('kills a verification process tree on lease loss and prevents writes after containment', async () => {
      const directory = mkdtempSync(
        join(tmpdir(), 'verification-lease-loss-tree-')
      )
      const script = join(directory, 'parent.cjs')
      const marker = join(directory, 'grandchild-finished.txt')
      const childCode = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 1000)`
      writeFileSync(
        script,
        `const { spawn } = require('child_process');\nspawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { stdio: 'ignore' });\nsetTimeout(() => {}, 10000);\n`
      )

      try {
        const writes: string[] = []
        const store = new EventEmitter() as EventEmitter & SessionManager
        Object.assign(store, {
          addMessage: async () => {
            writes.push('message')
          }
        })
        const orch = new TestableOrchestrator({}, store)
        orch.bindLeaseLossEvents()
        orch.testPrepareCancellation('verification-lease-task')
        const execution = orch.testExecuteVerificationForTask(
          directory,
          'verification-lease-task',
          `"${process.execPath}" "${script}"`,
          10000
        )
        await new Promise((resolve) => setTimeout(resolve, 300))
        store.emit('run:lease-lost', {
          taskId: 'verification-lease-task',
          runId: 'run-9',
          error: 'heartbeat expired'
        })
        await orch.waitForLeaseLossContainment('verification-lease-task')
        const result = await execution
        assert.equal(result.passed, false)
        assert.match(result.output, /cancelled|aborted/i)
        await new Promise((resolve) => setTimeout(resolve, 1300))
        assert.equal(existsSync(marker), false)
        assert.deepEqual(writes, [])
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('persists a durable human-review pause', async () => {
      const calls: Array<{ type: string; value: unknown }> = []
      const store = {
        pauseTaskRunForReview: async (
          taskId: string,
          runId: string,
          result: Record<string, unknown>
        ) => {
          calls.push({ type: 'atomic-pause', value: { taskId, runId, result } })
          return true
        },
        addMessage: async (
          _taskId: string,
          _role: string,
          _type: string,
          content: string
        ) => {
          calls.push({ type: 'message', value: content })
        }
      } as unknown as SessionManager
      const orch = new TestableOrchestrator({}, store)

      assert.equal(await orch.testPauseForHumanReview('42', '9', 2, 3), true)
      assert.deepEqual(calls[0], {
        type: 'atomic-pause',
        value: {
          taskId: '42',
          runId: '9',
          result: {
            iterations: 2,
            converged: false,
            paused: true,
            reason: 'human_review'
          }
        }
      })
      assert.match(String(calls[1].value), /3 个问题.*任务已暂停/)
    })

    it('clears stop flag', () => {
      const orch = new TestableOrchestrator()
      orch.testMarkStopped('task-1')
      orch.clearStop('task-1')
      assert.equal(orch.testIsStopped('task-1'), false)
    })

    it('records cancellation once at a long-running boundary', async () => {
      const messages: string[] = []
      const store = {
        addMessage: async (
          _taskId: string,
          _role: string,
          _type: string,
          content: string
        ) => {
          messages.push(content)
        }
      } as unknown as SessionManager
      const orch = new TestableOrchestrator({}, store)
      let emitted = false
      orch.on('execution:stopped', () => {
        emitted = true
      })
      orch.testMarkStopped('task-1')

      assert.equal(
        await orch.testFinishIfStopped('task-1', 'execution:stopped'),
        true
      )
      assert.deepEqual(messages, ['任务已被用户停止'])
      assert.equal(orch.testIsStopped('task-1'), false)
      assert.equal(emitted, true)
      assert.equal(
        await orch.testFinishIfStopped('task-1', 'execution:stopped'),
        false
      )
    })

    it('prevents duplicate task runs and same-project execution', () => {
      const orch = new TestableOrchestrator()
      const projectPath = join(tmpdir(), 'agent-manager-active-project')
      orch.testClaim('1', 'execute', projectPath)

      assert.throws(
        () => orch.testClaim('1', 'plan'),
        /already has an active run/
      )
      assert.throws(
        () => orch.testClaim('2', 'execute', `${projectPath}/`),
        /Project already has an active task/
      )

      orch.testRelease('1')
      assert.doesNotThrow(() => orch.testClaim('2', 'execute', projectPath))
    })
  })

  describe('cleanupTask', () => {
    it('cleans up task resources', () => {
      const orch = new TestableOrchestrator()
      orch.testMarkStopped('task-1')
      orch.cleanupTask('task-1')
      assert.equal(orch.testIsStopped('task-1'), false)
    })

    it('calls clearSession on agents if available', () => {
      const orch = new AgentOrchestrator()
      const clearSessionMock = mock.fn()
      const mockAgent: AgentAdapter = {
        ...createMockAgent(),
        clearSession: clearSessionMock
      }

      orch.registerAgent(mockAgent)
      orch.cleanupTask('task-1')

      assert.equal(clearSessionMock.mock.callCount(), 1)
    })
  })
})
